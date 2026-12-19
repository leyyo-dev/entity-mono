import { hub, logger, settings, systemInfo } from '@leyyo/core';
import { entityNames } from './entity-names.ts';
import { EntityCacheSettings } from './entity-cache.settings.ts';
import { entityViews } from './entity-view.ts';
import { EntityViewSettings } from './entity-view.settings.ts';
import { lookupCache, sharedLookupCache } from './relations.ts';
import { repositories } from './repositories.ts';

/**
 * A clear of the cache of records, sent down by the central application on `entity.clear-cache`
 * (`docs/hooks.md` 6.10 of leyyo/common-mono): the records of an entity whose cached value is
 * wrong. Every service that holds them clears them: the one with the entity's repository its
 * records, every service its lookups of them.
 */
export interface EntityCacheClear {
  /** The service; every service without it. */
  readonly service?: string;
  /** The entity's FQN. */
  readonly entity: string;
  /** The isolation values, by name; all of them with `ids`. */
  readonly isolation?: Readonly<Record<string, string>>;
  /** The ids of the records; every record of the entity (of the isolation) without them. */
  readonly ids?: readonly string[];
  /** Why, in a few words; it goes into the log. */
  readonly reason?: string;
  /** Who sent it. */
  readonly by?: string;
}

/** Clears the cache of records when the hub asks (`entity.clear-cache`). */
export interface EntityCacheClearer {
  /**
   * Applies a clear as the hub does: `isShared` for the shared cache (one pod of the service),
   * else the local caches of this pod. Only for tests.
   */
  $testApply(clear: EntityCacheClear, isShared: boolean): Promise<void>;
}

const log = logger.named('leyyo.entity.EntityCacheClearer');

class EntityCacheClearerImpl implements EntityCacheClearer {
  async apply(data: unknown, isShared: boolean): Promise<void> {
    const clear = this._clearOf(data);
    if (clear === undefined) {
      log.warn('a clear of the cache with a wrong shape is skipped');
      return;
    }
    if (clear.service !== undefined && clear.service !== systemInfo.serviceName) {
      return;
    }
    const repo = repositories.findByFqn(clear.entity);
    // The isolation of the lookup caches: the values in the order of the entity's names. The names
    // of an entity of another service are not known here: its lookups go for every isolation.
    const names = repo?.definition.isolation;
    const iso =
      clear.isolation === undefined || names === undefined
        ? undefined
        : entityNames.isolationKey(names.map((n) => clear.isolation?.[n] ?? ''));
    if (!isShared) {
      if (clear.ids === undefined || iso === undefined) {
        lookupCache.clearEntity(clear.entity, iso);
      } else {
        for (const id of clear.ids) {
          lookupCache.clear(clear.entity, iso, id);
        }
      }
      return;
    }
    log.info('the cache of records is cleared', {
      entity: clear.entity,
      ...(clear.ids === undefined ? {} : { count: clear.ids.length }),
      ...(clear.reason === undefined ? {} : { reason: clear.reason }),
      ...(clear.by === undefined ? {} : { by: clear.by }),
    });
    await repo?.clearCache({
      ...(clear.isolation === undefined ? {} : { isolation: clear.isolation }),
      ...(clear.ids === undefined ? {} : { ids: clear.ids }),
    });
    await sharedLookupCache.clear(clear.entity, iso, clear.ids);
  }

  $testApply(clear: EntityCacheClear, isShared: boolean): Promise<void> {
    return this.apply(clear, isShared);
  }

  /** The clear, when it has the shape of one; `undefined` otherwise (it comes from outside). */
  private _clearOf(data: unknown): EntityCacheClear | undefined {
    if (typeof data !== 'object' || data === null) {
      return undefined;
    }
    const value = data as Readonly<Record<string, unknown>>;
    const isText = (v: unknown): boolean => v === undefined || typeof v === 'string';
    const isolation = value['isolation'];
    const ids = value['ids'];
    return typeof value['entity'] === 'string' &&
      value['entity'] !== '' &&
      isText(value['service']) &&
      isText(value['reason']) &&
      isText(value['by']) &&
      (isolation === undefined ||
        (typeof isolation === 'object' &&
          isolation !== null &&
          Object.values(isolation).every((v) => typeof v === 'string'))) &&
      (ids === undefined || (Array.isArray(ids) && ids.every((i) => typeof i === 'string')))
      ? (value as unknown as EntityCacheClear)
      : undefined;
  }
}

const entityCacheClearerImpl = new EntityCacheClearerImpl();

/** Clears the cache of records when the hub asks (`entity.clear-cache`). */
export const entityCacheClearer: EntityCacheClearer = entityCacheClearerImpl;

// One topic, heard twice: by one pod of the service for the shared cache, and by every pod for
// its local caches. Off unless the settings turn it on.
const isOn = (): boolean => settings.get(EntityCacheSettings).canClearFromHub;
const canChangeViews = (): boolean => settings.get(EntityViewSettings).canChangeFromHub;
hub.area({
  name: 'entity',
  // What goes up: the entities of the service, so a central application knows which entity lives
  // where (the list `history.entities` of leyyo/history-mono is made of them, entity-962), and the
  // views of `@EntityView`, so a central product shows and overrides them (entity-765).
  declare: () => {
    // A lazy repository is made first, so its entity is in the list too.
    repositories.makeDeclared();
    const entities = repositories
      .list()
      .map((r) => r.definition.fqn)
      .sort();
    const views = entityViews.declared();
    return entities.length === 0 && Object.keys(views).length === 0
      ? undefined
      : { entities, ...(Object.keys(views).length === 0 ? {} : { views }) };
  },
  resync: {
    channel: 'entity.views',
    isOn: canChangeViews,
    request: () => ({ service: systemInfo.serviceName }),
    apply: (answer) => {
      entityViews.applyAll(answer);
    },
  },
  channels: [
    {
      channel: 'entity.views-changed',
      mode: 'broadcast',
      isOn: canChangeViews,
      apply: (data) => {
        entityViews.applyChange(data);
      },
    },
    {
      channel: 'entity.clear-cache',
      mode: 'shared',
      isOn,
      apply: (data) => entityCacheClearerImpl.apply(data, true),
    },
    {
      channel: 'entity.clear-cache',
      mode: 'broadcast',
      isOn,
      apply: (data) => entityCacheClearerImpl.apply(data, false),
    },
  ],
});
