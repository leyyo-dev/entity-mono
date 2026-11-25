import { config, logger, testResets, type AnyClass } from '@leyyo/core';
import { queryFilters, repositories, type InternalCondition, type Repo } from '@leyyo/entity';
import { RecordAccessConfig } from '@leyyo/security';
import { RecordAclConfig } from './record-acl.config.ts';
import { recordRefs } from './record-refs.ts';
import { recordTree } from './record-tree.ts';

const log = logger.named('leyyo.security.entity.RecordParents');

/** The parent records whose ACL lets a caller act on the records below them, or stops it. */
export interface ParentRecords {
  /** Parents whose allow overlaps the caller's tokens: their allows come down (`inheritLineage`). */
  readonly allowParents: readonly string[];
  /** Parents whose deny overlaps the caller's tokens: every record below them is closed. */
  readonly denyParents: readonly string[];
}

/** What a caller's parent records are asked for. */
export interface ParentQuestion {
  /** The key of the caller and the action in the cache (organization, user, action). */
  readonly key: string;
  /** The record class whose records are read. */
  readonly cls: AnyClass;
  /** The caller's ACL tokens for the action. */
  readonly tokens: readonly string[];
}

/**
 * Finds the parent records of a caller's record rules, for `allowParents` and `denyParents` of the
 * `RecordSubject` a security provider answers: on the classes that may hold the record class
 * (`recordTree`), the records whose allow or deny overlaps the caller's tokens (named by
 * `recordRefs`). Reads past the query filter of the call (the parents it denies are the ones the
 * filter hides, and the filter itself asks this), kept per process for
 * `SECURITY_RECORD_ACL_PARENTS_TTL_MS`, one read per key at a time.
 */
export interface RecordParents {
  /**
   * The parents for the caller; `'none'` when more parents deny it than
   * `SECURITY_RECORD_ACL_PARENTS_MAX` (it may then read no record of the class). A flat class, or a
   * caller without tokens, reads nothing.
   */
  of(question: ParentQuestion): Promise<ParentRecords | 'none'>;
  /** Drops every kept answer; the ACL writes of the process call it. */
  forget(): void;
  /** Forgets the kept answers. Only for tests. */
  $testReset(): void;
}

interface Kept {
  readonly answer: ParentRecords | 'none';
  readonly expiresAt: number;
}

const NO_PARENTS: ParentRecords = Object.freeze({ allowParents: [], denyParents: [] });

class RecordParentsImpl implements RecordParents {
  private readonly _kept = new Map<string, Kept>();
  private readonly _pending = new Map<string, Promise<ParentRecords | 'none'>>();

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
    const key = `${question.key} ${question.tokens.join(',')}`;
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
    this._kept.clear();
    this._pending.clear();
  }

  $testReset(): void {
    this._kept.clear();
    this._pending.clear();
  }

  /** Keeps an answer; the oldest goes when `SECURITY_RECORD_ACL_PARENTS_CACHE_MAX` is reached. */
  private _keep(key: string, answer: ParentRecords | 'none'): void {
    const { parentsTtlMs, parentsCacheMax } = config.get(RecordAclConfig);
    this._kept.delete(key);
    while (this._kept.size >= parentsCacheMax) {
      const oldest = this._kept.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this._kept.delete(oldest);
    }
    this._kept.set(key, { answer, expiresAt: Date.now() + parentsTtlMs });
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
      const page = await queryFilters.without('record ACL: parent records of the caller', () =>
        repo.listInternal(where, { limit: max + 1 - refs.length, offset: 0, select: ['id'] }),
      );
      for (const record of page.items) {
        refs.push(recordRefs.of(repo, String((record as { id: unknown }).id)));
      }
    }
    return refs;
  }
}

/** The parent records of the callers of the application. */
export const recordParents: RecordParents = new RecordParentsImpl();
