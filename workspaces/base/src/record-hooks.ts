import type { FieldIssues } from '@leyyo/core';
import type { StoreTransaction } from '@leyyo/record';
import type { EntityDocument } from './decorators.ts';
import type { EntityNotification, NotificationRecipient } from './entity-notification.ts';

/** What every hook of a record is told about the write (`RecordHooks`). */
export interface RecordHookContext {
  /** The FQN of the entity. */
  readonly entity: string;
  /**
   * Whether the repository writes on its own, not for a caller: a cascade of `onDelete: 'cascade'`
   * (the trash, recover or remove of an owner) and the trash purge. The same flag as `isSystem` of
   * the lifecycle event of the write.
   */
  readonly isSystem: boolean;
  /** The trash id of a `trash`, a `recover` and the `remove` of a record in the trash. */
  readonly trashId?: string;
  /**
   * Sends a notification to its recipients (entity-23), on the channels each one takes
   * (`notification.via(recipient)`): one delivery per recipient and channel goes into the outbox,
   * which the notifier hands to the channels (`notifier`), at least once. In a `before*` hook the
   * deliveries join the write's transaction, so they go only when the write commits and never get
   * lost; in an `after*` hook they are written when it is called, after the write committed (a crash
   * between the two loses them). The content is rendered now (`notification.render`).
   */
  notify(
    recipients: NotificationRecipient | readonly NotificationRecipient[],
    notification: EntityNotification,
  ): Promise<void>;
}

/** What a `before*` hook is told, and what it may add to the write. */
export interface RecordBeforeHookContext extends RecordHookContext {
  /**
   * Work that commits or rolls back with the write: it runs in the store's transaction, after the
   * record and its events, as `alongside` of `InsertOptions` does (`(tx) =>
   * jobs.join(tx).insertIfAbsent(key, job)` of a `RecordCollection` on the same record store). A
   * write the store refuses, or a later hook that throws, leaves none of it.
   */
  alongside(work: (tx: StoreTransaction) => Promise<void>): void;
}

/** What `beforeInsert` and `beforeUpdate` are told. */
export interface RecordWriteHookContext extends RecordBeforeHookContext {
  /**
   * The field errors of the write: a check adds one per wrong field (`ctx.issues.add('$.couponCode',
   * new InvalidCouponError({ code }))`) instead of throwing; they are thrown with the errors of the
   * input pipeline as one `ValidationError` (422) after the hooks, before anything is written. A
   * field the input pipeline refused is left out of the record (`ctx.issues.has('$.qty')`).
   */
  readonly issues: FieldIssues;
  /** The fields the write sets: the given ones of an insert, the changed and cleared ones of an update. */
  readonly fields: readonly string[];
}

/**
 * The lifecycle hooks of a record, like the model events of Laravel: on the repository (its
 * protected methods of the same names) and on every `@EntityObserver(Order)` class of the entity.
 * Every method is optional.
 *
 * - A `before*` hook runs inside the write: it may refuse it by throwing (the error reaches the
 *   caller as it is and nothing is written), and `beforeInsert` and `beforeUpdate` may change the
 *   record, which is then what is checked and stored. `beforeTrash`, `beforeRecover` and
 *   `beforeRemove` run in the store's transaction, on the record read there, and get a copy:
 *   a change of it is not stored. A write tried again (an unconditional `update` or delete that met
 *   another write) runs it again.
 * - An `after*` hook runs once the write is committed, so it never sees a write that rolled back.
 *   An error it throws is logged and never fails the write. Work that must not be lost (a mail, a
 *   call to another service) listens to the lifecycle events of the entity
 *   (`{entity}.record-created`, ...; declared with `entities.hook({ lifecycle })`), which the outbox delivers at least once, or joins the write
 *   with `ctx.alongside` of a `before*` hook.
 */
export interface RecordHooks<T extends object = EntityDocument> {
  /** Before an insert, after derived fields; may change `record` or throw. */
  beforeInsert?(record: T, ctx: RecordWriteHookContext): void | Promise<void>;
  /** After an insert was committed, with the record as stored. */
  afterInsert?(record: T, ctx: RecordHookContext): void | Promise<void>;
  /**
   * Before an update (and `replace`, `change`, `merge`, an `upsert` of a record that is there):
   * `next` is the whole record as it will be stored, `current` the record as stored now; may
   * change `next` or throw. The changed and cleared fields are `ctx.fields`.
   */
  beforeUpdate?(next: T, current: T, ctx: RecordWriteHookContext): void | Promise<void>;
  /**
   * After an update was committed. Not called when the update changed no stored value (nothing
   * was written).
   */
  afterUpdate?(next: T, current: T, ctx: RecordHookContext): void | Promise<void>;
  /** Before a live record moves to the trash, with the record as stored now; may throw. */
  beforeTrash?(record: T, ctx: RecordBeforeHookContext): void | Promise<void>;
  /** After a record was moved to the trash, with the record as trashed. */
  afterTrash?(record: T, ctx: RecordHookContext): void | Promise<void>;
  /** Before a record comes back from the trash, with the record as trashed; may throw. */
  beforeRecover?(record: T, ctx: RecordBeforeHookContext): void | Promise<void>;
  /** After a record came back from the trash, with the record as live again. */
  afterRecover?(record: T, ctx: RecordHookContext): void | Promise<void>;
  /** Before a record is deleted for good, live or trashed, with the record as stored; may throw. */
  beforeRemove?(record: T, ctx: RecordBeforeHookContext): void | Promise<void>;
  /** After a record was deleted for good, with the record as it was. */
  afterRemove?(record: T, ctx: RecordHookContext): void | Promise<void>;
}
