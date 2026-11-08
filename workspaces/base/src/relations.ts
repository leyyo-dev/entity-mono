import { DeveloperError, getFqn, settings, testResets, type AnyClass } from '@leyyo/core';
import type { Pair } from '@leyyo/entity-types';
import type { EntityDocument } from './decorators.ts';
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
}

/**
 * The routes of another service's entity that a relation reads, as its `@Remote` of
 * `@leyyo/entity-http` has them (`ProductRemote extends ProductApi`): `POST .../pairs` and
 * `POST .../portions`, each answering `{ items }`.
 */
export interface RemotePairSource {
  pairsOf(input: { ids: string[] }): Promise<{ readonly items: readonly Pair[] }>;
  portionsOf(input: { ids: string[] }): Promise<{ readonly items: readonly EntityDocument[] }>;
}

/** The pair sources of the entities, by FQN. */
export interface PairSources {
  /**
   * Reads the entity (its class, or its FQN) through the `@Remote` of the service that owns it:
   * `pairSources.remote(Product, inject(ProductRemote))`. A local repository of the entity wins.
   * The address comes from the `@Remote`'s config.
   * @throws {DeveloperError} `leyyo.entity.duplicate-pair-source`.
   */
  remote(entity: AnyClass | string, remote: RemotePairSource): void;
  /** The source of the entity: its local repository, else its remote; `undefined` when none. */
  find(entity: string): PairSource | undefined;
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

  constructor(
    readonly entity: string,
    readonly isolation: readonly string[] | undefined,
    private readonly _remote: RemotePairSource,
  ) {}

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

  remote(entity: AnyClass | string, remote: RemotePairSource): void {
    const fqn = typeof entity === 'string' ? entity : (getFqn(entity) ?? entity.name);
    if (this._remotes.has(fqn)) {
      throw new DeveloperError(
        'leyyo.entity.duplicate-pair-source',
        'The entity has a remote pair source already',
        { entity: fqn },
      );
    }
    const isolation =
      typeof entity !== 'string' && entityMeta.isEntity(entity)
        ? entityMeta.of(entity).isolation
        : undefined;
    this._remotes.set(fqn, new RemoteSource(fqn, isolation, remote));
  }

  find(entity: string): PairSource | undefined {
    const repo = repositories.findByFqn(entity);
    if (repo !== undefined) {
      return {
        entity,
        isLocal: true,
        isolation: repo.definition.isolation,
        pairsOf: (ids) => repo.pairs(ids),
        portionsOf: (ids) => repo.portions(ids),
      };
    }
    return this._remotes.get(entity);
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
 * record; writes of other pods and services reach it only through the time to live (invalidation
 * events come later). Missing records are never kept.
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

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.relations', () => {
  pairSources.$testReset();
  pairCache.reset();
});
