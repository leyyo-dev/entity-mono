import { DeveloperError, logger, settings } from '@leyyo/core';
import type { BrokerBase } from '@leyyo/broker';
import {
  ENTITY_DEFAULT_NAME,
  entityStores,
  StoreMissingError,
  type StoreCollection,
} from './store/index.ts';
import { OutboxSettings } from './outbox.settings.ts';

/**
 * The shared topics of entity events, by what happened. A record's pair change has a topic per
 * entity instead, `{entity}.pair-changed` (`entityNames.pairTopic(fqn)`).
 */
export const ENTITY_TOPICS = Object.freeze({
  /** A field of a record's portion changed; owners that follow it must be updated. */
  portionChanged: 'entity.portion-changed',
  /** A record of a searched entity was written; its search document is sent again. */
  recordWritten: 'entity.record-written',
  /** A record went to the trash; owners that mark or cascade must act. */
  recordTrashed: 'entity.record-trashed',
  /** A record came back from the trash. */
  recordRecovered: 'entity.record-recovered',
  /** A record was deleted for good. */
  recordRemoved: 'entity.record-removed',
  /** Stored records of an entity are older than its schema; a worker upgrades them. */
  schemaOutdated: 'entity.schema-outdated',
  /** Stored exchange amounts of an entity lack a currency; a worker fills it. */
  exchangeOutdated: 'entity.exchange-outdated',
});

/**
 * What an entity event says: which record (its identity, `{ entity, id }` plus `isolation` for an
 * isolated entity) at which revision. The event's key is the record's URN, a derived key.
 */
export interface EntityEventData {
  readonly entity: string;
  readonly id: string;
  readonly revision: number;
  /** The isolation values of the record, by name; missing for a global entity. */
  readonly isolation?: Readonly<Record<string, string>>;
  /** The trash id, for trash and recover events. */
  readonly trashId?: string;
  /** The portion fields that changed, for portion events. */
  readonly fields?: readonly string[];
}

/** What `entity.schema-outdated` says: the entity and the schema its records are brought to. */
export interface SchemaEventData {
  readonly entity: string;
  readonly schema: number;
}

/** What `entity.exchange-outdated` says: the entity whose amounts lack a currency. */
export interface ExchangeEventData {
  readonly entity: string;
}

/** An event waiting in the outbox; written in the same transaction as its record. */
export interface OutboxEvent {
  readonly id: string;
  /** One of `ENTITY_TOPICS`, or the entity's `{entity}.pair-changed`. */
  readonly topic: string;
  /** The record's URN, so events of one record keep their order. */
  readonly key: string;
  readonly data: EntityEventData | SchemaEventData | ExchangeEventData;
  readonly dataVersion: number;
  readonly createdAt: string;
}

/** What takes the events of the outbox in the process, instead of a broker. */
export interface OutboxHandler {
  /** Handles one event; a rejection keeps the event in the outbox for the next round. */
  handle(topic: string, data: OutboxEvent['data']): Promise<void>;
}

/** Where the relay reads the outbox and where it sends the events. */
export interface OutboxRelayOptions {
  /** The broker to publish to. */
  readonly broker?: BrokerBase;
  /**
   * Without a broker: what handles the events in the process, one after the other in this order
   * (`EntitySearchFeeder`, `EntityWorker`). An event a handler rejects stays in the outbox and the
   * round stops there, so it is tried again, in order, in the next round.
   */
  readonly handlers?: readonly OutboxHandler[];
  /** The entity store of the outbox; `main` when missing. */
  readonly store?: string;
  /** The outbox collection; `outbox` when missing. */
  readonly collection?: string;
  /** Events per round; `OutboxSettings.batchSize` (100) when missing. */
  readonly batchSize?: number;
  /**
   * The wait after a round that found less than a batch, in milliseconds;
   * `OutboxSettings.intervalMs` (1000) when missing.
   */
  readonly intervalMs?: number;
}

const log = logger.named('leyyo.entity.outbox');

/**
 * Moves outbox events to the broker, or to handlers in the process when there is no broker:
 * sends them oldest first, then deletes them. Delivery is at least once (a crash between sending
 * and deleting, or two relays, can send an event twice), so consumers are idempotent; the bulk jobs
 * of entities and the search feeder are by design.
 *
 * ```ts
 * const relay = new OutboxRelay({ broker: brokers.get('main') });
 * relay.start();      // e.g. in @OnReady
 * await relay.stop(); // e.g. in @OnDrain
 *
 * // Without a broker: the events go straight to the feeder and the worker of this process.
 * new OutboxRelay({ handlers: [feeder, worker] });
 * ```
 */
export class OutboxRelay {
  private readonly _options: OutboxRelayOptions;
  private _running: Promise<void> | undefined;
  private _isStopping = false;
  /** The topics created already. */
  private readonly _topics = new Set<string>();

  /**
   * Takes the broker, or the handlers in the process, and where the outbox is.
   * @throws {DeveloperError} `leyyo.entity.outbox.invalid-target` without either, or with both.
   */
  constructor(options: OutboxRelayOptions) {
    if ((options.broker === undefined) === (options.handlers === undefined)) {
      throw new DeveloperError(
        'leyyo.entity.outbox.invalid-target',
        'An outbox relay sends to a broker or to handlers in the process, one of them',
        {
          hasBroker: options.broker !== undefined,
          hasHandlers: options.handlers !== undefined,
          hint: 'A relay publishes the outbox to a broker, or (without one) hands it to handlers in the process; never both, never none.',
          fix: 'Pass one of them: new OutboxRelay({ broker }) or new OutboxRelay({ handlers: [feeder, worker] }).',
        },
      );
    }
    this._options = options;
  }

  /**
   * Sends one batch of the oldest events and deletes them; returns how many it sent. A failure
   * stops the batch, and the event that failed stays in the outbox.
   */
  async runOnce(): Promise<number> {
    const col = this._collection();
    const records = await col.find({
      // Events of one record written in the same millisecond keep their order by revision.
      orderBy: [
        { path: 'createdAt', direction: 'asc' },
        { path: 'data.revision', direction: 'asc' },
      ],
      limit: this._batchSize(),
      isConsistent: true,
    });
    const { broker, handlers = [] } = this._options;
    let count = 0;
    for (const record of records) {
      const event = record.value as unknown as OutboxEvent;
      if (broker === undefined) {
        for (const handler of handlers) {
          await handler.handle(event.topic, event.data);
        }
      } else {
        await this._ensure(broker, event.topic);
        await broker.publish(event.topic, {
          key: event.key,
          data: event.data,
          dataVersion: event.dataVersion,
        });
      }
      await col.remove(record.key).catch((e: unknown) => {
        // Another relay deleted it after publishing it too.
        if (!(e instanceof StoreMissingError)) {
          throw e;
        }
      });
      count++;
    }
    return count;
  }

  /** Runs rounds until `stop`; a failed round is logged and tried again after the interval. */
  start(): void {
    if (this._running !== undefined) {
      return;
    }
    this._isStopping = false;
    this._running = this._loop();
  }

  /** Stops after the running round. */
  async stop(): Promise<void> {
    this._isStopping = true;
    await this._running;
    this._running = undefined;
  }

  private async _loop(): Promise<void> {
    while (!this._hasStopped()) {
      let published = 0;
      try {
        published = await this.runOnce();
      } catch (e) {
        log.warn('outbox round failed', e instanceof Error ? e : undefined);
      }
      if (published < this._batchSize() && !this._hasStopped()) {
        const wait = this._options.intervalMs ?? settings.get(OutboxSettings).intervalMs;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  }

  /** The options' size, else the current settings, read every round so changes are seen. */
  private _batchSize(): number {
    return Math.max(1, this._options.batchSize ?? settings.get(OutboxSettings).batchSize);
  }

  /**
   * Creates the topic before its first event, since events may go out before any consumer created
   * it: the shared topics at once, a pair topic of an entity (`{entity}.pair-changed`) when its
   * first event goes.
   */
  private async _ensure(broker: BrokerBase, topic: string): Promise<void> {
    if (this._topics.has(topic)) {
      return;
    }
    const topics = [
      ...new Set([...(this._topics.size === 0 ? Object.values(ENTITY_TOPICS) : []), topic]),
    ];
    await broker.ensureTopics(topics);
    topics.forEach((t) => this._topics.add(t));
  }

  /** Read through a method, so a `stop` during a round is seen after it. */
  private _hasStopped(): boolean {
    return this._isStopping;
  }

  private _collection(): StoreCollection {
    return entityStores
      .get(this._options.store ?? ENTITY_DEFAULT_NAME)
      .collection(this._options.collection ?? 'outbox');
  }
}
