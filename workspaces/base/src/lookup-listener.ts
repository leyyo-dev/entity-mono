import { hub, settings } from '@leyyo/core';
import { entityEventCheck } from './entity-event-check.ts';
import { entityNames } from './entity-names.ts';
import type { EntityLoop } from './loop-host.ts';
import type { OutboxEvent, OutboxHandler } from './outbox.ts';
import { RelationSettings } from './relation.settings.ts';
import { lookupCache, lookupSources, sharedLookupCache } from './relations.ts';

/**
 * Keeps the lookup caches of every pod current. It needs the `{entity}.lookup-changed` topic (the
 * leyyo rule `nam.3`) of every entity this service holds lookups of from the hub of `@leyyo/core`
 * (`hub.need('entity', ...)`, every pod): every lookup source of `lookupSources`, the local
 * repositories (so the pods of the service hear each other) and the remotes. The application
 * gives the hub where topics are heard (`hub.useTopics(brokerHubTopics(broker))`); a topic also
 * needed by another part of the service is still one subscription. Such an event is written by the
 * entity's owner when a record's lookup changes (an update of a lookup field, a trash, a remove;
 * `RelationSettings.lookupEvents`). For each one it clears the record from the local lookup cache of
 * the process and retires its key in this service's own shared lookup cache (its `@leyyo/cache`
 * connection, with its own prefix).
 *
 * ```ts
 * const listener = new EntityLookupListener();
 * await listener.start(); // e.g. in @OnReady
 * await listener.stop(); // e.g. in @OnDrain
 * ```
 *
 * It needs topics only with `RelationSettings.lookupEvents` on (off by default), read at `start`.
 * A lookup source added after `start` (a repository made, a remote registered) is needed too. Without
 * a broker it is a handler of the outbox relay (`EntityOutbox.create().configure({ handlers: [listener] })`). A
 * record whose isolation is unknown here (a remote given by its FQN only) is in neither lookup cache,
 * so its events are skipped.
 */
export class EntityLookupListener implements OutboxHandler, EntityLoop {
  /** The needs of the hub, by topic. */
  private readonly _needs = new Map<string, () => void>();
  private _isStarted = false;
  private _stopAdded: (() => void) | undefined;

  /** The topics needed now; empty before `start` and with `RelationSettings.lookupEvents` off. */
  get topics(): readonly string[] {
    return [...this._needs.keys()].sort();
  }

  /**
   * Needs the lookup topics of every lookup source from the hub, and of those added later; with
   * `RelationSettings.lookupEvents` off, nothing.
   */
  async start(): Promise<void> {
    if (this._isStarted) {
      return;
    }
    this._isStarted = true;
    if (!settings.get(RelationSettings).lookupEvents) {
      return;
    }
    this._stopAdded = lookupSources.onAdded(() => {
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
   * Nothing to do at a tick of a platform cron: it has no round of its own, only the events the
   * hub (or the outbox relay) hands it, so it runs no timer on any host.
   */
  tick(): Promise<void> {
    return Promise.resolve();
  }

  /**
   * Handles one event; the hub calls it, the outbox relay (without a broker) and tests may too.
   * Every topic but the lookup topic of the event's entity is skipped.
   */
  async handle(topic: string, data: OutboxEvent['data']): Promise<void> {
    if (!entityEventCheck.isRecord(topic, data)) {
      return;
    }
    const { entity, id, isolation } = data;
    if (topic !== entityNames.lookupTopic(entity)) {
      return;
    }
    const names = lookupSources.find(entity)?.isolation;
    if (names === undefined) {
      return;
    }
    const iso = entityNames.isolationKey(names.map((n) => isolation?.[n] ?? ''));
    // The shared key first: a read of this pod between the two would otherwise put the old lookup
    // of the shared cache back into the local one.
    await sharedLookupCache.retire(entity, iso, id);
    lookupCache.clear(entity, iso, id);
  }

  /** Whether it acts on a topic: the lookup topics of the lookup sources. */
  handles(topic: string): boolean {
    return this._followed().has(topic);
  }

  /** The topic of every lookup source. */
  private _followed(): ReadonlySet<string> {
    return new Set(lookupSources.entities().map((e) => entityNames.lookupTopic(e)));
  }

  /** Needs the topic of every lookup source not needed yet. */
  private _follow(): void {
    for (const topic of this._followed()) {
      if (!this._needs.has(topic)) {
        this._needs.set(
          topic,
          hub.need('entity', topic, (data) => this.handle(topic, data as OutboxEvent['data'])),
        );
      }
    }
  }
}
