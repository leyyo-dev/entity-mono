import { logger, settings, type AnyClass } from '@leyyo/core';
import type { Broker, BrokerMessage, Subscription } from '@leyyo/broker';
import type { CascadeAction } from './cascade-action.ts';
import type { EntityGraph } from './graph.ts';
import { entityMeta } from './meta.ts';
import { ENTITY_TOPICS, type EntityEventData, type SchemaEventData } from './outbox.ts';
import type { BulkOptions } from './repo.ts';
import { repositories } from './repositories.ts';
import { WorkerSettings } from './worker.settings.ts';

/**
 * What the entity workers consume and how hard they work; a batch setting left out is read from
 * `WorkerSettings` at every event, so a change of the settings is seen while running.
 */
export interface EntityWorkerOptions extends BulkOptions {
  /** The broker the outbox relay publishes to. */
  readonly broker: Broker;
  /** The purpose of the consumer group (`<service>.<purpose>`); `entity-worker` by default. */
  readonly purpose?: string;
}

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

  /** Takes the broker and the batch settings. */
  constructor(options: EntityWorkerOptions) {
    this._options = options;
  }

  /**
   * Starts consuming the entity topics, then asks every repository whether its stored records are
   * older than its schema (`requestUpgrade`): after a deploy that raised a schema, one worker of
   * the group upgrades them.
   */
  async start(): Promise<void> {
    if (this._subscription !== undefined) {
      return;
    }
    this._subscription = await this._options.broker.subscribe<EntityEventData | SchemaEventData>({
      topics: Object.values(ENTITY_TOPICS),
      purpose: this._options.purpose ?? 'entity-worker',
      handler: (m: BrokerMessage<EntityEventData | SchemaEventData>) =>
        this.handle(m.topic, m.data),
    });
    for (const repo of repositories.list()) {
      if (await repo.requestUpgrade()) {
        log.info('stored records are older than the schema', { entity: repo.definition.fqn });
      }
    }
  }

  /** Stops consuming after the running message. */
  async stop(): Promise<void> {
    const subscription = this._subscription;
    this._subscription = undefined;
    await subscription?.stop();
  }

  /** Runs the jobs of one event; the consumer calls it, tests and other transports may too. */
  async handle(topic: string, data: EntityEventData | SchemaEventData): Promise<void> {
    if (topic === ENTITY_TOPICS.schemaOutdated) {
      await this._upgrade(data as SchemaEventData);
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
    const current = await sourceRepo.readIn(data.isolation, data.id);
    if (current === undefined) {
      // Deleted meanwhile; its delete event does what is left.
      return;
    }
    for (const path of this._graph().currentPathsTo(source)) {
      const owner = repositories.find(path.owner);
      for (const field of data.fields ?? []) {
        const count =
          (await owner?.refreshPortions(path, field, current, data.isolation, this._bulk())) ?? 0;
        if (count > 0) {
          log.info('portions refreshed', { urn: data.urn, path: path.path, field, count });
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
          data.isolation,
          action,
          data.trashId,
          this._bulk(),
        );
      } else if (action !== 'remove' && data.trashId !== undefined) {
        // A remove keeps the marks its trash wrote.
        count = await owner.markOwners(
          edge.field,
          data.id,
          data.isolation,
          data.trashId,
          action === 'trash',
          this._bulk(),
        );
      }
      if (count > 0) {
        log.info('owners changed', {
          urn: data.urn,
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
