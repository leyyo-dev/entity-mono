import { DeveloperError, hub, logger, type AnyClass } from '@leyyo/core';
import {
  ENTITY_TOPICS,
  entityContext,
  entityEventCheck,
  entityNames,
  recordFeeds,
  repositories,
  type EntityEvent,
  type EntityEventData,
  type EntityLoop,
  type OutboxEvent,
  type OutboxHandler,
  type Repo,
} from '@leyyo/entity';
import {
  recordStores,
  StoreMissingError,
  type StoreCollection,
  type StoreOrder,
  type StoreWhere,
} from '@leyyo/record';
import { ClickhouseRecordStore, type ClickhouseStoreCollection } from './clickhouse-store.ts';
import { clickhouseColumns } from './columns.ts';

/** The events of an entity whose records leave the mirror or come back, besides `entity.record-written`. */
const EVENTS: readonly EntityEvent[] = ['record-trashed', 'record-recovered', 'record-removed'];

/** A live record: written by a repository (it has a revision) and not in the trash. */
const LIVE: readonly StoreWhere[] = [
  { path: '_revision', op: 'not-undefined' },
  { path: '_trashId', op: 'undefined' },
];

const log = logger.named('leyyo.entity.ClickhouseEntityMirror');

/** Where the mirror copies to and which entities it copies. */
export interface ClickhouseEntityMirrorOptions {
  /** The ClickHouse record store (`ClickhouseRecordStore`) the records are copied into, by name. */
  readonly store: string;
  /**
   * The entities copied; every entity with a repository on another store when left out, also the
   * repositories made after `start`.
   */
  readonly entities?: readonly AnyClass[];
}

/** How `copyAll` runs. */
export interface ClickhouseCopyOptions {
  /** Records per batch; 500 by default. */
  readonly batchSize?: number;
}

/**
 * Copies the live records of entities from the store that owns them (Couchbase, ...) into a
 * ClickHouse record store: change data capture through the outbox, never a second write of the
 * repository (`docs/design.md`, section 12.1). The tables have the same names as the source
 * collections and the records the same keys and bodies.
 *
 * At `start` it follows the entities (`recordFeeds.follow`), so their writes leave
 * `entity.record-written` in the outbox in the record's transaction, and trash, recover and remove
 * leave their events; it needs these topics from the hub of `@leyyo/core` (mode `shared`: one pod
 * of the service takes each event). For each event it reads the stored record by its key and
 * writes it into ClickHouse, or removes it there when it is no longer live; a failure rejects, so
 * the broker retries the event. Events of one record come in order, and each copies the current
 * state, so the last one leaves the copy right.
 *
 * ```ts
 * const mirror = new ClickhouseEntityMirror({ store: 'analytics' });
 * await mirror.ensureTables(); // a command: the tables and their plain columns
 * await mirror.start(); // e.g. in @OnReady
 * await mirror.copyAll(); // once, for the records written before the mirror existed
 * await mirror.stop(); // e.g. in @OnDrain
 *
 * // Without a broker: the outbox relay hands the events to the mirror in the process.
 * EntityOutbox.create().configure({ handlers: [mirror] }).attach(); // @leyyo/entity/outbox
 * ```
 */
export class ClickhouseEntityMirror implements OutboxHandler, EntityLoop {
  private readonly _store: string;
  private readonly _entities: readonly AnyClass[] | undefined;
  /** The needs of the hub, by topic. */
  private readonly _needs = new Map<string, () => void>();
  /** What stops following each entity, by FQN. */
  private readonly _follows = new Map<string, () => void>();
  private _isStarted = false;
  private _stopAdded: (() => void) | undefined;

  /** Takes the target store and the entities. */
  constructor(options: ClickhouseEntityMirrorOptions) {
    this._store = options.store;
    this._entities = options.entities;
  }

  /** The topics needed now; empty before `start`. */
  get topics(): readonly string[] {
    return [...this._needs.keys()].sort();
  }

  /** The repositories whose records are copied. */
  get repositories(): readonly Repo[] {
    return repositories.list().filter((r) => this._isCopied(r));
  }

  /** Follows the entities and needs their topics from the hub, also of repositories made later. */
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

  /** Drops every need and stops following the entities. */
  async stop(): Promise<void> {
    this._isStarted = false;
    this._stopAdded?.();
    this._stopAdded = undefined;
    for (const drop of [...this._needs.values(), ...this._follows.values()]) {
      drop();
    }
    this._needs.clear();
    this._follows.clear();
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
   * Creates the table of every copied entity and its plain columns (`clickhouseColumns.of`, the
   * currencies of `entityContext` for exchange amounts); run by a command, never on start.
   */
  async ensureTables(): Promise<void> {
    for (const repo of this.repositories) {
      const target = this._target(repo);
      await target.ensureCollection();
      const hasExchange = [...repo.definition.fields.values()].some(
        (f) => f.exchange !== undefined,
      );
      const currencies = hasExchange ? entityContext.exchange().currencies : [];
      await target.ensureColumns(clickhouseColumns.of(repo.definition, currencies));
    }
  }

  /**
   * Copies every live record of the entities (all copied entities without `entity`), batch by
   * batch; for the records written before the mirror started. Returns how many it copied.
   */
  async copyAll(entity?: AnyClass, options: ClickhouseCopyOptions = {}): Promise<number> {
    const size = options.batchSize ?? 500;
    let count = 0;
    for (const repo of this.repositories.filter((r) => entity === undefined || r.cls === entity)) {
      const source = this._source(repo);
      const target = this._target(repo);
      const orderBy: StoreOrder[] = [
        ...repo.definition.isolation.map((n): StoreOrder => ({
          path: `${n}.id`,
          direction: 'asc',
        })),
        { path: 'id', direction: 'asc' },
      ];
      // By keyset (after the isolation ids and the id of the last record copied), never by
      // offset: a record trashed or removed while the copy runs would pull the later ones forward
      // and an offset would pass one of them, which the replica then lacks until its next write.
      let after: StoreWhere | undefined;
      for (;;) {
        const records = await source.find({
          where: after === undefined ? LIVE : [...LIVE, after],
          orderBy,
          limit: size,
          isConsistent: true,
        });
        for (const r of records) {
          await target.upsert(r.key, r.value);
          count++;
        }
        const last = records.at(-1);
        after = last === undefined ? undefined : this._after(orderBy, last.value);
        if (records.length < size || after === undefined) {
          break;
        }
      }
    }
    return count;
  }

  /**
   * The condition of the records after `value` in the ascending order `orderBy`: for the paths
   * `a, id` and the values `x, z`, `a > x OR (a = x AND id > z)`; `undefined` when a path of the
   * record holds no text or number, after which no page can be read.
   */
  private _after(
    orderBy: readonly StoreOrder[],
    value: Readonly<Record<string, unknown>>,
  ): StoreWhere | undefined {
    const keys: (string | number)[] = [];
    for (const o of orderBy) {
      let current: unknown = value;
      for (const segment of o.path.split('.')) {
        current =
          typeof current === 'object' && current !== null
            ? (current as Record<string, unknown>)[segment]
            : undefined;
      }
      if (typeof current !== 'string' && typeof current !== 'number') {
        return undefined;
      }
      keys.push(current);
    }
    const branches = orderBy.map((o, index): StoreWhere[] => [
      ...orderBy
        .slice(0, index)
        .map((before, i): StoreWhere => ({ path: before.path, op: 'eq', values: [keys[i] ?? ''] })),
      { path: o.path, op: 'gt', values: [keys[index] ?? ''] },
    ]);
    // An `or` takes two branches or more: a global entity pages after its id alone.
    const [only] = branches;
    return branches.length === 1 ? only?.[0] : { or: branches };
  }

  /**
   * Handles one event, routed by its topic (`entity.record-written`, or the event of an entity's
   * topic); the hub calls it, the outbox relay (without a broker) and tests may too. Rejects when
   * the copy fails.
   */
  async handle(topic: string, data: OutboxEvent['data']): Promise<void> {
    const event = topic === ENTITY_TOPICS.recordWritten ? undefined : entityNames.eventOf(topic);
    if (topic !== ENTITY_TOPICS.recordWritten && (event === undefined || !EVENTS.includes(event))) {
      return;
    }
    if (!entityEventCheck.isRecord(topic, data)) {
      return;
    }
    const record = data;
    // The topic of an entity names it; an event with another entity in it is not this topic's.
    if (event !== undefined && topic !== entityNames.eventTopic(record.entity, event)) {
      return;
    }
    const repo = this.repositories.find((r) => r.definition.fqn === record.entity);
    if (repo === undefined) {
      log.debug('event of an entity that is not copied', { entity: record.entity, topic });
      return;
    }
    await this._copy(repo, record);
  }

  /** Follows every copied entity not followed yet and needs its topics. */
  private _follow(): void {
    const repos = this.repositories;
    for (const repo of repos) {
      const fqn = repo.definition.fqn;
      if (!this._follows.has(fqn)) {
        this._follows.set(fqn, recordFeeds.follow(fqn));
      }
    }
    const topics = [
      ...(repos.length > 0 ? [ENTITY_TOPICS.recordWritten] : []),
      ...repos.flatMap((r) => EVENTS.map((e) => entityNames.eventTopic(r.definition.fqn, e))),
    ];
    for (const topic of topics) {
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

  /** Whether the records of the repository are copied: on another store, and asked for. */
  private _isCopied(repo: Repo): boolean {
    return (
      repo.storage.store !== this._store &&
      (this._entities === undefined || this._entities.includes(repo.cls))
    );
  }

  /** Copies the stored record of the event, or removes the copy when it is no longer live. */
  private async _copy(repo: Repo, data: EntityEventData): Promise<void> {
    const def = repo.definition;
    // The physical key of the record (design 6.1): the isolation values and the id, joined by ::.
    const key = [...def.isolation.map((n) => data.isolation?.[n] ?? ''), data.id].join('::');
    const target = this._target(repo);
    const found = await this._source(repo).get(key);
    const value = found?.value;
    if (
      value === undefined ||
      value['_trashId'] !== undefined ||
      value['_revision'] === undefined
    ) {
      await target.remove(key).catch((e: unknown) => {
        if (!(e instanceof StoreMissingError)) {
          throw e;
        }
      });
      return;
    }
    await target.upsert(key, value);
  }

  private _source(repo: Repo): StoreCollection {
    return recordStores.get(repo.storage.store).collection(repo.storage.collection);
  }

  /**
   * The table of the repository's collection in the ClickHouse store.
   * @throws {DeveloperError} `leyyo.entity.clickhouse.not-clickhouse` for a store of another kind.
   */
  private _target(repo: Repo): ClickhouseStoreCollection {
    const store = recordStores.get(this._store);
    if (!(store instanceof ClickhouseRecordStore)) {
      throw new DeveloperError(
        'leyyo.entity.clickhouse.not-clickhouse',
        `The record store ${this._store} of the ClickHouse mirror is a ${store.tech} store`,
        {
          store: this._store,
          tech: store.tech,
          hint: 'The mirror copies records into the tables of a ClickHouse record store only.',
          fix: "Attach one, ClickhouseRecordStore.create('analytics').database('main').attach(), and give its name: new ClickhouseEntityMirror({ store: 'analytics' }).",
        },
      );
    }
    return store.collection(repo.storage.collection);
  }
}
