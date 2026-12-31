import type { SysUser } from '@leyyo/entity-types';
import type { EntityEvent } from './entity-event.ts';
import type { EntityReadsData } from './entity-reads.ts';

/**
 * The shared topics of entity events, by what happened. The events of an entity have a topic per
 * entity instead: `{entity}.ref-changed`, the lifecycle of every record
 * (`{entity}.record-created`, `.record-updated`, `.record-trashed`, `.record-removed`; `entityNames.eventTopic(fqn, event)`, `EntityEventItems`), and a record's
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
 * The collection the events of the repositories wait in when `outboxCollection` names none. Not
 * `leyyo_outbox`: that is the table of `@leyyo/outbox`, of another shape, and an application may
 * have both.
 */
export const ENTITY_OUTBOX_COLLECTION = 'leyyo_broker_outbox';

/** An event of the lifecycle of a record: every `EntityEvent` but `ref-changed`. */
export type LifecycleEvent = Exclude<EntityEvent, 'ref-changed'>;

/**
 * What a reader of the lifecycle events of an entity needs (`entities.hook({ lifecycle })`). A
 * repository writes a lifecycle event only when something needs it; with no need a write leaves
 * none, computes nothing for one and opens no transaction for one.
 */
export interface EntityLifecycleNeed {
  /** The events the reader takes; all four when missing. */
  readonly events?: readonly LifecycleEvent[];
  /**
   * Whether the reader keeps a history: `record-created` and `record-updated` then carry the
   * values of the fields without `@IgnoreHistory` (`EntityEventData.values`). Without a reader that says so no
   * value is copied or protected, and the events carry none.
   */
  readonly hasValues?: boolean;
}

/**
 * The value of a field in a lifecycle event: what was written (`after`) and, in
 * `record-updated`, what it replaced (`before`); a missing side had no value. The value of a
 * `@Pii` or `@Encrypted` field, and of a `@Secret` one with `@KeepHistory`, is a payload of `@leyyo/protect` (`isProtected`): the JSON text
 * of the value protected with the nested purposes `entity`, `history`, the FQN and the field, and
 * one more per isolation value (`tenant=t1`; `tenant#sha256=<hex>` when `tenant=<value>` passes
 * 256 characters), so only a service with the key ring reads it.
 */
export interface HistoryValue {
  readonly before?: unknown;
  readonly after?: unknown;
  /** Whether `before` and `after` are payloads of `@leyyo/protect`. */
  readonly isProtected?: boolean;
  /**
   * Whether `before` and `after` are the mask `***` in place of the values (`@MaskHistory`): never
   * write them back into a record.
   */
  readonly isMasked?: boolean;
  /**
   * Whether the `@Secret` fields inside the values were left out: a record restored from them lacks
   * those.
   */
  readonly isPartial?: boolean;
}

/**
 * What an entity event says: which record (its identity, `{ entity, id }` plus `isolation` for an
 * isolated entity) at which revision. The event's key is the record's URN, a derived key. The
 * lifecycle events (`record-created`, `record-updated`, `record-trashed`, `record-removed`)
 * also say when, who and whether the system wrote it.
 */
export interface EntityEventData {
  readonly entity: string;
  readonly id: string;
  readonly revision: number;
  /** The isolation values of the record, by name; missing for a global entity. */
  readonly isolation?: Readonly<Record<string, string>>;
  /** The trash id (the id of the delete that marked the record), in `record-trashed`. */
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
   * `true` when the erasure of a person changed or removed the record (`erasure`): the event carries
   * no `values`, and a reader that keeps a history forgets those it has of the record.
   */
  readonly isErasure?: boolean;
  /**
   * The declared fields without `@IgnoreHistory` (a `@Secret` one only with `@MaskHistory` or
   * `@KeepHistory`), in `record-created` (their values, `after`), `record-updated` (the
   * changed ones, `before` and `after`) and `record-trashed` and `record-removed` (those the
   * record held when it went, `before`), when a reader keeps a history
   * (`EntityLifecycleNeed.hasValues`); missing otherwise.
   */
  readonly values?: Readonly<Record<string, HistoryValue>>;
  /**
   * The values of the `@InEvent` fields after the write, in every lifecycle event, changed or not;
   * of a trashed or removed record those it held when it went. A field without a value is left
   * out; missing when none has one.
   */
  readonly current?: Readonly<Record<string, unknown>>;
  /**
   * The old values of the `@InEvent` fields the write changed, in `record-updated`: a subscriber
   * of one location hears that a record left it. A field that had no value is left out (`fields`
   * still names it); missing when none is left.
   */
  readonly previous?: Readonly<Record<string, unknown>>;
  /**
   * The ids a relation points to, before and after the write, for each `@Filterable` relation to
   * one record (a stored rollup's `via` is one), in the lifecycle events of the entity: the
   * records whose stored rollups (`@Rollup({ via, when: 'always' })` of another entity, in this
   * service or another) `EntityWorker` computes again (entity-830). Every such relation, as the
   * entity does not know the rollups of other services.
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
   * `{entity}.lookup-changed` or `{entity}.records-read`, or the topic of an event the caller wrote with the record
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
    | EntityReadsData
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
   * written before 2026-11-19 (`EntityOutboxStore` sorts them first).
   */
  readonly revision: number;
  /**
   * The event's position within its write, from 0 in the order written: the lifecycle event, the
   * repository's other events (`ref-changed`, `entity.record-written`, `lookup-changed`), then
   * the caller's events in the order given. With `revision` it is the order the relay sends the
   * events of a record in (`EntityOutboxStore` of `@leyyo/entity/outbox`). Missing in events written before 2026-11-19.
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

/**
 * What the outbox relay says about the event it hands to a handler in the process
 * (`OutboxHandler.handle`), beside its topic and its data: what a consumer of a broker reads from
 * the headers of the message.
 */
export interface OutboxEventMeta {
  /**
   * The id of the event (`OutboxEvent.id`), the same one the relay sends to a broker as the
   * `event-id` header (`EVENT_ID_HEADER`) for the same event: every delivery of one event carries
   * it, and no other event does, so a handler drops a second copy by it.
   */
  readonly eventId: string;
}

/**
 * What takes the events of the outbox in the process, instead of a broker (`handlers` of
 * `EntityOutbox` of `@leyyo/entity/outbox`).
 */
export interface OutboxHandler {
  /**
   * Handles one event; a rejection keeps the event in the outbox, tried again later by the relay
   * of `@leyyo/outbox` (a `ServiceUnavailableError` uncounted, any other a failed try).
   * @param topic The topic of the event.
   * @param data What the event says.
   * @param meta What the relay says about the event (its id); always given by the relay, missing
   * when the handler is called another way (by a hub subscription, by hand), so a handler that
   * reads it keeps a path without it. A handler that needs none declares two parameters.
   */
  handle(topic: string, data: OutboxEvent['data'], meta?: OutboxEventMeta): Promise<void>;
  /**
   * Whether it does anything with the events of a topic; without it, it acts on every topic. The
   * relay holds the events, without a try, only when every handler that acts on the topic is
   * unavailable, so a handler that skips a topic says so here.
   */
  handles?(topic: string): boolean;
}
