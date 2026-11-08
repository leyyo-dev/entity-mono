import { logger, settings, type AnyClass } from '@leyyo/core';
import type { BrokerBase, BrokerMessage, Subscription } from '@leyyo/broker';
import type { CascadeAction } from './cascade-action.ts';
import type { EntityGraph } from './graph.ts';
import { entityMeta } from './meta.ts';
import {
  ENTITY_TOPICS,
  type EntityEventData,
  type ExchangeEventData,
  type SchemaEventData,
} from './outbox.ts';
import type { BulkOptions } from './repo.ts';
import { repositories } from './repositories.ts';
import { TrashSettings } from './trash.settings.ts';
import { WorkerSettings } from './worker.settings.ts';

/**
 * What the entity workers consume and how hard they work; a batch setting left out is read from
 * `WorkerSettings` at every event, so a change of the settings is seen while running.
 */
export interface EntityWorkerOptions extends BulkOptions {
  /** The broker the outbox relay publishes to. */
  readonly broker: BrokerBase;
  /** The purpose of the consumer group (`<service>.<purpose>`); `entity-worker` by default. */
  readonly purpose?: string;
  /** Whether it removes expired trash at the intervals of `TrashSettings`; `true` by default. */
  readonly purgesTrash?: boolean;
}

type WorkerEventData = EntityEventData | SchemaEventData | ExchangeEventData;

const log = logger.named('leyyo.entity.worker');

/**
 * Runs the bulk jobs that entity events start: propagation of changed portions to the owners that
 * follow them, and the `mark` and `cascade` of deleted sources. Every job reads the current state of
 * the source, never the event's copy, and works in batches that a crash or a second delivery
 * continues safely.
 *
 * ```ts
 * const worker = new EntityWorker({ broker: brokers.get('main') });
 * await worker.start(); // e.g. in @OnReady
 * await worker.stop();  // e.g. in @OnDrain
 * ```
 *
 * Owners are updated only through repositories of this service; an owner entity without one is
 * left to the service that has it.
 */
export class EntityWorker {
  private readonly _options: EntityWorkerOptions;
  private _subscription: Subscription | undefined;
  private _graphCache: EntityGraph | undefined;
  private _purging: Promise<void> | undefined;
  private _wake: (() => void) | undefined;

  /** Takes the broker and the batch settings. */
  constructor(options: EntityWorkerOptions) {
    this._options = options;
  }

  /**
   * Starts consuming the entity topics, then asks every repository whether its stored records are
   * older than its schema (`requestUpgrade`) or lack an exchange currency (`requestExchange`):
   * after a deploy that raised a schema or added a currency, one worker of the group brings them
   * up to date. Then it removes expired trash (`purgeTrash`) at intervals, in every pod; a second
   * pod finds nothing to do.
   */
  async start(): Promise<void> {
    if (this._subscription !== undefined) {
      return;
    }
    this._subscription = await this._options.broker.subscribe<WorkerEventData>({
      // Pair events are for the broadcast consumers (EntityPairListener), not for a worker group.
      topics: Object.values(ENTITY_TOPICS).filter((t) => t !== ENTITY_TOPICS.pairChanged),
      purpose: this._options.purpose ?? 'entity-worker',
      handler: (m: BrokerMessage<WorkerEventData>) => this.handle(m.topic, m.data),
    });
    for (const repo of repositories.list()) {
      if (await repo.requestUpgrade()) {
        log.info('stored records are older than the schema', { entity: repo.definition.fqn });
      }
      if (await repo.requestExchange()) {
        log.info('stored exchange amounts lack a currency', { entity: repo.definition.fqn });
      }
    }
    if (this._options.purgesTrash ?? true) {
      this._purging = this._purgeLoop();
    }
  }

  /** Removes expired trash of every repository once; returns how many trash records went. */
  async purgeTrash(): Promise<number> {
    let count = 0;
    for (const repo of repositories.list()) {
      const purged = await repo.purgeTrash(undefined, this._bulk());
      if (purged > 0) {
        log.info('expired trash removed', { entity: repo.definition.fqn, count: purged });
      }
      count += purged;
    }
    return count;
  }

  /** Stops consuming after the running message. */
  async stop(): Promise<void> {
    const subscription = this._subscription;
    this._subscription = undefined;
    this._wake?.();
    await this._purging;
    this._purging = undefined;
    await subscription?.stop();
  }

  /** Runs the jobs of one event; the consumer calls it, tests and other transports may too. */
  async handle(topic: string, data: WorkerEventData): Promise<void> {
    if (topic === ENTITY_TOPICS.schemaOutdated) {
      await this._upgrade(data as SchemaEventData);
      return;
    }
    if (topic === ENTITY_TOPICS.exchangeOutdated) {
      await this._fillExchange(data);
      return;
    }
    await this._record(topic, data as EntityEventData);
  }

  /** Upgrades the stored records of the entity, when this service has its repository. */
  private async _upgrade(data: SchemaEventData): Promise<void> {
    const repo = repositories.list().find((r) => r.definition.fqn === data.entity);
    const count = (await repo?.upgradeStored(this._bulk())) ?? 0;
    if (count > 0) {
      log.info('stored records upgraded', { entity: data.entity, schema: data.schema, count });
    }
  }

  /** Fills the missing exchange currencies of the entity, when this service has its repository. */
  private async _fillExchange(data: ExchangeEventData): Promise<void> {
    const repo = repositories.list().find((r) => r.definition.fqn === data.entity);
    const count = (await repo?.fillExchange(this._bulk())) ?? 0;
    if (count > 0) {
      log.info('exchange currencies filled', { entity: data.entity, count });
    }
  }

  /** Purges, then waits `TrashSettings.intervalMs`, until `stop`; a failed round is logged. */
  private async _purgeLoop(): Promise<void> {
    while (this._isRunning()) {
      try {
        await this.purgeTrash();
      } catch (e) {
        log.warn('trash purge failed', e instanceof Error ? e : undefined);
      }
      if (!this._isRunning()) {
        return;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, settings.get(TrashSettings).intervalMs);
        this._wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this._wake = undefined;
    }
  }

  /** Read through a method, so a `stop` during a round is seen after it. */
  private _isRunning(): boolean {
    return this._subscription !== undefined;
  }

  private async _record(topic: string, data: EntityEventData): Promise<void> {
    const source = this._graph().nodes.find((c) => entityMeta.of(c).fqn === data.entity);
    if (source === undefined) {
      log.debug('event of an unknown entity', { entity: data.entity, topic });
      return;
    }
    switch (topic) {
      case ENTITY_TOPICS.portionChanged:
        await this._propagate(source, data);
        return;
      case ENTITY_TOPICS.recordTrashed:
        await this._deleted(source, data, 'trash');
        return;
      case ENTITY_TOPICS.recordRecovered:
        await this._deleted(source, data, 'recover');
        return;
      case ENTITY_TOPICS.recordRemoved:
        await this._deleted(source, data, 'remove');
        return;
    }
  }

  private async _propagate(source: AnyClass, data: EntityEventData): Promise<void> {
    const sourceRepo = repositories.find(source);
    if (sourceRepo === undefined) {
      return;
    }
    const isolation = data.isolation ?? {};
    const current = await sourceRepo.readIn(isolation, data.id);
    if (current === undefined) {
      // Deleted meanwhile; its delete event does what is left.
      return;
    }
    for (const path of this._graph().currentPathsTo(source)) {
      const owner = repositories.find(path.owner);
      for (const field of data.fields ?? []) {
        const count =
          (await owner?.refreshPortions(path, field, current, isolation, this._bulk())) ?? 0;
        if (count > 0) {
          log.info('portions refreshed', {
            entity: data.entity,
            id: data.id,
            path: path.path,
            field,
            count,
          });
        }
      }
    }
  }

  private async _deleted(
    source: AnyClass,
    data: EntityEventData,
    action: CascadeAction,
  ): Promise<void> {
    for (const edge of this._graph().edgesTo(source)) {
      const owner = repositories.find(edge.owner);
      if (owner === undefined || edge.onDelete === 'keep') {
        continue;
      }
      let count = 0;
      if (edge.onDelete === 'cascade') {
        count = await owner.cascadeOwners(
          edge.field,
          data.id,
          data.isolation ?? {},
          action,
          data.trashId,
          this._bulk(),
        );
      } else if (action !== 'remove' && data.trashId !== undefined) {
        // A remove keeps the marks its trash wrote.
        count = await owner.markOwners(
          edge.field,
          data.id,
          data.isolation ?? {},
          data.trashId,
          action === 'trash',
          this._bulk(),
        );
      }
      if (count > 0) {
        log.info('owners changed', {
          entity: data.entity,
          id: data.id,
          field: edge.field,
          onDelete: edge.onDelete,
          action,
          count,
        });
      }
    }
  }

  /** The batch settings of a job: the options', else the current settings. */
  private _bulk(): BulkOptions {
    const current = settings.get(WorkerSettings);
    return {
      batchSize: Math.max(1, this._options.batchSize ?? current.batchSize),
      pauseMs: this._options.pauseMs ?? current.pauseMs,
    };
  }

  private _graph(): EntityGraph {
    this._graphCache ??= entityMeta.graph();
    return this._graphCache;
  }
}
