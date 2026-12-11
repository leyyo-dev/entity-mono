import { randomUUID } from 'node:crypto';
import {
  backgroundWork,
  asl,
  BaseError,
  DeveloperError,
  logger,
  ServiceUnavailableError,
  settings,
} from '@leyyo/core';
import type { BrokerBase } from '@leyyo/broker';
import { retryTool } from '@leyyo/util-retry';
import {
  RECORD_DEFAULT_NAME,
  recordStores,
  StoreChangedError,
  StoreMissingError,
  type StoreCollection,
  type StoreRecord,
} from '@leyyo/record';
import type { SysUser } from '@leyyo/entity-types';
import type { EntityLoop } from './loop-host.ts';
import { OutboxSettings } from './outbox.settings.ts';

/**
 * The shared topics of entity events, by what happened. The events of an entity have a topic per
 * entity instead: `{entity}.ref-changed`, the lifecycle of every record
 * (`{entity}.record-created`, `.record-updated`, `.record-trashed`, `.record-recovered`,
 * `.record-removed`; `entityNames.eventTopic(fqn, event)`, `EntityEventItems`), and a record's
 * lookup change `{entity}.lookup-changed` (`entityNames.lookupTopic(fqn)`).
 */
export const ENTITY_TOPICS = Object.freeze({
  /** A record of a fed entity (search, `recordFeeds`) was written; its feeds copy it again. */
  recordWritten: 'entity.record-written',
  /** Stored records of an entity are older than its schema; a worker upgrades them. */
  schemaOutdated: 'entity.schema-outdated',
  /** Stored exchange amounts of an entity lack a currency; a worker fills it. */
  exchangeOutdated: 'entity.exchange-outdated',
  /**
   * Live records of an entity lack the value of a stored rollup (one added later); a worker
   * computes it (entity-830). Its data has the shape of `ExchangeEventData`.
   */
  rollupOutdated: 'entity.rollup-outdated',
  /**
   * A write changed the files a record keeps (`@FileRelation`); a worker of the entity's service
   * claims and releases them through the file hooks (`FilesEventData`).
   */
  filesChanged: 'entity.files-changed',
});

/**
 * The value of an `@InHistory` field in a lifecycle event: what was written (`after`) and, in
 * `record-updated`, what it replaced (`before`); a missing side had no value. The value of a
 * `@Pii` or `@Encrypted` field is a payload of `@leyyo/protect` (`isProtected`): the JSON text
 * of the value protected with the purpose `entity.history.<FQN>.<field>` and one nested purpose
 * per isolation value (`tenant=t1`), so only a service with the key ring reads it.
 */
export interface HistoryValue {
  readonly before?: unknown;
  readonly after?: unknown;
  /** Whether `before` and `after` are payloads of `@leyyo/protect`. */
  readonly isProtected?: boolean;
}

/**
 * What an entity event says: which record (its identity, `{ entity, id }` plus `isolation` for an
 * isolated entity) at which revision. The event's key is the record's URN, a derived key. The
 * lifecycle events (`record-created`, `record-updated`, `record-trashed`, `record-recovered`,
 * `record-removed`) also say when, who and whether the system wrote it.
 */
export interface EntityEventData {
  readonly entity: string;
  readonly id: string;
  readonly revision: number;
  /** The isolation values of the record, by name; missing for a global entity. */
  readonly isolation?: Readonly<Record<string, string>>;
  /** The trash id, for trash and recover events. */
  readonly trashId?: string;
  /**
   * The fields that changed: the ref fields of a ref event, the stored fields of a
   * `record-updated` (the dates, the users and the revision of the write left out).
   */
  readonly fields?: readonly string[];
  /**
   * When the record was written (ISO 8601), in the lifecycle events.
   * @see ISO 8601
   */
  readonly at?: string;
  /** Who wrote it, `{ user, client, actor, kind, source }` of the call (design section 7), in the lifecycle events. */
  readonly by?: SysUser;
  /**
   * Whether the repository wrote it on its own, in the lifecycle events: a job of the workers
   * (ref refresh, marks, schema upgrades, exchange fills), a cascade, the trash purge; `false`
   * for a write a caller or the application's code asked for.
   */
  readonly isSystem?: boolean;
  /**
   * The `@InHistory` fields, in `record-created` (their values) and `record-updated` (the changed
   * ones, before and after).
   */
  readonly values?: Readonly<Record<string, HistoryValue>>;
  /**
   * The ids a relation points to, before and after the write, for each relation a stored rollup
   * counts by (`@Rollup({ via, when: 'always' })` of another entity), in the lifecycle events of
   * the counted entity: the records whose rollups `EntityWorker` computes again (entity-830).
   */
  readonly rollupOwners?: Readonly<Record<string, readonly string[]>>;
}

/**
 * The record that keeps files, as the file hooks of `@leyyo/file` take it (`FileOwner`): `urn` the
 * FQN of the entity followed by the record's isolation values (`velo.shop.Order:t1`), `id` its id.
 */
export interface FileOwnerRef {
  readonly urn: string;
  readonly id: string;
}

/** What one write changed in the files of one file hook (`FilesEventData`). */
export interface FileChange {
  /** The name of the hook in `fileHooks` of `@leyyo/file`. */
  readonly hook: string;
  /** The files the record gained: one `claim`. */
  readonly claim: readonly string[];
  /** The files the record lost: one `release`. */
  readonly release: readonly string[];
  /** The record was removed: one `release` of every file it keeps, without ids. */
  readonly isReleaseAll?: boolean;
}

/**
 * What `entity.files-changed` says: which record (its identity, at the revision of the write),
 * the owner the file hooks know it by, and per hook the files to claim and to release.
 */
export interface FilesEventData {
  readonly entity: string;
  readonly id: string;
  readonly revision: number;
  /** The isolation values of the record, by name; missing for a global entity. */
  readonly isolation?: Readonly<Record<string, string>>;
  readonly owner: FileOwnerRef;
  readonly changes: readonly FileChange[];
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

/**
 * An event a caller writes with a record, in the same transaction (`events` of `insert` and
 * `update`): the end of a process kept in the record, for instance. The repository keys it by the
 * record's URN, so it keeps its order with the record's other events, and the relay publishes it
 * like them.
 */
export interface RecordOutboxEvent {
  /**
   * The topic, the caller's own: dotted lowercase kebab-case, never starting with `leyyo.`
   * (`velo.sales.place-order.completed`).
   */
  readonly topic: string;
  /** What the event says; JSON. */
  readonly data: Readonly<Record<string, unknown>>;
  /** The version of the data's schema; 1 when missing. */
  readonly dataVersion?: number;
}

/** The header of a published outbox event that names the event (its `id`). */
export const EVENT_ID_HEADER = 'event-id';

/** An event waiting in the outbox; written in the same transaction as its record. */
export interface OutboxEvent {
  readonly id: string;
  /**
   * One of `ENTITY_TOPICS`, an event topic of the entity (`{entity}.record-updated`, ...), its
   * `{entity}.lookup-changed`, or the topic of an event the caller wrote with the record
   * (`RecordOutboxEvent`).
   */
  readonly topic: string;
  /** The record's URN, so events of one record keep their order. */
  readonly key: string;
  readonly data:
    | EntityEventData
    | SchemaEventData
    | ExchangeEventData
    | FilesEventData
    | RecordOutboxEvent['data'];
  readonly dataVersion: number;
  /**
   * When it was written (ISO 8601); the events of one write share it.
   * @see ISO 8601
   */
  readonly createdAt: string;
  /**
   * The record's revision after the write that wrote the event, shared by every event of that
   * write (the caller's events too, whose `data` has no revision); 0 for the events of an entity
   * rather than a record (`entity.schema-outdated`, `entity.exchange-outdated`). Missing in events
   * written before 2026-11-19 (see `OutboxRelay`).
   */
  readonly revision: number;
  /**
   * The event's position within its write, from 0 in the order written: the lifecycle event, the
   * repository's other events (`ref-changed`, `entity.record-written`, `lookup-changed`), then
   * the caller's events in the order given. With `revision` it is the order the relay sends the
   * events of a record in (`OutboxRelay`). Missing in events written before 2026-11-19.
   */
  readonly seq: number;
  /**
   * The correlation id of the call that wrote the event; the relay sends the event in a context of
   * it, so the consumers (the history, another service) see the request that made the change.
   * Missing for a write outside a call and in events written before 2026-11-26.
   */
  readonly correlationId?: string;
  /** How often sending it failed; missing before the first failure. */
  readonly attempts?: number;
  /**
   * When it is tried again after a failure (ISO 8601); missing before the first failure.
   * @see ISO 8601
   */
  readonly retryAt?: string;
  /**
   * When it was parked after `maxAttempts` failures (ISO 8601): the relay leaves it in the
   * outbox and never sends it again; an operator sends it again by removing the field.
   * @see ISO 8601
   */
  readonly parkedAt?: string;
  /** The name of the error of its last failure. */
  readonly failure?: string;
  /** The relay that sends it now; set with `claimedUntil`, removed after a failure. */
  readonly claimedBy?: string;
  /**
   * Until when that relay holds it (ISO 8601): no other relay sends it or a later event of its
   * record before then.
   * @see ISO 8601
   */
  readonly claimedUntil?: string;
}

/** What takes the events of the outbox in the process, instead of a broker. */
export interface OutboxHandler {
  /**
   * Handles one event; a rejection keeps the event in the outbox, tried again later (see
   * `OutboxRelay`).
   */
  handle(topic: string, data: OutboxEvent['data']): Promise<void>;
}

/** Where the relay reads the outbox and where it sends the events. */
export interface OutboxRelayOptions {
  /** The broker to publish to. */
  readonly broker?: BrokerBase;
  /**
   * Without a broker: what handles the events in the process, one after the other in this order
   * (`EntitySearchFeeder`, `EntityWorker`). An event a handler rejects stays in the outbox and is
   * tried again later, as with a broker (see `OutboxRelay`).
   */
  readonly handlers?: readonly OutboxHandler[];
  /** The record store of the outbox; `main` when missing. */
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
  /** The failures of an event before it is parked; `OutboxSettings.maxAttempts` (10) when missing. */
  readonly maxAttempts?: number;
  /**
   * The first wait before a failed event is tried again, in milliseconds, doubling up to 5
   * minutes; `OutboxSettings.retryMs` (1000) when missing.
   */
  readonly retryMs?: number;
  /**
   * How long the relay holds an event it sends, in milliseconds; `OutboxSettings.leaseMs` (60 000)
   * when missing.
   */
  readonly leaseMs?: number;
}

/** The longest wait before a failed event is tried again. */
const RETRY_MAX_MS = 300_000;
/** The most keys held back by failed events that a round leaves out by name. */
const HELD_MAX = 1000;

const log = logger.named('leyyo.entity.OutboxRelay');

/**
 * Moves outbox events to the broker, or to handlers in the process when there is no broker:
 * sends them in the order of their records, then deletes them. A round takes the records whose
 * events are due, oldest first by `createdAt`, and sends every unsent event of those records by
 * `revision`, then `seq`: the events of one write share `revision` and go out in the order they
 * were written (`seq`), the writes of one record in the order of their revisions. `createdAt` is
 * the clock of the pod that wrote, so it only picks which records a round takes: two pods with
 * skewed clocks never send the revisions of one record reversed, and an event of a record never
 * goes while an event of it with a lower revision waits (2026-11-26). An event written before
 * these fields existed (2026-11-19) lacks `revision` and `seq`; every store sorts a missing value
 * first (the collation of SQL++, `NULLS FIRST` in SQL, `null` first in MongoDB, the in-memory sort
 * of the scans), so it goes before the new events of its record, which were
 * written after it. Delivery is at least once (a crash between sending
 * and deleting, or a send that outlasts its claim, can send an event twice), so consumers are
 * idempotent; the bulk jobs of entities and the search feeder are by design.
 *
 * Every pod may run a relay. Before it sends an event, a relay claims it in the outbox under the
 * record's CAS (`claimedBy`, `claimedUntil`, held for `leaseMs`): another relay that finds it
 * claimed, or loses the claim, sends neither it nor a later event of its record in that round, so
 * two relays never send one event at the same time and the events of a record keep their order.
 *
 * An unavailable broker or handler (`ServiceUnavailableError`) stops the round; the events wait
 * and are tried again, never counted as failed. Any other failure is the event's own: it counts an
 * attempt and waits (`retryMs`, doubling up to 5 minutes) while the round goes on with the others;
 * the later events of its record (the same key) wait behind it, so they keep their order. After
 * `maxAttempts` failures the event is parked (`parkedAt`) and logged as an error: it stays in the
 * outbox and is never sent again, and the events of its record go on without it.
 *
 * ```ts
 * const relay = new OutboxRelay({ broker: brokers.get('main') });
 * entityLoops.add(relay); // started when the application is ready, stopped when it drains
 * // or by hand: relay.start() in @OnReady, await relay.stop() in @OnDrain
 * // or without a loop of its own, at every tick of a platform cron: await relay.tick(deadline)
 *
 * // Without a broker: the events go straight to the feeder and the worker of this process.
 * new OutboxRelay({ handlers: [feeder, worker] });
 * ```
 */
export class OutboxRelay implements EntityLoop {
  private readonly _options: OutboxRelayOptions;
  private _running: Promise<void> | undefined;
  private _isStopping = false;
  /** Whether more records wait after a failure than a round keeps held (`HELD_MAX`). */
  private _isOverHeld = false;
  /** The topics created already. */
  private readonly _topics = new Set<string>();
  /** The name of this relay in the claims of the outbox. */
  private readonly _id = randomUUID();
  /** Ends the wait between two rounds; set only while the relay waits. */
  private _wake: (() => void) | undefined;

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
   * Sends one batch of the oldest events that are due and deletes them; returns how many it sent.
   * An unavailable broker or handler stops the batch and is thrown; an event that fails otherwise
   * stays in the outbox, waits and counts an attempt (see the class), and the batch goes on.
   */
  async runOnce(): Promise<number> {
    const col = this._collection();
    const now = new Date().toISOString();
    // The keys of events that wait after a failure: their later events wait too.
    const waits = await col.find({
      where: [
        { path: 'parkedAt', op: 'undefined' },
        { path: 'retryAt', op: 'gt', values: [now] },
      ],
      select: ['key'],
      limit: HELD_MAX + 1,
      isConsistent: true,
    });
    const held = new Set(waits.slice(0, HELD_MAX).map((r) => String(r.value['key'])));
    // More records wait than the round can hold apart: an event of one left out could pass its
    // failed one. The round sends only failed events whose wait is over (each the first of its
    // record), until fewer wait.
    const isOverHeld = waits.length > HELD_MAX;
    if (isOverHeld !== this._isOverHeld) {
      // Once when it starts and once when it ends, never every round.
      this._isOverHeld = isOverHeld;
      if (isOverHeld) {
        log.warn(
          'more records wait after a failure than a round keeps held; only retries are sent',
          {
            held: HELD_MAX,
          },
        );
      } else {
        log.info('fewer records wait after a failure; new events are sent again');
      }
    }
    // The records whose events are due, oldest first by `createdAt`: only which records a round
    // takes, never the order it sends in, since `createdAt` is the clock of the pod that wrote.
    const due = await col.find({
      where: [
        { path: 'parkedAt', op: 'undefined' },
        isOverHeld
          ? { path: 'retryAt', op: 'lte', values: [now] }
          : {
              or: [
                [{ path: 'retryAt', op: 'undefined' }],
                [{ path: 'retryAt', op: 'lte', values: [now] }],
              ],
            },
        ...(held.size === 0 ? [] : [{ path: 'key', op: 'not-in' as const, values: [...held] }]),
      ],
      orderBy: [
        { path: 'createdAt', direction: 'asc' },
        { path: 'revision', direction: 'asc' },
        { path: 'seq', direction: 'asc' },
      ],
      select: ['key'],
      limit: this._batchSize(),
      isConsistent: true,
    });
    const keys = [...new Set(due.map((r) => String(r.value['key'])))].filter((k) => !held.has(k));
    if (keys.length === 0) {
      return 0;
    }
    // Every unsent event of those records, also one that waits or one whose `createdAt` is later
    // (a pod with a clock ahead), in the order of each record: its revision, then its place in the
    // write. One order for all records keeps each record's own order, so a page of it holds the
    // first events of every record it touches; `createdAt` only orders the old events without them.
    const records = await col.find({
      where: [
        { path: 'parkedAt', op: 'undefined' },
        { path: 'key', op: 'in', values: keys },
      ],
      orderBy: [
        { path: 'revision', direction: 'asc' },
        { path: 'seq', direction: 'asc' },
        { path: 'createdAt', direction: 'asc' },
      ],
      limit: this._batchSize(),
      isConsistent: true,
    });
    let count = 0;
    for (const record of records) {
      const event = record.value as unknown as OutboxEvent;
      if (held.has(event.key)) {
        continue;
      }
      // An earlier event of the record that waits holds the later ones; with too many records held
      // a round sends only the failed events whose wait is over.
      const isWaiting = event.retryAt === undefined ? isOverHeld : event.retryAt > now;
      if (isWaiting) {
        held.add(event.key);
        continue;
      }
      const claim = await this._claim(col, record, event);
      if (claim === false) {
        // Another relay sends it: the later events of its record wait for that relay.
        held.add(event.key);
        continue;
      }
      try {
        await this._send(event);
      } catch (e) {
        if (e instanceof ServiceUnavailableError) {
          await this._release(col, record.key, claim);
          throw e;
        }
        // The later events of its record wait behind it, unless it is parked now.
        if (!(await this._failed(col, record.key, claim, event, e))) {
          held.add(event.key);
        }
        continue;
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

  /**
   * Claims an event for this relay under its CAS; returns the CAS after the claim, or `false` when
   * another relay holds it or took it meanwhile (sent, failed or claimed it).
   */
  private async _claim(
    col: StoreCollection,
    record: StoreRecord,
    event: OutboxEvent,
  ): Promise<string | undefined | false> {
    const now = Date.now();
    if (
      event.claimedBy !== undefined &&
      event.claimedBy !== this._id &&
      Date.parse(event.claimedUntil ?? '') > now
    ) {
      return false;
    }
    const leaseMs = Math.max(1, this._options.leaseMs ?? settings.get(OutboxSettings).leaseMs);
    try {
      return await col.patch(
        record.key,
        { set: { claimedBy: this._id, claimedUntil: new Date(now + leaseMs).toISOString() } },
        record.cas === undefined ? {} : { cas: record.cas },
      );
    } catch (e) {
      if (e instanceof StoreChangedError || e instanceof StoreMissingError) {
        return false;
      }
      throw e;
    }
  }

  /** Gives a claim back after an unavailable broker or handler, so any relay sends it next round. */
  private async _release(
    col: StoreCollection,
    key: string,
    cas: string | undefined,
  ): Promise<void> {
    try {
      await col.patch(
        key,
        { unset: ['claimedBy', 'claimedUntil'] },
        cas === undefined ? {} : { cas },
      );
    } catch (e) {
      // It ends with its lease; the round stops for the unavailable target anyway.
      log.warn('a claim of an outbox event could not be given back', BaseError.cast(e), { key });
    }
  }

  /**
   * Sends one event to the broker or to every handler, in a context of the correlation id of the
   * write that made it (the relay's own one otherwise), with its id as the `event-id` header, so a
   * consumer can drop a second copy by the event itself.
   */
  private async _send(event: OutboxEvent): Promise<void> {
    if (event.correlationId === undefined) {
      return this._deliver(event);
    }
    const correlationId = event.correlationId;
    return asl.run('event', () => {
      asl.setCorrelationId(correlationId);
      return this._deliver(event);
    });
  }

  private async _deliver(event: OutboxEvent): Promise<void> {
    const { broker, handlers = [] } = this._options;
    if (broker === undefined) {
      for (const handler of handlers) {
        await handler.handle(event.topic, event.data);
      }
      return;
    }
    await this._ensure(broker, event.topic);
    await broker.publish(event.topic, {
      key: event.key,
      data: event.data,
      dataVersion: event.dataVersion,
      headers: { [EVENT_ID_HEADER]: event.id },
    });
  }

  /**
   * Counts a failure of an event: it waits before the next try, or is parked after the last one;
   * returns whether it was parked. Written under the CAS read, so another relay that sent or
   * counted it meanwhile wins.
   */
  private async _failed(
    col: StoreCollection,
    key: string,
    cas: string | undefined,
    event: OutboxEvent,
    error: unknown,
  ): Promise<boolean> {
    const attempts = (event.attempts ?? 0) + 1;
    const maxAttempts = Math.max(
      1,
      this._options.maxAttempts ?? settings.get(OutboxSettings).maxAttempts,
    );
    const retryMs = Math.max(0, this._options.retryMs ?? settings.get(OutboxSettings).retryMs);
    const failure = error instanceof Error ? error.name : typeof error;
    const isParked = attempts >= maxAttempts;
    const set: Record<string, string | number> = isParked
      ? { attempts, failure, parkedAt: new Date().toISOString() }
      : {
          attempts,
          failure,
          // The wait of `retryTool` (`@leyyo/util-retry`): `retryMs` doubled per failure, capped;
          // without jitter, since every event waits on its own `retryAt` already.
          retryAt: new Date(
            Date.now() +
              retryTool.delayOf(
                {
                  times: maxAttempts,
                  delayMs: Math.round(retryMs),
                  maxDelayMs: RETRY_MAX_MS,
                  jitter: 'none',
                },
                attempts,
              ),
          ).toISOString(),
        };
    try {
      await col.patch(
        key,
        { set, unset: ['claimedBy', 'claimedUntil'] },
        cas === undefined ? {} : { cas },
      );
    } catch (e) {
      // Sent, removed or counted by another relay meanwhile; it reads it again.
      log.warn('a failure of an outbox event could not be written', BaseError.cast(e), {
        id: event.id,
        topic: event.topic,
      });
      return false;
    }
    if (isParked) {
      log.error('an outbox event failed too often and is parked', BaseError.cast(error), {
        id: event.id,
        topic: event.topic,
        key: event.key,
        attempts,
      });
    } else {
      log.warn('an outbox event failed and waits', BaseError.cast(error), {
        id: event.id,
        topic: event.topic,
        attempts,
      });
    }
    return isParked;
  }

  /** Runs rounds until `stop`; a failed round is logged and tried again after the interval. */
  start(): void {
    if (this._running !== undefined) {
      return;
    }
    this._isStopping = false;
    // Observed at once: a loop that ends with an error never becomes an unhandled rejection.
    this._running = this._loop().catch((e: unknown) => {
      log.error('the outbox relay stopped with an error', e);
    });
  }

  /**
   * Sends batches (`runOnce`) until one sends fewer than the batch size, without a loop of its
   * own; for a platform cron (`entityLoops.tick`). No batch starts after `deadline`. Returns how
   * many events it sent; sends nothing while the relay runs its own loop (`start`). An
   * unavailable broker or handler stops it and is thrown, as by `runOnce`.
   */
  async tick(deadline?: Date): Promise<number> {
    if (this._running !== undefined) {
      return 0;
    }
    let sent = 0;
    while (deadline === undefined || Date.now() < deadline.getTime()) {
      const published = await this.runOnce();
      sent += published;
      if (published < this._batchSize()) {
        break;
      }
    }
    return sent;
  }

  /** Stops after the running round; a wait between two rounds ends at once. */
  async stop(): Promise<void> {
    this._isStopping = true;
    this._wake?.();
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
        // On the timers of `backgroundWork`: unref'd on Node.js, due at the next tick on an isolate.
        await new Promise<void>((resolve) => {
          const stopWait = backgroundWork.retryLater(
            'leyyo.entity.OutboxRelay.wait',
            wait,
            resolve,
          );
          this._wake = () => {
            stopWait();
            resolve();
          };
        });
        this._wake = undefined;
      }
    }
  }

  /** The options' size, else the current settings, read every round so changes are seen. */
  private _batchSize(): number {
    return Math.max(1, this._options.batchSize ?? settings.get(OutboxSettings).batchSize);
  }

  /**
   * Creates the topic before its first event, since events may go out before any consumer created
   * it: the shared topics at once, a topic of an entity (`{entity}.record-trashed`,
   * `{entity}.lookup-changed`, ...) when its first event goes.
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
    return recordStores
      .get(this._options.store ?? RECORD_DEFAULT_NAME)
      .collection(this._options.collection ?? 'outbox');
  }
}
