import type { BrokerBase, BrokerMessage, Subscription } from '@leyyo/broker';
import { ENTITY_TOPICS, type EntityEventData, type OutboxEvent } from './outbox.ts';
import { pairCache, pairSources } from './relations.ts';

/** What the pair listener consumes. */
export interface EntityPairListenerOptions {
  /**
   * The broker the outbox relays publish to; without it the listener is a handler of the relay
   * (`new OutboxRelay({ handlers: [listener] })`) and `start` subscribes to nothing.
   */
  readonly broker?: BrokerBase;
  /**
   * The purpose of the consumer group; `entity-pairs` by default. The listener is a broadcast
   * consumer (`nam.9.7`): every pod has a group of its own, `<service>.<purpose>.<instance>`.
   */
  readonly purpose?: string;
}

/**
 * Keeps the local pair cache of every pod current: for every `entity.pair-changed` (written by a
 * repository when `RelationSettings.pairEvents` is on: a pair field changed, a record was trashed
 * or removed), of this service or another, it clears the record from the local pair cache of the
 * process. A broadcast consumer, so every pod hears every event. The shared pair cache is not its
 * business: the writer retires the key itself.
 *
 * ```ts
 * const listener = new EntityPairListener({ broker: brokers.get('main') });
 * await listener.start(); // e.g. in @OnReady
 * await listener.stop();  // e.g. in @OnDrain
 * ```
 *
 * A record whose isolation is unknown here (a remote given by its FQN only) is never in the local
 * pair cache, so its events are skipped.
 */
export class EntityPairListener {
  private readonly _options: EntityPairListenerOptions;
  private _subscription: Subscription | undefined;

  /** Takes the broker, if there is one. */
  constructor(options: EntityPairListenerOptions = {}) {
    this._options = options;
  }

  /** Starts consuming `entity.pair-changed` in a group of this pod; without a broker, nothing. */
  async start(): Promise<void> {
    const broker = this._options.broker;
    if (this._subscription !== undefined || broker === undefined) {
      return;
    }
    this._subscription = await broker.subscribe<EntityEventData>({
      topics: [ENTITY_TOPICS.pairChanged],
      purpose: this._options.purpose ?? 'entity-pairs',
      isBroadcast: true,
      handler: (m: BrokerMessage<EntityEventData>) => this.handle(m.topic, m.data),
    });
  }

  /** Stops consuming after the running message. */
  async stop(): Promise<void> {
    const subscription = this._subscription;
    this._subscription = undefined;
    await subscription?.stop();
  }

  /** Handles one event; the consumer calls it, the outbox relay and tests may too. */
  handle(topic: string, data: OutboxEvent['data']): Promise<void> {
    if (topic !== ENTITY_TOPICS.pairChanged) {
      return Promise.resolve();
    }
    const { entity, id, isolation } = data as EntityEventData;
    const names = pairSources.find(entity)?.isolation;
    if (names !== undefined) {
      pairCache.clear(entity, names.map((n) => isolation?.[n] ?? '').join('::'), id);
    }
    return Promise.resolve();
  }
}
