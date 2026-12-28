import { hub, logger } from '@leyyo/core';
import type { EntityEvent } from './entity-event.ts';
import type { EntityLoop } from './loop-host.ts';
import { entityEventCheck } from './entity-event-check.ts';
import { entityNames } from './entity-names.ts';
import {
  ENTITY_TOPICS,
  type EntityEventData,
  type OutboxEvent,
  type OutboxHandler,
} from './outbox.ts';
import type { Repo } from './repo.ts';
import { repositories } from './repositories.ts';
import { entities } from './search.ts';
import { FQN } from './leyyo/namespace.ts';

/** The events of an entity whose records change in search, besides `entity.record-written`. */
const EVENTS: readonly EntityEvent[] = ['record-trashed', 'record-removed'];

const log = logger.named(FQN.of('EntitySearchFeeder'));

/**
 * Keeps the search documents of the records current (`docs/search.md`, section 4): for every
 * write it reads the current record, builds its document and hands it to the hooks that take
 * documents (`entities.hook(...)`), awaited; trashed and removed records leave search, unless the
 * store holds them live again (a late event after an insert of the same id). A failure
 * rejects, so the broker retries the event and sends it to its dead letter topic at last; events of
 * one record keep their order. The record is read from the store, never from the cache
 * (`Repo.readIn`). An event older than the stored record is skipped: a later one carries the
 * change; a store behind the event (`RecordBehindError`) rejects it, so it comes again.
 *
 * It needs its topics from the hub of `@leyyo/core` (`hub.need('entity', ...)`, mode `shared`: one
 * pod of the service takes each event): `entity.record-written` and the `{entity}.record-trashed`
 * and `.record-removed` of every entity of this service with search fields,
 * also of the repositories made after `start`. The application gives the hub where topics are
 * heard (`hub.useTopics(brokerHubTopics(broker))`).
 *
 * ```ts
 * const feeder = new EntitySearchFeeder();
 * await feeder.start(); // e.g. in @OnReady
 * await feeder.stop(); // e.g. in @OnDrain
 *
 * // Without a broker: the outbox relay hands the events to the feeder in the process.
 * EntityOutbox.create().configure({ handlers: [new EntitySearchFeeder()] }).attach();
 * ```
 */
export class EntitySearchFeeder implements OutboxHandler, EntityLoop {
  /** The needs of the hub, by topic. */
  private readonly _needs = new Map<string, () => void>();
  private _isStarted = false;
  private _stopAdded: (() => void) | undefined;

  /** The topics needed now; empty before `start`. */
  get topics(): readonly string[] {
    return [...this._needs.keys()].sort();
  }

  /** Needs the record topics of the searched entities from the hub, and of those added later. */
  async start(): Promise<void> {
    if (this._isStarted) {
      return;
    }
    this._isStarted = true;
    this._stopAdded = repositories.onAdded(() => {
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
   * Handles one event, routed by its topic (`entity.record-written`, or the event of an entity's
   * topic); the hub calls it, the outbox relay (without a broker) and tests may too. Rejects when a
   * hook fails.
   */
  async handle(topic: string, data: OutboxEvent['data']): Promise<void> {
    const event = topic === ENTITY_TOPICS.recordWritten ? undefined : entityNames.eventOf(topic);
    if (topic !== ENTITY_TOPICS.recordWritten && (event === undefined || !EVENTS.includes(event))) {
      return;
    }
    if (!entityEventCheck.isRecord(topic, data)) {
      return;
    }
    // The topic of an entity names it; an event with another entity in it is not this topic's.
    if (event !== undefined && topic !== entityNames.eventTopic(data.entity, event)) {
      return;
    }
    await this._record(topic, event, data);
  }

  /** Whether it acts on a topic: `entity.record-written` and the deletes of the searched entities. */
  handles(topic: string): boolean {
    return this._followed().includes(topic);
  }

  /** The topics of every searched entity. */
  private _followed(): readonly string[] {
    return [
      ENTITY_TOPICS.recordWritten,
      ...repositories
        .list()
        .filter((r) => this._isSearched(r))
        .flatMap((r) => EVENTS.map((event) => entityNames.eventTopic(r.definition.fqn, event))),
    ];
  }

  /** Needs the topics of every searched entity not needed yet. */
  private _follow(): void {
    for (const topic of this._followed()) {
      if (!this._needs.has(topic)) {
        this._needs.set(
          topic,
          hub.need('entity', topic, (data) => this.handle(topic, data as OutboxEvent['data']), {
            mode: 'shared',
          }),
        );
      }
    }
  }

  /**
   * Whether the entity has search fields; whether a hook takes its documents is asked at every
   * event, since hooks may be attached after `start`.
   */
  private _isSearched(repo: Repo): boolean {
    const { high, middle } = repo.definition.search;
    return high.length > 0 || middle.length > 0;
  }

  private async _record(
    topic: string,
    event: EntityEvent | undefined,
    data: EntityEventData,
  ): Promise<void> {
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
    if (event === 'record-trashed' || event === 'record-removed') {
      // A record live again (inserted again with its id) stays in search: its
      // later event put it back, and a late delete must not take it out.
      const state = await repo.stateIn(isolation, data.id);
      if (state !== undefined && state.trashId === undefined) {
        return;
      }
      await entities.$leyyo.deleted({ ...key, revision: data.revision });
      return;
    }
    // From the store, never the cache: a copy the cache kept after a lost retire would be fed for
    // good. A store behind the event rejects it, so it comes again.
    const current = await repo.readIn(isolation, data.id, { revision: data.revision });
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
