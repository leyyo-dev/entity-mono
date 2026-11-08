import { logger } from '@leyyo/core';
import type { BrokerBase, BrokerMessage, Subscription } from '@leyyo/broker';
import { ENTITY_TOPICS, type EntityEventData, type OutboxEvent } from './outbox.ts';
import { repositories } from './repositories.ts';
import { entities } from './search.ts';

/** What the search feeder consumes. */
export interface EntitySearchFeederOptions {
  /**
   * The broker the outbox relay publishes to; without it the feeder is a handler of the relay
   * (`new OutboxRelay({ handlers: [feeder] })`) and `start` subscribes to nothing.
   */
  readonly broker?: BrokerBase;
  /** The purpose of the consumer group (`<service>.<purpose>`); `entity-search` by default. */
  readonly purpose?: string;
}

/** The topics whose records change in search. */
const TOPICS = [
  ENTITY_TOPICS.recordWritten,
  ENTITY_TOPICS.recordRecovered,
  ENTITY_TOPICS.recordTrashed,
  ENTITY_TOPICS.recordRemoved,
];

const log = logger.named('leyyo.entity.search');

/**
 * Keeps the search documents of the records current (`docs/search.md`, section 4): for every
 * write it reads the current record, builds its document and hands it to the hooks that take
 * documents (`entities.hook(...)`), awaited; trashed and removed records leave search. A failure
 * rejects, so the broker retries the event and sends it to its dead letter topic at last; events of
 * one record keep their order. An event older than the stored record is skipped: a later one
 * carries the change.
 *
 * ```ts
 * const feeder = new EntitySearchFeeder({ broker: brokers.get('main') });
 * await feeder.start(); // e.g. in @OnReady
 * await feeder.stop();  // e.g. in @OnDrain
 *
 * // Without a broker: the outbox relay hands the events to the feeder in the process.
 * const relay = new OutboxRelay({ handlers: [new EntitySearchFeeder()] });
 * ```
 */
export class EntitySearchFeeder {
  private readonly _options: EntitySearchFeederOptions;
  private _subscription: Subscription | undefined;

  /** Takes the broker, if there is one. */
  constructor(options: EntitySearchFeederOptions = {}) {
    this._options = options;
  }

  /** Starts consuming the record events of the broker; without a broker it does nothing. */
  async start(): Promise<void> {
    const broker = this._options.broker;
    if (this._subscription !== undefined || broker === undefined) {
      return;
    }
    this._subscription = await broker.subscribe<EntityEventData>({
      topics: TOPICS,
      purpose: this._options.purpose ?? 'entity-search',
      handler: (m: BrokerMessage<EntityEventData>) => this.handle(m.topic, m.data),
    });
  }

  /** Stops consuming after the running message. */
  async stop(): Promise<void> {
    const subscription = this._subscription;
    this._subscription = undefined;
    await subscription?.stop();
  }

  /**
   * Handles one event; the consumer calls it, tests and other transports may too. Rejects when a
   * hook fails.
   */
  async handle(topic: string, data: OutboxEvent['data']): Promise<void> {
    if (!(TOPICS as readonly string[]).includes(topic)) {
      return;
    }
    await this._record(topic, data as EntityEventData);
  }

  private async _record(topic: string, data: EntityEventData): Promise<void> {
    if (!entities.$leyyo.hasDocuments(data.entity)) {
      return;
    }
    const repo = repositories.list().find((r) => r.definition.fqn === data.entity);
    if (repo === undefined) {
      log.debug('event of an entity without a repository', { entity: data.entity, topic });
      return;
    }
    const isolation = data.isolation ?? {};
    const key = {
      entity: data.entity,
      id: data.id,
      ...(data.isolation === undefined ? {} : { isolation }),
    };
    if (topic === ENTITY_TOPICS.recordTrashed || topic === ENTITY_TOPICS.recordRemoved) {
      await entities.$leyyo.deleted(key);
      return;
    }
    const current = await repo.readIn(isolation, data.id);
    if (current === undefined) {
      // Trashed or removed meanwhile; that event takes it out of search.
      return;
    }
    const revision = (current as Record<string, unknown>)['_revision'];
    if (typeof revision === 'number' && revision > data.revision) {
      return;
    }
    await entities.$leyyo.upserted(await repo.searchDocument(current));
  }
}
