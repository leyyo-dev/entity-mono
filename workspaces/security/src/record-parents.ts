import {
  backgroundWork,
  config,
  DeveloperError,
  hub,
  logger,
  testResets,
  type AnyClass,
} from '@leyyo/core';
import { queryFilters, repositories, type InternalCondition, type Repo } from '@leyyo/entity';
import { RecordAccessConfig } from '@leyyo/security';
import { RecordAclConfig } from './config/record-acl.config.ts';
import { recordRefs } from './record-refs.ts';
import { recordTree } from './record-tree.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('RecordParents'));

/** The parent records whose ACL lets a caller act on the records below them, or stops it. */
export interface ParentRecords {
  /** Parents whose allow overlaps the caller's tokens: their allows come down (`inheritLineage`). */
  readonly allowParents: readonly string[];
  /** Parents whose deny overlaps the caller's tokens: every record below them is closed. */
  readonly denyParents: readonly string[];
}

/** What a caller's parent records are asked for. */
export interface ParentQuestion {
  /**
   * The key of the caller and the action in the cache (organization, user, action); the ancestor
   * classes of `cls` and the tokens are added to it by `recordParents`, never by the caller.
   */
  readonly key: string;
  /** The record class whose records are read. */
  readonly cls: AnyClass;
  /** The caller's ACL tokens for the action. */
  readonly tokens: readonly string[];
}

/** What `forget` publishes, so every pod drops its kept parents. */
export interface ParentsForgotten {
  /** The pod-independent reason; only for the logs. */
  readonly reason: 'acl-written';
}

/** How an ACL write reaches the kept parents of every pod (`recordParents.broadcast`). */
export interface ParentsBroadcast {
  /**
   * The topic every pod hears through the hub of `@leyyo/core` (area `security`, broadcast); the
   * application gives the hub its topic source (`hub.useTopics(brokerHubTopics(broker))`).
   */
  readonly topic: string;
  /** Publishes on the topic: `(topic, data) => brokers.get().publish(topic, { data })`. */
  readonly publish: (topic: string, data: ParentsForgotten) => Promise<void>;
}

/**
 * Finds the parent records of a caller's record rules, for `allowParents` and `denyParents` of the
 * `RecordSubject` a security provider answers: on the classes that may hold the record class
 * (`recordTree`), the records whose allow or deny overlaps the caller's tokens (named by
 * `recordRefs`). Reads past the query filter of the call (the parents it denies are the ones the
 * filter hides, and the filter itself asks this), kept in the process and read once per key at a
 * time (cache-aside with negative entries: an answer without parents is kept too). An ACL write
 * drops every kept answer of its pod; with `broadcast` it drops them on every pod, and an answer
 * is kept `SECURITY_RECORD_ACL_PARENTS_BROADCAST_TTL_MS` (one without parents at most 5 min),
 * else `SECURITY_RECORD_ACL_PARENTS_TTL_MS`, since another pod would see an old ACL that long.
 * A failed read keeps nothing.
 * @see cas.1
 */
export interface RecordParents {
  /**
   * The parents for the caller; `'none'` when more parents deny it than
   * `SECURITY_RECORD_ACL_PARENTS_MAX` (it may then read no record of the class). A flat class, or a
   * caller without tokens, reads nothing.
   */
  of(question: ParentQuestion): Promise<ParentRecords | 'none'>;
  /**
   * Drops every kept answer of the process and, with `broadcast`, tells every other pod to do the
   * same; the ACL writes of `recordAcls` call it. A publish that fails is logged; the other pods
   * then keep their answers until they expire.
   */
  forget(): void;
  /**
   * Clears the kept parents on every pod when an ACL is written, once, at startup (before
   * `lifecycle.start()`): `forget` publishes on the topic, and every pod hears it through the hub.
   * @throws {DeveloperError} `leyyo.security.entity.parents.broadcast-set` when called twice.
   */
  broadcast(options: ParentsBroadcast): void;
  /** Forgets the kept answers. Only for tests. */
  $testReset(): void;
}

interface Kept {
  readonly answer: ParentRecords | 'none';
  readonly expiresAt: number;
}

/** The longest an answer without parents is kept with the broadcast (`cas.1.5`). */
const NEGATIVE_TTL_MS = 300_000;

/** The parents read at once: the most one list answers. */
const PAGE = 100;

const NO_PARENTS: ParentRecords = Object.freeze({ allowParents: [], denyParents: [] });

class RecordParentsImpl implements RecordParents {
  private readonly _kept = new Map<string, Kept>();
  private readonly _pending = new Map<string, Promise<ParentRecords | 'none'>>();
  /** A number per ancestor class, for the cache key; classes are never named by a string. */
  private readonly _classIds = new WeakMap<AnyClass, number>();
  private _nextClassId = 0;
  private _broadcast: ParentsBroadcast | undefined;
  /** Stops hearing the broadcast topic; set while it is heard. */
  private _unneed: (() => void) | undefined;

  constructor() {
    testResets.register('leyyo.security.entity.record-parents', () => {
      this.$testReset();
    });
  }

  of(question: ParentQuestion): Promise<ParentRecords | 'none'> {
    const ancestors = recordTree.ancestorsOf(question.cls);
    if (ancestors.length === 0 || question.tokens.length === 0) {
      return Promise.resolve(NO_PARENTS);
    }
    const key = this._keyOf(question, ancestors);
    const kept = this._kept.get(key);
    if (kept !== undefined && kept.expiresAt > Date.now()) {
      return Promise.resolve(kept.answer);
    }
    const pending = this._pending.get(key);
    if (pending !== undefined) {
      return pending;
    }
    const read = this._read(ancestors, question.tokens)
      .then((answer) => {
        // A forget during the read leaves this answer out: it may name the old parents.
        if (this._pending.get(key) === read) {
          this._keep(key, answer);
        }
        return answer;
      })
      .finally(() => {
        if (this._pending.get(key) === read) {
          this._pending.delete(key);
        }
      });
    this._pending.set(key, read);
    return read;
  }

  forget(): void {
    this._drop();
    const broadcast = this._broadcast;
    if (broadcast === undefined) {
      return;
    }
    // Work a call leaves behind: an edge call hands it to its `waitUntil`, so the publish is not
    // frozen with the isolate once the write answered; the application's stop waits for it.
    backgroundWork.defer(
      broadcast.publish(broadcast.topic, { reason: 'acl-written' }).catch((e: unknown) => {
        log.warn(
          'the other pods keep their parent records until they expire: the broadcast failed',
          e,
          { topic: broadcast.topic },
        );
      }),
    );
  }

  broadcast(options: ParentsBroadcast): void {
    if (this._broadcast !== undefined) {
      throw new DeveloperError(
        'leyyo.security.entity.parents.broadcast-set',
        'The broadcast of the record parents is set twice',
        {
          topic: options.topic,
          hint: 'One topic clears the parents of every pod; a second one would publish every ACL write twice.',
          fix: 'Call recordParents.broadcast(...) once, at startup.',
        },
      );
    }
    this._broadcast = options;
    this._unneed = hub.need('security', options.topic, () => {
      this._drop();
    });
  }

  $testReset(): void {
    this._unneed?.();
    this._unneed = undefined;
    this._broadcast = undefined;
    this._drop();
  }

  /**
   * The cache key of a question: the caller's key, the ancestor classes the read walks, in their
   * order, and the caller's tokens, sorted and without repeats (the read only asks whether they
   * overlap). A JSON array, so no part runs into another: two classes with other ancestors never
   * share their parents, and the tokens `a,b` never meet the tokens `a` and `b` (finding 05c-18,
   * 2026-12-02).
   */
  private _keyOf(question: ParentQuestion, ancestors: readonly AnyClass[]): string {
    const classes = ancestors.map((cls) => this._classIdOf(cls));
    const tokens = [...new Set(question.tokens)].sort();
    return JSON.stringify([question.key, classes, tokens]);
  }

  /** The number of a class in the cache keys; given on its first use. */
  private _classIdOf(cls: AnyClass): number {
    let id = this._classIds.get(cls);
    if (id === undefined) {
      id = this._nextClassId++;
      this._classIds.set(cls, id);
    }
    return id;
  }

  /** Drops the kept answers; a read under way keeps nothing (it may name the old parents). */
  private _drop(): void {
    this._kept.clear();
    this._pending.clear();
  }

  /** Keeps an answer; the oldest goes when `SECURITY_RECORD_ACL_PARENTS_CACHE_MAX` is reached. */
  private _keep(key: string, answer: ParentRecords | 'none'): void {
    const { parentsCacheMax } = config.get(RecordAclConfig);
    this._kept.delete(key);
    while (this._kept.size >= parentsCacheMax) {
      const oldest = this._kept.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this._kept.delete(oldest);
    }
    this._kept.set(key, { answer, expiresAt: Date.now() + this._ttlOf(answer) });
  }

  /** How long an answer is kept: long with the broadcast, shorter for one without parents. */
  private _ttlOf(answer: ParentRecords | 'none'): number {
    const { parentsTtlMs, parentsBroadcastTtlMs } = config.get(RecordAclConfig);
    if (this._broadcast === undefined) {
      return parentsTtlMs;
    }
    const isEmpty =
      answer !== 'none' && answer.allowParents.length === 0 && answer.denyParents.length === 0;
    return isEmpty ? Math.min(parentsBroadcastTtlMs, NEGATIVE_TTL_MS) : parentsBroadcastTtlMs;
  }

  private async _read(
    ancestors: readonly AnyClass[],
    tokens: readonly string[],
  ): Promise<ParentRecords | 'none'> {
    const max = config.get(RecordAclConfig).parentsMax;
    const paths = config.isLoaded ? config.get(RecordAccessConfig) : new RecordAccessConfig();
    const repos = ancestors
      .map((cls) => repositories.find(cls))
      .filter((r): r is Repo => r !== undefined);
    const allow = await this._refs(repos, paths.allowTokens, tokens, max);
    const deny = await this._refs(repos, paths.denyTokens, tokens, max);
    if (deny.length > max) {
      log.warn(
        'more parent records deny the caller than SECURITY_RECORD_ACL_PARENTS_MAX; it reads none',
        { max },
      );
      return 'none';
    }
    if (allow.length > max) {
      log.warn(
        'more parent records allow the caller than SECURITY_RECORD_ACL_PARENTS_MAX; the rest is cut',
        { max },
      );
    }
    return { allowParents: allow.slice(0, max), denyParents: deny };
  }

  /** The names of the records whose `path` overlaps the tokens, at most `max + 1`. */
  private async _refs(
    repos: readonly Repo[],
    path: string,
    tokens: readonly string[],
    max: number,
  ): Promise<string[]> {
    const where: InternalCondition[] = [{ path, op: 'intersects', values: [...tokens] }];
    const refs: string[] = [];
    for (const repo of repos) {
      if (refs.length > max) {
        break;
      }
      // Page after page: one list answers 100 records at most, whatever limit it is asked.
      let pageToken: string | undefined;
      do {
        const token = pageToken;
        const page = await queryFilters.without('record ACL: parent records of the caller', () =>
          repo.listInternal(where, {
            limit: PAGE,
            select: ['id'],
            isConsistent: true,
            shouldCount: false,
            ...(token === undefined ? {} : { pageToken: token }),
          }),
        );
        for (const record of page.items) {
          refs.push(recordRefs.of(repo, String((record as { id: unknown }).id)));
        }
        pageToken = page.pagination.more === true ? page.pagination.nextPageToken : undefined;
      } while (pageToken !== undefined && refs.length <= max);
    }
    return refs.slice(0, max + 1);
  }
}

/** The parent records of the callers of the application. */
export const recordParents: RecordParents = new RecordParentsImpl();
