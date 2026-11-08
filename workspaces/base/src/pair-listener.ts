import { logger, settings } from '@leyyo/core';
import type { BrokerBase, BrokerMessage, Subscription } from '@leyyo/broker';
import { entityNames } from './entity-names.ts';
import type { EntityEventData, OutboxEvent, OutboxHandler } from './outbox.ts';
import { RelationSettings } from './relation.settings.ts';
import { pairCache, pairSources, sharedPairCache } from './relations.ts';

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

const log = logger.named('leyyo.entity.pair-listener');

/**
 * Keeps the pair caches of every pod current. It consumes the `{entity}.pair-changed` topic (the
 * leyyo rule `nam.3`) of every entity this service holds pairs of: every pair source of
 * `pairSources`, the local repositories (so the pods of the service hear each other) and the
 * remotes. Such an event is written by the entity's owner when a record's pair changes (an update
 * of a pair field, a trash, a remove; `RelationSettings.pairEvents`). For each one it clears the
 * record from the local pair cache of the process and retires its key in this service's own shared
 * pair cache (its `@leyyo/cache` connection, with its own prefix). A broadcast consumer, so every
 * pod hears every event; every pod retiring the same key is fine.
 *
 * ```ts
 * const listener = new EntityPairListener({ broker: brokers.get('main') });
 * await listener.start(); // e.g. in @OnReady
 * await listener.stop();  // e.g. in @OnDrain
 * ```
 *
 * It consumes only with `RelationSettings.pairEvents` on (off by default); the setting is read at
 * `start` and whenever a pair source is added, so with it off the listener subscribes to nothing,
 * and a change of the setting is seen at the next `start` (or the next pair source). A pair source
 * added after `start` (a repository made, a remote registered) is subscribed too: the consumer is
 * started again with every topic, in the same group. A record whose isolation is
 * unknown here (a remote given by its FQN only) is in neither pair cache, so its events are
 * skipped.
 */
export class EntityPairListener implements OutboxHandler {
  private readonly _options: EntityPairListenerOptions;
  private _subscription: Subscription | undefined;
  private _topics: readonly string[] = [];
  private _isStarted = false;
  private _stopAdded: (() => void) | undefined;
  /** The (re)subscriptions, one after the other. */
  private _queue: Promise<void> = Promise.resolve();

  /** Takes the broker, if there is one. */
  constructor(options: EntityPairListenerOptions = {}) {
    this._options = options;
  }

  /**
   * The topics consumed now; empty before `start`, without a broker and with
   * `RelationSettings.pairEvents` off.
   */
  get topics(): readonly string[] {
    return this._topics;
  }

  /**
   * Starts consuming the pair topics of every pair source, in a group of this pod, and follows the
   * pair sources added later; without a broker, or with `RelationSettings.pairEvents` off, nothing.
   */
  async start(): Promise<void> {
    const broker = this._options.broker;
    if (this._isStarted || broker === undefined) {
      return;
    }
    this._isStarted = true;
    this._stopAdded = pairSources.onAdded(() => {
      this._queue = this._queue
        .then(() => this._subscribe(broker))
        .catch((e: unknown) => {
          log.warn(
            'the pair listener could not subscribe a new pair source',
            e instanceof Error ? e : undefined,
          );
        });
    });
    const first = this._queue.then(() => this._subscribe(broker));
    this._queue = first.catch(() => undefined);
    await first;
  }

  /** Stops consuming after the running message. */
  async stop(): Promise<void> {
    this._isStarted = false;
    this._stopAdded?.();
    this._stopAdded = undefined;
    await this._queue;
    const subscription = this._subscription;
    this._subscription = undefined;
    this._topics = [];
    await subscription?.stop();
  }

  /**
   * Handles one event; the consumer calls it, the outbox relay (without a broker) and tests may
   * too. Every topic but the pair topic of the event's entity is skipped.
   */
  async handle(topic: string, data: OutboxEvent['data']): Promise<void> {
    const { entity, id, isolation } = data as EntityEventData;
    if (typeof entity !== 'string' || topic !== entityNames.pairTopic(entity)) {
      return;
    }
    const names = pairSources.find(entity)?.isolation;
    if (names === undefined) {
      return;
    }
    const iso = names.map((n) => isolation?.[n] ?? '').join('::');
    pairCache.clear(entity, iso, id);
    await sharedPairCache.retire(entity, iso, id);
  }

  /** (Re)starts the consumer with the topics of every pair source, when they changed. */
  private async _subscribe(broker: BrokerBase): Promise<void> {
    if (!this._isStarted) {
      return;
    }
    const topics = settings.get(RelationSettings).pairEvents
      ? [...new Set(pairSources.entities().map((e) => entityNames.pairTopic(e)))].sort()
      : [];
    if (topics.join() === this._topics.join()) {
      return;
    }
    const previous = this._subscription;
    this._subscription = undefined;
    this._topics = [];
    await previous?.stop();
    if (topics.length === 0) {
      return;
    }
    this._subscription = await broker.subscribe<EntityEventData>({
      topics,
      purpose: this._options.purpose ?? 'entity-pairs',
      isBroadcast: true,
      handler: (m: BrokerMessage<EntityEventData>) => this.handle(m.topic, m.data),
    });
    this._topics = topics;
  }
}
