import {
  BaseError,
  DeveloperError,
  getFqn,
  logger,
  settings,
  testResets,
  type AnyClass,
} from '@leyyo/core';
import { cache, type CacheBase } from '@leyyo/cache';
import type { Pair } from '@leyyo/entity-types';
import type { EntityDocument } from './decorators.ts';
import { entityNames } from './entity-names.ts';
import { entityFiles } from './file-relations.ts';
import { entityMeta } from './meta.ts';
import { RelationSettings } from './relation.settings.ts';
import { repositories } from './repositories.ts';

/**
 * Where the relations to an entity read its records: the pairs going out (views, reports) and the
 * portions going in (writes). The local repository of an entity is one; an entity of another
 * service is read through its `@Remote` (`pairSources.remote(...)`). Both answer the same shapes,
 * so a relation works alike for a local and a remote target.
 */
export interface PairSource {
  /** The FQN of the entity. */
  readonly entity: string;
  /** Whether the entity is this service's own (a repository of the process). */
  readonly isLocal: boolean;
  /**
   * The isolation names of the entity (`[]` for a global one); `undefined` for a remote given by
   * its FQN only, whose pairs are then never kept in the local pair cache.
   */
  readonly isolation: readonly string[] | undefined;
  /** The pairs of the live records of the ids, in their order; missing ones are left out. */
  pairsOf(ids: readonly string[]): Promise<Pair[]>;
  /** The portions of the live records of the ids, in their order; missing ones are left out. */
  portionsOf(ids: readonly string[]): Promise<EntityDocument[]>;
  /**
   * The code field of the entity (`@Unique({ isCode: true })`); `undefined` when it has none or it
   * is not known (a remote given by its FQN only).
   */
  readonly code: string | undefined;
  /**
   * The portions of the live records of the codes, each with its code under the code field's name;
   * missing ones are left out. Missing on a remote without the route (`POST .../portions/find`).
   */
  readonly portionsByCode?: (codes: readonly string[]) => Promise<EntityDocument[]>;
}

/**
 * The routes of another service's entity that a relation reads, as its `@Remote` of
 * `@leyyo/entity-http` has them (`ProductRemote extends ProductApi`): `POST .../pairs` and
 * `POST .../portions` (and `POST .../portions/find` for codes), each answering `{ items }`.
 */
export interface RemotePairSource {
  pairsOf(input: { ids: string[] }): Promise<{ readonly items: readonly Pair[] }>;
  portionsOf(input: { ids: string[] }): Promise<{ readonly items: readonly EntityDocument[] }>;
  /**
   * `POST .../portions/find` with `{ codes }`: the portions of the codes, each with its code under
   * the code field's name. Optional, so a remote of an older contract still takes ids.
   */
  portionsByCode?(input: {
    codes: string[];
  }): Promise<{ readonly items: readonly EntityDocument[] }>;
}

/** The pair sources of the entities, by FQN. */
export interface PairSources {
  /**
   * Reads the entity (its class, or its FQN) through the `@Remote` of the service that owns it:
   * `pairSources.remote(Product, inject(ProductRemote))`. A local repository of the entity wins.
   * The address comes from the `@Remote`'s config.
   * @throws {DeveloperError} `leyyo.entity.duplicate-pair-source`, `leyyo.entity.invalid-topic-fqn`.
   */
  remote(entity: AnyClass | string, remote: RemotePairSource): void;
  /** The source of the entity: its local repository, else its remote; `undefined` when none. */
  find(entity: string): PairSource | undefined;
  /**
   * The source of the files of a file hook of `@leyyo/file` (`@FileRelation`), by the hook's name:
   * its pairs (`FilePair`s) in parts of `RelationSettings.partSize`; `undefined` when the hook is
   * not attached. Its pairs are never cached: a file's link may be signed and expire. It is not in
   * `entities()`: files have no pair topics.
   */
  file(hook: string): PairSource | undefined;
  /** The FQNs of every pair source: the local repositories and the remotes, each once. */
  entities(): readonly string[];
  /**
   * Calls back with the FQN of every pair source added from now on (a repository made, a remote
   * registered); returns what stops it. `EntityPairListener` subscribes to their topics with it.
   */
  onAdded(callback: (entity: string) => void): () => void;
  /** Only for tests: forgets every remote. */
  $testReset(): void;
}

/** Splits ids into parts of `RelationSettings.partSize`. */
export function partsOf<T>(items: readonly T[]): T[][] {
  const size = Math.max(1, settings.get(RelationSettings).partSize);
  const parts: T[][] = [];
  for (let at = 0; at < items.length; at += size) {
    parts.push(items.slice(at, at + size));
  }
  return parts;
}

class RemoteSource implements PairSource {
  readonly isLocal = false;
  readonly portionsByCode?: (codes: readonly string[]) => Promise<EntityDocument[]>;

  constructor(
    readonly entity: string,
    readonly isolation: readonly string[] | undefined,
    readonly code: string | undefined,
    private readonly _remote: RemotePairSource,
  ) {
    const byCode = _remote.portionsByCode?.bind(_remote);
    if (byCode !== undefined) {
      this.portionsByCode = async (codes) => {
        const parts = await Promise.all(partsOf(codes).map((part) => byCode({ codes: part })));
        return parts.flatMap((p) => [...p.items]);
      };
    }
  }

  async pairsOf(ids: readonly string[]): Promise<Pair[]> {
    const parts = await Promise.all(
      partsOf(ids).map((part) => this._remote.pairsOf({ ids: part })),
    );
    return parts.flatMap((p) => [...p.items]);
  }

  async portionsOf(ids: readonly string[]): Promise<EntityDocument[]> {
    const parts = await Promise.all(
      partsOf(ids).map((part) => this._remote.portionsOf({ ids: part })),
    );
    return parts.flatMap((p) => [...p.items]);
  }
}

class PairSourcesImpl implements PairSources {
  private readonly _remotes = new Map<string, PairSource>();
  private readonly _callbacks = new Set<(entity: string) => void>();

  remote(entity: AnyClass | string, remote: RemotePairSource): void {
    const fqn = typeof entity === 'string' ? entity : (getFqn(entity) ?? entity.name);
    entityNames.assertTopics(fqn);
    if (this._remotes.has(fqn)) {
      throw new DeveloperError(
        'leyyo.entity.duplicate-pair-source',
        `${fqn} has a remote pair source already`,
        {
          entity: fqn,
          hint: 'Relations read the pairs and portions of an entity from one source, so it is registered once.',
          fix: 'Call pairSources.remote(Product, inject(ProductRemote)) once at startup, not per module or request.',
        },
      );
    }
    const def =
      typeof entity !== 'string' && entityMeta.isEntity(entity) ? entityMeta.of(entity) : undefined;
    this._remotes.set(fqn, new RemoteSource(fqn, def?.isolation, def?.code, remote));
    for (const callback of this._callbacks) {
      callback(fqn);
    }
  }

  find(entity: string): PairSource | undefined {
    const repo = repositories.findByFqn(entity);
    if (repo !== undefined) {
      return {
        entity,
        isLocal: true,
        isolation: repo.definition.isolation,
        code: repo.definition.code,
        pairsOf: (ids) => repo.pairs(ids),
        portionsOf: (ids) => repo.portions(ids),
        portionsByCode: (codes) => repo.portionsByCode(codes),
      };
    }
    return this._remotes.get(entity);
  }

  file(hook: string): PairSource | undefined {
    const found = entityFiles.hookOf(hook);
    if (found === undefined) {
      return undefined;
    }
    return {
      entity: `leyyo.file.${hook}`,
      isLocal: false,
      // Unknown: the pairs are never kept in the pair caches.
      isolation: undefined,
      code: undefined,
      pairsOf: async (ids) => {
        const parts = await Promise.all(partsOf(ids).map((part) => found.pairs(part)));
        return parts.flatMap((p) => [...p]);
      },
      portionsOf: (ids) => Promise.resolve(ids.map((id) => ({ id }))),
    };
  }

  entities(): readonly string[] {
    return [
      ...new Set([...repositories.list().map((r) => r.definition.fqn), ...this._remotes.keys()]),
    ];
  }

  onAdded(callback: (entity: string) => void): () => void {
    const offRepositories = repositories.onAdded((r) => {
      callback(r.definition.fqn);
    });
    this._callbacks.add(callback);
    return () => {
      offRepositories();
      this._callbacks.delete(callback);
    };
  }

  $testReset(): void {
    this._remotes.clear();
  }
}

/** The pair sources of the entities, by FQN. */
export const pairSources: PairSources = new PairSourcesImpl();

/**
 * The local pair cache of the process: the pairs read for views and reports, by entity, isolation,
 * id and language, for `RelationSettings.pairCacheTtlMs`. A write of this process clears its
 * record; writes of other pods and services clear it through `{entity}.pair-changed`
 * (`RelationSettings.pairEvents`, `EntityPairListener`), else through the time to live. Missing
 * records are never kept.
 */
class PairCache {
  // key -> language -> entry; a Map keeps the insertion order, so the oldest go first.
  private readonly _entries = new Map<string, Map<string, { pair: Pair; until: number }>>();
  private _size = 0;

  /** The cached pair, or `undefined`. */
  get(entity: string, iso: string, id: string, language: string): Pair | undefined {
    const entry = this._entries.get(this._key(entity, iso, id))?.get(language);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.until < Date.now()) {
      this.clear(entity, iso, id);
      return undefined;
    }
    return entry.pair;
  }

  /** Keeps a pair. */
  set(entity: string, iso: string, language: string, pair: Pair): void {
    const { pairCacheTtlMs, pairCacheMax } = settings.get(RelationSettings);
    if (pairCacheTtlMs <= 0 || pairCacheMax <= 0) {
      return;
    }
    const key = this._key(entity, iso, pair.id);
    const byLanguage = this._entries.get(key) ?? new Map<string, { pair: Pair; until: number }>();
    if (!byLanguage.has(language)) {
      this._size++;
    }
    byLanguage.set(language, { pair, until: Date.now() + pairCacheTtlMs });
    this._entries.delete(key);
    this._entries.set(key, byLanguage);
    while (this._size > pairCacheMax) {
      const [oldest, entries] = this._entries.entries().next().value ?? [];
      if (oldest === undefined || entries === undefined) {
        break;
      }
      this._entries.delete(oldest);
      this._size -= entries.size;
    }
  }

  /** Forgets a record in every language. */
  clear(entity: string, iso: string, id: string): void {
    const key = this._key(entity, iso, id);
    this._size -= this._entries.get(key)?.size ?? 0;
    this._entries.delete(key);
  }

  /** Forgets the records of an entity, of one isolation (`entityNames.isolationKey`) when given. */
  clearEntity(entity: string, iso?: string): void {
    const start = iso === undefined ? `${entity}\u0000` : `${entity}\u0000${iso}\u0000`;
    for (const [key, entries] of this._entries) {
      if (key.startsWith(start)) {
        this._size -= entries.size;
        this._entries.delete(key);
      }
    }
  }

  /** Forgets everything. */
  reset(): void {
    this._entries.clear();
    this._size = 0;
  }

  private _key(entity: string, iso: string, id: string): string {
    return `${entity}\u0000${iso}\u0000${id}`;
  }
}

/** The local pair cache of the process. */
export const pairCache: PairCache = new PairCache();

/** The pairs of one record in the shared pair cache, by language (`''` for none). */
export type SharedPairs = Record<string, Pair>;

/** A key the writer retired stays closed to readers this long, in seconds. */
const PAIR_GUARD_SECONDS = 60;

const log = logger.named('leyyo.entity.SharedPairCache');

/**
 * The shared pair cache: the second level after the local pair cache, on the cache connection
 * named in `RelationSettings.sharedPairCache` (none when it is empty), shared by the pods of the
 * service under its own prefix. One key per record holds its pairs by language:
 * `<prefix>:<entity>:<isolation>:pair:<id>`, `<entity>` the FQN with every part in kebab-case
 * (`velo.shop.order-line`), `<isolation>` the values joined with `.` (`-` for a global
 * entity), each encoded by `entityNames.keyPart`, so no value can stand for two. Missing records are never kept (a missing source is named `?{id}`).
 *
 * The writer retires the key after every write of the record (`retire`): the value goes and the
 * key refuses readers' writes for `PAIR_GUARD_SECONDS`, so a read that started before the write
 * cannot put the old pair back. Every other service (and every pod) retires its own key when
 * `EntityPairListener` hears the record's `{entity}.pair-changed`. An unavailable cache only costs
 * a read of the source.
 */
class SharedPairCache {
  /** The connection of the shared pair cache, or `undefined` when none is named. */
  connection(): CacheBase | undefined {
    const name = settings.get(RelationSettings).sharedPairCache;
    return name === '' ? undefined : cache.get(name);
  }

  /**
   * The key of a record; `iso` as the local pair cache has it (`entityNames.isolationKey`: each
   * value encoded, so it holds neither `.` nor `:`).
   */
  key(entity: string, iso: string, id: string): string {
    const isolation = iso === '' ? '-' : iso.split('::').join('.');
    return [entityNames.key(entity), isolation, 'pair', id].join(':');
  }

  /** The pairs of the records found, by id; empty when the cache is unavailable. */
  async read(
    conn: CacheBase,
    entity: string,
    iso: string,
    ids: readonly string[],
  ): Promise<Map<string, SharedPairs>> {
    const out = new Map<string, SharedPairs>();
    if (ids.length === 0) {
      return out;
    }
    const values = await this._call(entity, () =>
      conn.getMany(ids.map((id) => this.key(entity, iso, id))),
    );
    const corrupt: string[] = [];
    ids.forEach((id, index) => {
      const value = values?.[index];
      if (value === undefined) {
        return;
      }
      const parsed = this._parse(value);
      if (parsed === undefined) {
        corrupt.push(this.key(entity, iso, id));
      } else {
        out.set(id, parsed);
      }
    });
    if (corrupt.length > 0) {
      // A corrupt or foreign value is a miss: the source is read, and the key goes so the next
      // read writes a good one instead of failing again until its TTL.
      log.warn('the shared pair cache holds values that are not pairs; they are dropped', {
        entity,
        keys: corrupt,
      });
      await this._call(entity, () => conn.delete(corrupt));
    }
    return out;
  }

  /** The pairs of a cached value, or `undefined` when it is not JSON of an object. */
  private _parse(value: string): SharedPairs | undefined {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      return undefined;
    }
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as SharedPairs)
      : undefined;
  }

  /**
   * Keeps the pairs read from the source in one language, next to the languages the key held
   * (`known`); a key the writer retired meanwhile refuses them.
   */
  async write(
    conn: CacheBase,
    entity: string,
    iso: string,
    language: string,
    pairs: readonly Pair[],
    known: ReadonlyMap<string, SharedPairs>,
  ): Promise<void> {
    const ttl = Math.ceil(settings.get(RelationSettings).sharedPairCacheTtlMs / 1000);
    if (ttl <= 0 || pairs.length === 0) {
      return;
    }
    await this._call(entity, () =>
      Promise.all(
        pairs.map((pair) =>
          conn.setIfNewer(
            this.key(entity, iso, pair.id),
            JSON.stringify({ ...known.get(pair.id), [language]: pair }),
            0,
            ttl,
          ),
        ),
      ),
    );
  }

  /**
   * After a write of the record, or its pair event: the key of this service goes, closed to readers
   * for a moment. Returns whether it is done (also without a shared pair cache); `false` when the
   * cache was unavailable, so the writer can do it again later.
   */
  async retire(entity: string, iso: string, id: string): Promise<boolean> {
    const conn = this.connection();
    if (conn === undefined) {
      return true;
    }
    const done = await this._call(entity, async () => {
      await conn.retire(this.key(entity, iso, id), 1, PAIR_GUARD_SECONDS);
      return true;
    });
    return done === true;
  }

  /**
   * Clears the keys of this service for records of an entity: the ids in one isolation, or every
   * key of the entity (of one isolation when given) when the cache can list its keys.
   */
  async clear(
    entity: string,
    iso: string | undefined,
    ids: readonly string[] | undefined,
  ): Promise<void> {
    const conn = this.connection();
    if (conn === undefined) {
      return;
    }
    if (ids !== undefined && iso !== undefined) {
      await this._call(entity, () => conn.delete(ids.map((id) => this.key(entity, iso, id))));
      return;
    }
    if (!conn.canScan) {
      log.warn('the shared pair cache cannot list its keys; the pairs leave with their TTL', {
        entity,
      });
      return;
    }
    const isolation = iso === undefined ? '' : `${iso === '' ? '-' : iso.split('::').join('.')}:`;
    await this._call(entity, () => conn.deleteByPrefix(`${entityNames.key(entity)}:${isolation}`));
  }

  private async _call<R>(entity: string, call: () => Promise<R>): Promise<R | undefined> {
    try {
      return await call();
    } catch (e) {
      // Any failure of the cache but a mistake in the code (`DeveloperError`) is skipped: the
      // shared pair cache only keeps copies of the source (`cas.1.3`).
      if (!(e instanceof DeveloperError)) {
        log.warn('the shared pair cache failed, reading the source', BaseError.cast(e), {
          entity,
        });
        return undefined;
      }
      throw e;
    }
  }
}

/** The shared pair cache of the services. */
export const sharedPairCache: SharedPairCache = new SharedPairCache();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.relations', () => {
  pairSources.$testReset();
  pairCache.reset();
});
