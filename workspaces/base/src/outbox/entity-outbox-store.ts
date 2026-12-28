import { BaseError, DeveloperError, logger } from '@leyyo/core';
import {
  RECORD_DEFAULT_NAME,
  RecordStore,
  recordStores,
  StoreChangedError,
  StoreMissingError,
  storeMatcher,
  type StoreAfter,
  type StoreCollection,
  type StoreOrder,
  type StoreRecord,
  type StoreTransaction,
  type StoreValue,
  type StoreWhere,
} from '@leyyo/record';
import type {
  OutboxDraft,
  OutboxRow,
  OutboxStats,
  OutboxStore,
  OutboxTransaction,
} from '@leyyo/outbox';
import type { OutboxEvent } from '../outbox.ts';
import { FQN } from '../leyyo/namespace.ts';

/** The collection of the outbox when the options name none, the one the repositories write to. */
export const ENTITY_OUTBOX_COLLECTION = 'outbox';

/**
 * How many due events a claim reads per event it may claim, at least `MIN_PAGE`: it skips the
 * later events of a record it has decided.
 */
const PAGE_FACTOR = 4;
const MIN_PAGE = 50;
const MAX_PAGE = 1000;
/** The most records (their keys) a page of due events leaves out; DynamoDB takes 100 in an `in`. */
const MAX_PASSED = 100;

const log = logger.named(FQN.of('EntityOutboxStore'));

/**
 * An event as it waits in the outbox collection: the shape the repositories write
 * (`OutboxEvent`), or a message written through the outbox itself (`outboxes.get(name).in(tx)`),
 * which keeps its own target, connection and payload text.
 */
type StoredEvent = OutboxEvent & {
  readonly target?: string;
  readonly connection?: string;
  readonly payload?: string;
};

/** Where the store sends the events the repositories wrote. */
export interface EntityOutboxRoute {
  /** The target of `outboxTargets` (`EntityOutboxTarget` of this outbox). */
  readonly target: string;
  /** The connection of the target: the broker's name, `main` without one. */
  readonly connection: string;
}

/**
 * Which parked events `unpark` makes due again: the `OutboxUnparkFilter` of `@leyyo/outbox`,
 * written out so the package also compiles against a version of it without one.
 */
interface UnparkFilter {
  readonly ids?: readonly string[];
  readonly target?: string;
}

/** Where the store keeps its events. */
export interface EntityOutboxStoreOptions {
  /** The outbox's name, for logs and errors. */
  readonly outbox: string;
  /** The record store, by name; `main` when missing. */
  readonly store?: string;
  /** The outbox collection of the repositories; `outbox` when missing. */
  readonly collection?: string;
  /** Where the events the repositories wrote go. */
  readonly route: EntityOutboxRoute;
}

/**
 * The store of an outbox of `@leyyo/outbox` on the outbox collection of the repositories
 * (entity-800): the repositories write their events into it in the transaction of the record
 * (`OutboxEvent`), and the relay of `@leyyo/outbox` sends them. A message written through the
 * outbox (`outboxes.get(name).in(tx)`, `tx` a transaction of the record store) lands in the same
 * collection with its own target.
 *
 * The order is the one the repositories had: a claim reads the due events oldest first by
 * `createdAt` (the clock of the pod that wrote, so it only picks which records go), and each
 * record (its URN, the order key) sends its first unsent event by `revision`, then `seq`, then
 * `createdAt`. So the revisions of a record go in order even when two pods with skewed clocks
 * wrote them, and an event never passes a waiting, claimed or parked one of its record (a parked
 * one holds its record until an operator sends it again, as `@leyyo/outbox` asks). A claim takes
 * the due events of a record in that order, up to its limit, and stops at the first one that is
 * not due or another relay took (outbox-89): so the events of one write go in the same round, and
 * the relay gives back the later ones of a record after one of them fails.
 *
 * A claim is a patch under the CAS of the event read (`claimedBy`, `claimedUntil`), or a
 * transaction where the store gives no CAS, so of two relays one gets an event. Leases and retry
 * times are counted by the record store's clock (`RecordStore.now()`). The events keep the fields
 * of the repositories' relay before (`attempts`, `retryAt`, `parkedAt`, `failure`), so an operator
 * sends a parked event again with `Outbox.unpark` (`unpark`), or by removing its `parkedAt`.
 */
export class EntityOutboxStore implements OutboxStore {
  private readonly _storeName: string;
  private readonly _collectionName: string;
  /** The record keys of the events this store claimed, by event id; isolated keys are prefixed. */
  private readonly _claimed = new Map<string, string>();
  /** The last `createdAt` this store wrote, so the messages of one pod keep their order. */
  private _lastWrittenMs = 0;

  constructor(private readonly _options: EntityOutboxStoreOptions) {
    this._storeName = _options.store ?? RECORD_DEFAULT_NAME;
    this._collectionName = _options.collection ?? ENTITY_OUTBOX_COLLECTION;
  }

  /**
   *
   */
  get name(): string {
    return `entity:${this._storeName}/${this._collectionName}`;
  }

  /**
   * Finds the record store; it is connected by `RecordStoreHost`.
   * @throws {DeveloperError} `leyyo.record.store.not-found` (of `recordStores`) for a store never
   * attached.
   */
  open(): Promise<void> {
    try {
      this._collection();
      return Promise.resolve();
    } catch (e) {
      return Promise.reject(BaseError.cast(e));
    }
  }

  /**
   *
   */
  planSchema(): Promise<readonly string[]> {
    const c = this._collectionName;
    return Promise.resolve([
      `collection ${c} on ${this._storeName}`,
      `index on ${c} (createdAt, revision, seq)`,
      `index on ${c} (key, revision, seq)`,
    ]);
  }

  /**
   * Makes the collection and its two indexes when they are missing: the same ones the schema of
   * the repositories plans for their outbox collection (`entitySchema`).
   */
  async applySchema(): Promise<void> {
    const collection = this._collection();
    const c = this._collectionName;
    const indexes = [
      {
        name: `ix_${c}_created_at_revision_seq`,
        fields: ['createdAt', 'revision', 'seq'],
      },
      { name: `ix_${c}_key_revision_seq`, fields: ['key', 'revision', 'seq'] },
    ];
    await collection.ensureCollection(indexes);
    await collection.ensureIndexes(indexes);
  }

  /**
   *
   */
  async hasSchema(): Promise<boolean> {
    const state = await this._collection().inspect();
    return state === undefined || state.hasCollection;
  }

  /**
   * Writes messages of the outbox itself, in a transaction of the record store or outside one:
   * the topic is the destination, the order key the record key (`key`).
   * @throws {DeveloperError} `leyyo.entity.outbox.invalid-transaction` for a `tx` of another store.
   */
  async write(tx: OutboxTransaction | undefined, drafts: readonly OutboxDraft[]): Promise<void> {
    if (drafts.length === 0) {
      return;
    }
    const collection = this._collection();
    const transaction = tx === undefined ? undefined : this._transactionOf(tx, collection);
    const createdAt = new Date(this._nextWrittenMs()).toISOString();
    for (const [seq, draft] of drafts.entries()) {
      const value: StoreValue = {
        id: draft.id,
        topic: draft.destination,
        ...(draft.orderKey === undefined ? {} : { key: draft.orderKey }),
        target: draft.target,
        connection: draft.connection,
        payload: draft.payload,
        dataVersion: 1,
        createdAt,
        // Not about a revision of a record: first among the events of its key.
        revision: 0,
        seq,
        ...(draft.correlationId === undefined ? {} : { correlationId: draft.correlationId }),
      };
      if (transaction === undefined) {
        await collection.insert(draft.id, value);
      } else {
        await transaction.insert(collection, draft.id, value);
      }
    }
  }

  /**
   * `closed` names the routes of targets that are down: their events are left out by the query,
   * so a long backlog of one never hides the others, and hold the later ones of their record. An
   * event of a repository has the route of this outbox.
   */
  async claim(
    owner: string,
    limit: number,
    leaseMs: number,
    closed: readonly EntityOutboxRoute[] = [],
  ): Promise<readonly OutboxRow[]> {
    const collection = this._collection();
    const wanted = Math.max(1, Math.floor(limit));
    const nowMs = await collection.store.now();
    const now = new Date(nowMs).toISOString();
    const until = new Date(nowMs + Math.max(1, Math.floor(leaseMs))).toISOString();
    const where: StoreWhere[] = [
      { path: 'parkedAt', op: 'undefined' },
      {
        or: [
          [{ path: 'retryAt', op: 'undefined' }],
          [{ path: 'retryAt', op: 'lte', values: [now] }],
        ],
      },
      {
        or: [
          [{ path: 'claimedUntil', op: 'undefined' }],
          [{ path: 'claimedUntil', op: 'lte', values: [now] }],
        ],
      },
      ...closed.map((route) => this._notTo(route)),
    ];
    const orderBy: StoreOrder[] = [
      { path: 'createdAt', direction: 'asc' },
      { path: 'revision', direction: 'asc' },
      { path: 'seq', direction: 'asc' },
    ];
    // A due event picks its record (its key); the record sends its first unsent event, by
    // revision, wherever the clock of its pod put that one. A key is decided once per claim.
    const decided = new Set<string>();
    const claimed: OutboxRow[] = [];
    try {
      for await (const candidate of this._due(collection, where, orderBy, wanted, decided)) {
        if (claimed.length >= wanted) {
          break;
        }
        // A message written through the outbox itself has no key.
        const { key } = candidate.value as unknown as Partial<Pick<StoredEvent, 'key'>>;
        if (key === undefined) {
          const row = await this._take(collection, candidate, owner, now, until);
          if (row !== undefined) {
            claimed.push(row);
          }
          continue;
        }
        if (decided.has(key)) {
          continue;
        }
        decided.add(key);
        // The unsent events of the record in order, taken while each is due and claimed: a
        // waiting, claimed or parked one, or one of a closed target, holds the later ones of its
        // key (outbox-89).
        for (const record of await this._unsentOf(collection, key, wanted - claimed.length)) {
          const event = record.value as unknown as StoredEvent;
          if (!this._isDue(event, now) || this._isClosed(event, closed)) {
            break;
          }
          const row = await this._take(collection, record, owner, now, until);
          if (row === undefined) {
            break;
          }
          claimed.push(row);
        }
      }
    } catch (e) {
      // A claim that may have been written is given back, so the event goes at once.
      await this._releasePartial(owner, claimed);
      throw e;
    }
    return claimed;
  }

  /**
   * The due events, page after page: the events behind a parked or waiting one of their record are
   * due too, and a page full of them hid every other record. The later pages leave out the records
   * `decided` so far, so a long tail of one record is passed at once.
   * @yields {StoreRecord} the due events, oldest first.
   */
  private async *_due(
    collection: StoreCollection,
    where: readonly StoreWhere[],
    orderBy: readonly StoreOrder[],
    wanted: number,
    decided: ReadonlySet<string>,
  ): AsyncIterable<StoreRecord> {
    let limit = Math.min(MAX_PAGE, Math.max(MIN_PAGE, wanted * PAGE_FACTOR));
    let after: StoreAfter | undefined;
    for (;;) {
      const passed = [...decided].slice(-MAX_PASSED);
      const page = await collection.find({
        where:
          passed.length === 0
            ? where
            : [
                ...where,
                {
                  or: [
                    [{ path: 'key', op: 'undefined' }],
                    [{ path: 'key', op: 'not-in', values: passed }],
                  ],
                },
              ],
        orderBy,
        limit,
        isConsistent: true,
        ...(after === undefined ? {} : { after }),
      });
      yield* page;
      const last = page.at(-1);
      if (last === undefined || page.length < limit) {
        return;
      }
      after = storeMatcher.position(last, orderBy);
      limit = MAX_PAGE;
    }
  }

  /**
   *
   */
  async delete(id: string, owner: string): Promise<boolean> {
    const collection = this._collection();
    const record = await this._held(collection, id, owner);
    if (record === undefined) {
      return false;
    }
    try {
      await collection.remove(record.key, record.cas === undefined ? {} : { cas: record.cas });
      this._claimed.delete(id);
      return true;
    } catch (e) {
      if (e instanceof StoreChangedError || e instanceof StoreMissingError) {
        return false;
      }
      throw e;
    }
  }

  /**
   *
   */
  async release(id: string, owner: string): Promise<void> {
    await this._change(id, owner, { unset: ['claimedBy', 'claimedUntil'] });
  }

  /**
   *
   */
  async fail(
    id: string,
    owner: string,
    failure: { readonly attempts: number; readonly name: string; readonly retryAfterMs?: number },
  ): Promise<void> {
    const collection = this._collection();
    const nowMs = await collection.store.now();
    const set: Record<string, string | number> =
      failure.retryAfterMs === undefined
        ? {
            attempts: failure.attempts,
            failure: failure.name,
            parkedAt: new Date(nowMs).toISOString(),
          }
        : {
            attempts: failure.attempts,
            failure: failure.name,
            retryAt: new Date(nowMs + Math.max(0, Math.floor(failure.retryAfterMs))).toISOString(),
          };
    await this._change(id, owner, { set, unset: ['claimedBy', 'claimedUntil'] });
  }

  /**
   * Makes parked events due again, with no failure counted, and answers how many. An event of a
   * repository has the target of this outbox.
   */
  async unpark(filter: UnparkFilter): Promise<number> {
    const ids = filter.ids === undefined ? undefined : new Set(filter.ids);
    if (ids?.size === 0) {
      return 0;
    }
    const collection = this._collection();
    const orderBy: StoreOrder[] = [
      { path: 'createdAt', direction: 'asc' },
      { path: 'revision', direction: 'asc' },
      { path: 'seq', direction: 'asc' },
    ];
    let count = 0;
    let after: StoreAfter | undefined;
    for (;;) {
      const page = await collection.find({
        where: [{ path: 'parkedAt', op: 'not-undefined' }],
        orderBy,
        limit: MAX_PAGE,
        isConsistent: true,
        ...(after === undefined ? {} : { after }),
      });
      for (const record of page) {
        const event = record.value as unknown as StoredEvent;
        if (
          (ids === undefined || ids.has(event.id)) &&
          (filter.target === undefined || filter.target === this._rowOf(event).target) &&
          (await this._unparkOne(collection, record))
        ) {
          count++;
        }
      }
      const last = page.at(-1);
      if (last === undefined || page.length < MAX_PAGE) {
        return count;
      }
      after = storeMatcher.position(last, orderBy);
    }
  }

  /**
   *
   */
  async stats(): Promise<OutboxStats> {
    const collection = this._collection();
    const parked = await collection.count([{ path: 'parkedAt', op: 'not-undefined' }], {
      isConsistent: true,
    });
    const backlog = await collection.count([{ path: 'parkedAt', op: 'undefined' }], {
      isConsistent: true,
    });
    return { backlog, parked };
  }

  /** Makes one parked event due; `false` when another operator did, or removed it, meanwhile. */
  private async _unparkOne(collection: StoreCollection, record: StoreRecord): Promise<boolean> {
    const unset = ['parkedAt', 'attempts', 'failure', 'retryAt', 'claimedBy', 'claimedUntil'];
    if (record.cas === undefined) {
      return collection.store.transaction(async (tx) => {
        const current = await tx.get(collection, record.key);
        if (current?.value['parkedAt'] === undefined) {
          return false;
        }
        const kept = Object.entries(current.value).filter(([field]) => !unset.includes(field));
        await tx.replace(collection, current, Object.fromEntries(kept));
        return true;
      });
    }
    try {
      await collection.patch(record.key, { unset }, { cas: record.cas });
      return true;
    } catch (e) {
      if (e instanceof StoreChangedError || e instanceof StoreMissingError) {
        return false;
      }
      throw e;
    }
  }

  /** The first `limit` unsent events of a key: by revision, then seq, then `createdAt`. */
  private async _unsentOf(
    collection: StoreCollection,
    key: string,
    limit: number,
  ): Promise<readonly StoreRecord[]> {
    return collection.find({
      where: [{ path: 'key', op: 'eq', values: [key] }],
      orderBy: [
        { path: 'revision', direction: 'asc' },
        { path: 'seq', direction: 'asc' },
        { path: 'createdAt', direction: 'asc' },
      ],
      limit: Math.max(1, limit),
      isConsistent: true,
    });
  }

  /**
   * Claims one due event unless another relay changed it since it was read: a patch under its
   * CAS, or a transaction where the store gives none.
   */
  private async _take(
    collection: StoreCollection,
    record: StoreRecord,
    owner: string,
    now: string,
    until: string,
  ): Promise<OutboxRow | undefined> {
    const set = { claimedBy: owner, claimedUntil: until };
    const isTaken =
      record.cas === undefined
        ? await collection.store.transaction(async (tx) => {
            const current = await tx.get(collection, record.key);
            const value = current?.value as unknown as StoredEvent | undefined;
            if (current === undefined || value === undefined || !this._isDue(value, now)) {
              return false;
            }
            await tx.replace(collection, current, { ...current.value, ...set });
            return true;
          })
        : await collection.patch(record.key, { set }, { cas: record.cas }).then(
            () => true,
            (e: unknown) => {
              // Another relay claimed, sent or counted it after the read.
              if (e instanceof StoreChangedError || e instanceof StoreMissingError) {
                return false;
              }
              throw e;
            },
          );
    if (!isTaken) {
      return undefined;
    }
    const event = record.value as unknown as StoredEvent;
    this._claimed.set(event.id, record.key);
    return this._rowOf(event);
  }

  /** Whether an event read in a transaction is still due at `now`. */
  private _isDue(event: StoredEvent, now: string): boolean {
    return (
      event.parkedAt === undefined &&
      (event.retryAt === undefined || event.retryAt <= now) &&
      (event.claimedUntil === undefined || event.claimedUntil <= now)
    );
  }

  /**
   * The condition of the events that do not go to a route. An event of a repository names no
   * target: it goes to the route of this outbox.
   */
  private _notTo({ target, connection }: EntityOutboxRoute): StoreWhere {
    const { route } = this._options;
    const isOwn = target === route.target && connection === route.connection;
    const named: StoreWhere[] = isOwn ? [{ path: 'target', op: 'not-undefined' }] : [];
    return {
      or: [
        ...(isOwn ? [] : [[{ path: 'target', op: 'undefined' as const }]]),
        [...named, { path: 'target', op: 'not-eq', values: [target] }],
        [...named, { path: 'connection', op: 'not-eq', values: [connection] }],
      ],
    };
  }

  private _isClosed(event: StoredEvent, closed: readonly EntityOutboxRoute[]): boolean {
    const { target, connection } = this._routeOf(event);
    return closed.some((c) => c.target === target && c.connection === connection);
  }

  /** Where an event goes: a message of the outbox as written, else the route of this outbox. */
  private _routeOf(event: StoredEvent): EntityOutboxRoute {
    const { route } = this._options;
    return typeof event.payload === 'string'
      ? {
          target: event.target ?? route.target,
          connection: event.connection ?? route.connection,
        }
      : route;
  }

  /**
   * The row the relay sends: a message of the outbox as written, an event of a repository to the
   * route of this outbox (`{ key, data, dataVersion }`, published on its topic).
   */
  private _rowOf(event: StoredEvent): OutboxRow {
    const isOwn = typeof event.payload === 'string';
    return {
      id: event.id,
      ...this._routeOf(event),
      destination: event.topic,
      payload: isOwn
        ? event.payload
        : JSON.stringify({ key: event.key, data: event.data, dataVersion: event.dataVersion }),
      orderKey: event.key,
      correlationId: event.correlationId,
      attempts: event.attempts ?? 0,
    };
  }

  /** Changes an event while `owner` holds it; nothing when it no longer does. */
  private async _change(
    id: string,
    owner: string,
    patch: { readonly set?: Record<string, unknown>; readonly unset: readonly string[] },
  ): Promise<void> {
    const collection = this._collection();
    const record = await this._held(collection, id, owner);
    if (record === undefined) {
      return;
    }
    try {
      const options = record.cas === undefined ? {} : { cas: record.cas };
      await collection.patch(record.key, patch, options);
      this._claimed.delete(id);
    } catch (e) {
      // Sent, released or claimed again by another relay meanwhile.
      if (!(e instanceof StoreChangedError || e instanceof StoreMissingError)) {
        throw e;
      }
    }
  }

  /** The event of an id while `owner` holds it. */
  private async _held(
    collection: StoreCollection,
    id: string,
    owner: string,
  ): Promise<StoreRecord | undefined> {
    const record = await this._find(collection, id);
    const event = record?.value as unknown as StoredEvent | undefined;
    return event?.claimedBy === owner ? record : undefined;
  }

  /**
   * The event of an id: by the key its claim read, by the id as its key (a store without
   * isolation keys), else by its `id` field.
   */
  private async _find(collection: StoreCollection, id: string): Promise<StoreRecord | undefined> {
    const known = this._claimed.get(id);
    const byKey = await collection.get(known ?? id);
    if (byKey !== undefined || known !== undefined) {
      return byKey;
    }
    const [found] = await collection.find({
      where: [{ path: 'id', op: 'eq', values: [id] }],
      limit: 1,
      isConsistent: true,
    });
    return found;
  }

  private async _releasePartial(owner: string, rows: readonly OutboxRow[]): Promise<void> {
    for (const row of rows) {
      try {
        await this.release(row.id, owner);
      } catch (e) {
        // Still unavailable: these claims end with their lease.
        log.warn('a partial entity outbox claim could not be given back', BaseError.cast(e), {
          outbox: this._options.outbox,
          claims: rows.length,
        });
        return;
      }
    }
  }

  /** A `createdAt` after the last one this store wrote, so the writes of a pod keep their order. */
  private _nextWrittenMs(): number {
    this._lastWrittenMs = Math.max(Date.now(), this._lastWrittenMs + 1);
    return this._lastWrittenMs;
  }

  /**
   * The caller's transaction of the record store (`recordStores.get(store).transaction`).
   * @throws {DeveloperError} `leyyo.entity.outbox.invalid-transaction`.
   */
  private _transactionOf(tx: OutboxTransaction, collection: StoreCollection): StoreTransaction {
    const candidate = tx as StoreTransaction;
    if (RecordStore.ofTransaction(candidate) === collection.store) {
      return candidate;
    }
    throw new DeveloperError(
      'leyyo.entity.outbox.invalid-transaction',
      `The outbox ${this._options.outbox} needs a transaction of record store ${this._storeName}`,
      {
        outbox: this._options.outbox,
        store: this._storeName,
        fix: `Pass the tx of recordStores.get('${this._storeName}').transaction(async (tx) => ...).`,
      },
    );
  }

  private _collection(): StoreCollection {
    return recordStores.get(this._storeName).collection(this._collectionName);
  }
}
