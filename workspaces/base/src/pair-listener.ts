import { hub, settings } from '@leyyo/core';
import { entityEventCheck } from './entity-event-check.ts';
import { entityNames } from './entity-names.ts';
import type { OutboxEvent, OutboxHandler } from './outbox.ts';
import { RelationSettings } from './relation.settings.ts';
import { pairCache, pairSources, sharedPairCache } from './relations.ts';

/**
 * Keeps the pair caches of every pod current. It needs the `{entity}.pair-changed` topic (the
 * leyyo rule `nam.3`) of every entity this service holds pairs of from the hub of `@leyyo/core`
 * (`hub.need('entity', ...)`, every pod): every pair source of `pairSources`, the local
 * repositories (so the pods of the service hear each other) and the remotes. The application
 * gives the hub where topics are heard (`hub.useTopics(brokerHubTopics(broker))`); a topic also
 * needed by another part of the service is still one subscription. Such an event is written by the
 * entity's owner when a record's pair changes (an update of a pair field, a trash, a remove;
 * `RelationSettings.pairEvents`). For each one it clears the record from the local pair cache of
 * the process and retires its key in this service's own shared pair cache (its `@leyyo/cache`
 * connection, with its own prefix).
 *
 * ```ts
 * const listener = new EntityPairListener();
 * await listener.start(); // e.g. in @OnReady
 * await listener.stop(); // e.g. in @OnDrain
 * ```
 *
 * It needs topics only with `RelationSettings.pairEvents` on (off by default), read at `start`.
 * A pair source added after `start` (a repository made, a remote registered) is needed too. Without
 * a broker it is a handler of the outbox relay (`new OutboxRelay({ handlers: [listener] })`). A
 * record whose isolation is unknown here (a remote given by its FQN only) is in neither pair cache,
 * so its events are skipped.
 */
export class EntityPairListener implements OutboxHandler {
  /** The needs of the hub, by topic. */
  private readonly _needs = new Map<string, () => void>();
  private _isStarted = false;
  private _stopAdded: (() => void) | undefined;

  /** The topics needed now; empty before `start` and with `RelationSettings.pairEvents` off. */
  get topics(): readonly string[] {
    return [...this._needs.keys()].sort();
  }

  /**
   * Needs the pair topics of every pair source from the hub, and of those added later; with
   * `RelationSettings.pairEvents` off, nothing.
   */
  async start(): Promise<void> {
    if (this._isStarted) {
      return;
    }
    this._isStarted = true;
    if (!settings.get(RelationSettings).pairEvents) {
      return;
    }
    this._stopAdded = pairSources.onAdded(() => {
      this._follow();
    });
    this._follow();
    await hub.whenSynced();
  }

  /** Drops every need. */
  async stop(): Promise<void> {
    this._isStarted = false;
    this._stopAdded?.();
    this._stopAdded = undefined;
    for (const drop of this._needs.values()) {
      drop();
    }
    this._needs.clear();
    await hub.whenSynced();
  }

  /**
   * Handles one event; the hub calls it, the outbox relay (without a broker) and tests may too.
   * Every topic but the pair topic of the event's entity is skipped.
   */
  async handle(topic: string, data: OutboxEvent['data']): Promise<void> {
    if (!entityEventCheck.isRecord(topic, data)) {
      return;
    }
    const { entity, id, isolation } = data;
    if (topic !== entityNames.pairTopic(entity)) {
      return;
    }
    const names = pairSources.find(entity)?.isolation;
    if (names === undefined) {
      return;
    }
    const iso = entityNames.isolationKey(names.map((n) => isolation?.[n] ?? ''));
    // The shared key first: a read of this pod between the two would otherwise put the old pair
    // of the shared cache back into the local one.
    await sharedPairCache.retire(entity, iso, id);
    pairCache.clear(entity, iso, id);
  }

  /** Needs the topic of every pair source not needed yet. */
  private _follow(): void {
    for (const topic of new Set(pairSources.entities().map((e) => entityNames.pairTopic(e)))) {
      if (!this._needs.has(topic)) {
        this._needs.set(
          topic,
          hub.need('entity', topic, (data) => this.handle(topic, data as OutboxEvent['data'])),
        );
      }
    }
  }
}
