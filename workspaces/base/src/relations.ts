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
import type { DisplayLookup, FilterCondition, ReportFn } from '@leyyo/entity-types';
import type { EntityDocument } from './decorators.ts';
import { entityNames } from './entity-names.ts';
import { entityFiles } from './file-relations.ts';
import { entityMeta } from './meta.ts';
import { RelationSettings } from './relation.settings.ts';
import { repositories } from './repositories.ts';
import { FQN } from './leyyo/namespace.ts';

/**
 * Where the relations to an entity read its records: the lookups going out (views, reports) and the
 * refs going in (writes). The local repository of an entity is one; an entity of another
 * service is read through its `@Remote` (`lookupSources.remote(...)`). Both answer the same shapes,
 * so a relation works alike for a local and a remote target.
 */
/**
 * The values of a `@Rollup` of another entity asked of the counted entity (entity-830): one value
 * of its live records per owner id, the records that point to the owner through `via`.
 */
export interface RollupRequest {
  /** The isolation values of the records to count, by name; names the entity has not are left out. */
  readonly isolation: Readonly<Record<string, string>>;
  /** The relation of the counted entity to the owner. */
  readonly via: string;
  readonly fn: ReportFn;
  /** The field `fn` works on; none for `count`. */
  readonly name?: string;
  readonly where?: readonly FilterCondition[];
  /** The owner ids. */
  readonly ids: readonly string[];
}

/** One value of `RollupRequest`: an owner id with its value. */
export interface RollupValue {
  readonly id: string;
  readonly value: unknown;
}

/**
 *
 */
export interface LookupSource {
  /** The FQN of the entity. */
  readonly entity: string;
  /** Whether the entity is this service's own (a repository of the process). */
  readonly isLocal: boolean;
  /**
   * The isolation names of the entity (`[]` for a global one); `undefined` for a remote given by
   * its FQN only, whose lookups are then never kept in the local lookup cache.
   */
  readonly isolation: readonly string[] | undefined;
  /** Whether its lookups depend on the caller (`RemoteOptions.isCallerBound`). */
  readonly isCallerBound?: boolean;
  /** The lookups of the live records of the ids, in their order; missing ones are left out. */
  lookupsOf(ids: readonly string[]): Promise<DisplayLookup[]>;
  /** The refs of the live records of the ids, in their order; missing ones are left out. */
  refsOf(ids: readonly string[]): Promise<EntityDocument[]>;
  /**
   * The code field of the entity (`@Unique({ isCode: true })`); `undefined` when it has none or it
   * is not known (a remote given by its FQN only).
   */
  readonly code: string | undefined;
  /**
   * The refs of the live records of the codes, each with its code under the code field's name;
   * missing ones are left out. Missing on a remote without the route (`POST .../refs/find`).
   */
  readonly refsByCode?: (codes: readonly string[]) => Promise<EntityDocument[]>;
  /**
   * The values of a rollup that counts this entity, per owner id; an owner no record points to is
   * missing. Missing on a remote without the route (`POST .../rollups`).
   */
  readonly rollupsOf?: (request: RollupRequest) => Promise<Map<string, unknown>>;
}

/**
 * The routes of another service's entity that a relation reads, as its `@Remote` of
 * `@leyyo/entity-http` has them (`ProductRemote extends ProductApi`): `POST .../lookups` and
 * `POST .../refs` (and `POST .../refs/find` for codes), each answering `{ items }`.
 */
export interface RemoteLookupSource {
  /** `POST .../lookups` with `{ ids }`: the display lookups of the ids, in `{ items }`. */
  lookupsOf(input: { ids: string[] }): Promise<{ readonly items: readonly DisplayLookup[] }>;
  /** `POST .../refs` with `{ ids }`: the refs (the fields a relation copies) of the ids. */
  refsOf(input: { ids: string[] }): Promise<{ readonly items: readonly EntityDocument[] }>;
  /**
   * `POST .../refs/find` with `{ codes }`: the refs of the codes, each with its code under
   * the code field's name. Optional, so a remote of an older contract still takes ids.
   */
  refsByCode?(input: { codes: string[] }): Promise<{ readonly items: readonly EntityDocument[] }>;
  /**
   * `POST .../rollups`: the values of a rollup of another entity that counts this one, per owner
   * id (entity-830). Optional, so a remote of an older contract still serves lookups and refs.
   */
  rollupsOf?(input: RollupRequest): Promise<{ readonly items: readonly RollupValue[] }>;
}

/** How the relations read a remote (`lookupSources.remote`). */
export interface RemoteOptions {
  /**
   * The remote forwards the caller and its service answers `lookupsOf` by the caller (a query
   * filter, `@Owner`). In a caller's call its lookups are then asked for each time and never
   * cached, a record it does not answer is hidden, and a write may only name one it answers.
   * Without it (default) the lookups are cached for every caller of the isolation, so the entity
   * must be one whose names every caller may see.
   */
  readonly isCallerBound?: boolean;
}

/** The lookup sources of the entities, by FQN. */
export interface LookupSources {
  /**
   * Reads the entity (its class, or its FQN) through the `@Remote` of the service that owns it:
   * `lookupSources.remote(Product, inject(ProductRemote))`. A local repository of the entity wins.
   * The address comes from the `@Remote`'s config.
   * @throws {DeveloperError} `leyyo.entity.duplicate-lookup-source`, `leyyo.entity.invalid-topic-fqn`.
   */
  remote(entity: AnyClass | string, remote: RemoteLookupSource, options?: RemoteOptions): void;
  /** The source of the entity: its local repository, else its remote; `undefined` when none. */
  find(entity: string): LookupSource | undefined;
  /**
   * The source of the files of a file hook of `@leyyo/file` (`@FileRelation`), by the hook's name:
   * its lookups (`FileLookup`s) in parts of `RelationSettings.partSize`; `undefined` when the hook is
   * not attached. Its lookups are never cached: a file's link may be signed and expire. It is not in
   * `entities()`: files have no lookup topics.
   */
  file(hook: string): LookupSource | undefined;
  /** The FQNs of every lookup source: the local repositories and the remotes, each once. */
  entities(): readonly string[];
  /**
   * Calls back with the FQN of every lookup source added from now on (a repository made, a remote
   * registered); returns what stops it. `EntityLookupListener` subscribes to their topics with it.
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

class RemoteSource implements LookupSource {
  readonly isLocal = false;
  readonly refsByCode?: (codes: readonly string[]) => Promise<EntityDocument[]>;
  readonly rollupsOf?: (request: RollupRequest) => Promise<Map<string, unknown>>;

  constructor(
    readonly entity: string,
    readonly isolation: readonly string[] | undefined,
    readonly code: string | undefined,
    private readonly _remote: RemoteLookupSource,
    readonly isCallerBound: boolean,
  ) {
    const byCode = _remote.refsByCode?.bind(_remote);
    if (byCode !== undefined) {
      this.refsByCode = async (codes) => {
        const parts = await Promise.all(partsOf(codes).map((part) => byCode({ codes: part })));
        return parts.flatMap((p) => [...p.items]);
      };
    }
    const rollups = _remote.rollupsOf?.bind(_remote);
    if (rollups !== undefined) {
      this.rollupsOf = async (request) => {
        const parts = await Promise.all(
          partsOf(request.ids).map((ids) => rollups({ ...request, ids })),
        );
        return new Map(parts.flatMap((p) => p.items.map((i) => [i.id, i.value] as const)));
      };
    }
  }

  async lookupsOf(ids: readonly string[]): Promise<DisplayLookup[]> {
    const parts = await Promise.all(
      partsOf(ids).map((part) => this._remote.lookupsOf({ ids: part })),
    );
    return parts.flatMap((p) => [...p.items]);
  }

  async refsOf(ids: readonly string[]): Promise<EntityDocument[]> {
    const parts = await Promise.all(partsOf(ids).map((part) => this._remote.refsOf({ ids: part })));
    return parts.flatMap((p) => [...p.items]);
  }
}

class LookupSourcesImpl implements LookupSources {
  private readonly _remotes = new Map<string, LookupSource>();
  private readonly _callbacks = new Set<(entity: string) => void>();

  remote(entity: AnyClass | string, remote: RemoteLookupSource, options: RemoteOptions = {}): void {
    const fqn = typeof entity === 'string' ? entity : (getFqn(entity) ?? entity.name);
    entityNames.assertTopics(fqn);
    if (this._remotes.has(fqn)) {
      throw new DeveloperError(
        'leyyo.entity.duplicate-lookup-source',
        `${fqn} has a remote lookup source already`,
        {
          entity: fqn,
          hint: 'Relations read the lookups and refs of an entity from one source, so it is registered once.',
          fix: 'Call lookupSources.remote(Product, inject(ProductRemote)) once at startup, not per module or request.',
        },
      );
    }
    const def =
      typeof entity !== 'string' && entityMeta.isEntity(entity) ? entityMeta.of(entity) : undefined;
    this._remotes.set(
      fqn,
      new RemoteSource(fqn, def?.isolation, def?.code, remote, options.isCallerBound === true),
    );
    for (const callback of this._callbacks) {
      callback(fqn);
    }
  }

  find(entity: string): LookupSource | undefined {
    const repo = repositories.findByFqn(entity);
    if (repo !== undefined) {
      return {
        entity,
        isLocal: true,
        isolation: repo.definition.isolation,
        code: repo.definition.code,
        lookupsOf: (ids) => repo.lookups(ids),
        refsOf: (ids) => repo.refs(ids),
        refsByCode: (codes) => repo.refsByCode(codes),
        rollupsOf: (request) => repo.rollupsFor(request),
      };
    }
    return this._remotes.get(entity);
  }

  file(hook: string): LookupSource | undefined {
    const found = entityFiles.hookOf(hook);
    if (found === undefined) {
      return undefined;
    }
    return {
      entity: `leyyo.file.${hook}`,
      isLocal: false,
      // Unknown: the lookups are never kept in the lookup caches.
      isolation: undefined,
      code: undefined,
      lookupsOf: async (ids) => {
        const parts = await Promise.all(partsOf(ids).map((part) => found.lookups(part)));
        return parts.flatMap((p) => [...p]);
      },
      refsOf: (ids) => Promise.resolve(ids.map((id) => ({ id }))),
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

/** The lookup sources of the entities, by FQN. */
export const lookupSources: LookupSources = new LookupSourcesImpl();

/**
 * The local lookup cache of the process: the lookups read for views and reports, by entity, isolation,
 * id and language, for `RelationSettings.lookupCacheTtlMs`. A write of this process clears its
 * record; writes of other pods and services clear it through `{entity}.lookup-changed`
 * (`RelationSettings.lookupEvents`, `EntityLookupListener`), else through the time to live. A
 * missing record is kept as "not found" for `RelationSettings.lookupMissTtlMs` (`cas.1.1`, entity-26).
 */
/** An entry of the local lookup cache: a lookup, or none for a missing record. */
interface LookupEntry {
  readonly lookup: DisplayLookup | undefined;
  readonly until: number;
}

/** The key of "not found" in both lookup caches, in place of a language: `!` is no language tag. */
const MISSING_LANGUAGE = '!';

class LookupCache {
  // key -> language -> entry; a Map keeps the insertion order, so the oldest go first. A missing
  // record has one entry under `MISSING_LANGUAGE` and no lookup.
  private readonly _entries = new Map<string, Map<string, LookupEntry>>();
  private _size = 0;
  /** How many clears of a record run now, by key. */
  private readonly _clearing = new Map<string, number>();

  /** The cached lookup, or `undefined`. */
  get(entity: string, iso: string, id: string, language: string): DisplayLookup | undefined {
    return this._valid(entity, iso, id, language)?.lookup;
  }

  /** Whether the record is cached as missing ("not found"). */
  isMissing(entity: string, iso: string, id: string): boolean {
    return this._valid(entity, iso, id, MISSING_LANGUAGE) !== undefined;
  }

  /** Keeps a lookup. */
  set(entity: string, iso: string, language: string, lookup: DisplayLookup): void {
    const { lookupCacheTtlMs } = settings.get(RelationSettings);
    this._keep(this._key(entity, iso, lookup.id), language, lookup, lookupCacheTtlMs);
  }

  /** Keeps "not found" for a record, in every language. */
  setMissing(entity: string, iso: string, id: string): void {
    const { lookupMissTtlMs } = settings.get(RelationSettings);
    this._keep(this._key(entity, iso, id), MISSING_LANGUAGE, undefined, lookupMissTtlMs);
  }

  /** The entry of a language while it lives; an outlived one forgets the record. */
  private _valid(
    entity: string,
    iso: string,
    id: string,
    language: string,
  ): LookupEntry | undefined {
    const entry = this._entries.get(this._key(entity, iso, id))?.get(language);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.until < Date.now()) {
      this.clear(entity, iso, id);
      return undefined;
    }
    return entry;
  }

  /** Keeps one entry; a lookup and "not found" of one record never stand side by side. */
  private _keep(
    key: string,
    language: string,
    lookup: DisplayLookup | undefined,
    ttlMs: number,
  ): void {
    const { lookupCacheTtlMs, lookupCacheMax } = settings.get(RelationSettings);
    if (this._clearing.has(key) || ttlMs <= 0 || lookupCacheTtlMs <= 0 || lookupCacheMax <= 0) {
      return;
    }
    const known = this._entries.get(key);
    const isMissing = lookup === undefined;
    // A new key, or one of the other kind (a lookup over "not found", or the other way), starts anew.
    const byLanguage =
      known?.has(MISSING_LANGUAGE) !== isMissing ? new Map<string, LookupEntry>() : known;
    if (byLanguage !== known) {
      this._size -= known?.size ?? 0;
    }
    if (!byLanguage.has(language)) {
      this._size++;
    }
    byLanguage.set(language, { lookup, until: Date.now() + ttlMs });
    this._entries.delete(key);
    this._entries.set(key, byLanguage);
    while (this._size > lookupCacheMax) {
      const [oldest, entries] = this._entries.entries().next().value ?? [];
      if (oldest === undefined || entries === undefined) {
        break;
      }
      this._entries.delete(oldest);
      this._size -= entries.size;
    }
  }

  /**
   * Forgets a record whose write committed, and keeps nothing of it until the clear of the shared
   * lookup cache has ended: what that one holds may be the lookup from before the write.
   * @returns what ends it.
   */
  beginClear(entity: string, iso: string, id: string): () => void {
    const key = this._key(entity, iso, id);
    this.clear(entity, iso, id);
    this._clearing.set(key, (this._clearing.get(key) ?? 0) + 1);
    return () => {
      const left = (this._clearing.get(key) ?? 1) - 1;
      if (left > 0) {
        this._clearing.set(key, left);
      } else {
        this._clearing.delete(key);
      }
    };
  }

  /** Whether a clear of the record runs (`beginClear`): its source is read, neither lookup cache. */
  isClearing(entity: string, iso: string, id: string): boolean {
    return this._clearing.has(this._key(entity, iso, id));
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
    this._clearing.clear();
    this._size = 0;
  }

  private _key(entity: string, iso: string, id: string): string {
    return `${entity}\u0000${iso}\u0000${id}`;
  }
}

/** The local lookup cache of the process. */
export const lookupCache: LookupCache = new LookupCache();

/** The lookups of one record in the shared lookup cache, by language (`''` for none). */
export type SharedLookups = Record<string, DisplayLookup>;

/** A key the writer retired stays closed to readers this long, in seconds. */
const LOOKUP_GUARD_SECONDS = 60;

const log = logger.named(FQN.of('SharedLookupCache'));

/**
 * The shared lookup cache: the second level after the local lookup cache, on the cache connection
 * named in `RelationSettings.sharedLookupCache` (none when it is empty), shared by the pods of the
 * service under its own prefix. One key per record holds its lookups by language:
 * `<prefix>:<entity>:<isolation>:lookup:<id>`, `<entity>` the FQN with every part in kebab-case
 * (`velo.shop.order-line`), `<isolation>` the values joined with `.` (`-` for a global
 * entity), each encoded by `entityNames.keyPart`, so no value can stand for two. A missing record
 * is kept as `{ "!": true }` for `RelationSettings.lookupMissTtlMs` (`cas.1.1`, entity-26); its view
 * names it `?{id}`.
 *
 * The writer retires the key after every write of the record (`retire`): the value goes and the
 * key refuses readers' writes for `LOOKUP_GUARD_SECONDS`, so a read that started before the write
 * cannot put the old lookup back. Every other service (and every pod) retires its own key when
 * `EntityLookupListener` hears the record's `{entity}.lookup-changed`. An unavailable cache only costs
 * a read of the source.
 */
class SharedLookupCache {
  /** The connection of the shared lookup cache, or `undefined` when none is named. */
  connection(): CacheBase | undefined {
    const name = settings.get(RelationSettings).sharedLookupCache;
    return name === '' ? undefined : cache.get(name);
  }

  /**
   * The key of a record; `iso` as the local lookup cache has it (`entityNames.isolationKey`: each
   * value encoded, so it holds neither `.` nor `:`).
   */
  key(entity: string, iso: string, id: string): string {
    const isolation = iso === '' ? '-' : iso.split('::').join('.');
    return [entityNames.key(entity), isolation, 'lookup', id].join(':');
  }

  /** The lookups of the records found, by id; empty when the cache is unavailable. */
  async read(
    conn: CacheBase,
    entity: string,
    iso: string,
    ids: readonly string[],
  ): Promise<Map<string, SharedLookups>> {
    const out = new Map<string, SharedLookups>();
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
      log.warn('the shared lookup cache holds values that are not lookups; they are dropped', {
        entity,
        keys: corrupt,
      });
      await this._call(entity, () => conn.delete(corrupt));
    }
    return out;
  }

  /** Whether a value read is "not found" (`writeMissing`). */
  isMissing(lookups: SharedLookups): boolean {
    return Object.hasOwn(lookups, MISSING_LANGUAGE);
  }

  /** Keeps "not found" for records the source did not have; a retired key refuses it. */
  async writeMissing(
    conn: CacheBase,
    entity: string,
    iso: string,
    ids: readonly string[],
  ): Promise<void> {
    const ttl = Math.ceil(settings.get(RelationSettings).lookupMissTtlMs / 1000);
    if (ttl <= 0 || ids.length === 0) {
      return;
    }
    const value = JSON.stringify({ [MISSING_LANGUAGE]: true });
    await this._call(entity, () =>
      Promise.all(ids.map((id) => conn.setIfNewer(this.key(entity, iso, id), value, 0, ttl))),
    );
  }

  /** The lookups of a cached value, or `undefined` when it is not JSON of an object. */
  private _parse(value: string): SharedLookups | undefined {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      return undefined;
    }
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as SharedLookups)
      : undefined;
  }

  /**
   * Keeps the lookups read from the source in one language, next to the languages the key held
   * (`known`); a key the writer retired meanwhile refuses them.
   */
  async write(
    conn: CacheBase,
    entity: string,
    iso: string,
    language: string,
    lookups: readonly DisplayLookup[],
    known: ReadonlyMap<string, SharedLookups>,
  ): Promise<void> {
    const ttl = Math.ceil(settings.get(RelationSettings).sharedLookupCacheTtlMs / 1000);
    if (ttl <= 0 || lookups.length === 0) {
      return;
    }
    await this._call(entity, () =>
      Promise.all(
        lookups.map((lookup) => {
          // A record cached as missing and found now starts its languages anew.
          const kept = known.get(lookup.id);
          const languages = kept === undefined || this.isMissing(kept) ? {} : kept;
          return conn.setIfNewer(
            this.key(entity, iso, lookup.id),
            JSON.stringify({ ...languages, [language]: lookup }),
            0,
            ttl,
          );
        }),
      ),
    );
  }

  /**
   * After a write of the record, or its lookup event: the key of this service goes, closed to readers
   * for a moment. Returns whether it is done (also without a shared lookup cache); `false` when the
   * cache was unavailable, so the writer can do it again later.
   */
  async retire(entity: string, iso: string, id: string): Promise<boolean> {
    const conn = this.connection();
    if (conn === undefined) {
      return true;
    }
    const done = await this._call(entity, async () => {
      await conn.retire(this.key(entity, iso, id), 1, LOOKUP_GUARD_SECONDS);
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
      log.warn('the shared lookup cache cannot list its keys; the lookups leave with their TTL', {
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
      // shared lookup cache only keeps copies of the source (`cas.1.3`).
      if (!(e instanceof DeveloperError)) {
        log.warn('the shared lookup cache failed, reading the source', BaseError.cast(e), {
          entity,
        });
        return undefined;
      }
      throw e;
    }
  }
}

/** The shared lookup cache of the services. */
export const sharedLookupCache: SharedLookupCache = new SharedLookupCache();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.relations', () => {
  lookupSources.$testReset();
  lookupCache.reset();
});
