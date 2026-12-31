import {
  RECORD_DEFAULT_NAME,
  recordStores,
  StoreMissingError,
  type StoreCollection,
  type StoreCondition,
} from '@leyyo/record';
import type { ListResponse } from '@leyyo/entity-types';
import type {
  NotificationChannel,
  NotificationContent,
  NotificationDelivery,
} from './entity-notification.ts';
import { RecordNotFoundError } from './errors/record-not-found.error.ts';

/** The most notifications one page of an inbox lists. */
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

/** Where an inbox keeps its notifications. */
export interface InboxNotificationChannelOptions {
  /** Its name, which notifications choose it by; `inbox` by default. */
  readonly name?: string;
  /** The record store, by name; `main` by default. */
  readonly store?: string;
  /** The collection; `leyyo_notification_inbox` by default. */
  readonly collection?: string;
}

/**
 * Whose inbox it is: a recipient as its notifications name it. Its id alone means one sent without
 * a kind; ids of two kinds (`user` 42, `customer` 42) are two inboxes.
 */
export type InboxRecipient = string | { readonly id: string; readonly kind?: string | undefined };

/** A notification in an inbox. */
export interface InboxNotification {
  /** The id of its delivery. */
  readonly id: string;
  readonly notification: string;
  readonly recipient: string;
  readonly recipientKind?: string;
  readonly content: NotificationContent;
  /** The FQN of the entity whose hook sent it. */
  readonly entity: string;
  /**
   * When it was sent (ISO 8601).
   * @see ISO 8601
   */
  readonly createdAt: string;
  /**
   * When the recipient read it (ISO 8601); missing while unread.
   * @see ISO 8601
   */
  readonly readAt?: string;
}

/** A page of an inbox. */
export interface InboxWindow {
  /** At most this many, 1 to 100; 20 by default. */
  readonly limit?: number;
  /** Skips this many; 0 by default. */
  readonly offset?: number;
  /** Only the unread ones. */
  readonly isUnread?: boolean;
}

/**
 * The database inbox of the notifications (Laravel's `database` channel): every delivery is kept
 * as a record of a collection of a record store, keyed by its id, so a delivery that comes twice
 * is kept once; the application lists a recipient's notifications, newest first, and marks them
 * read. A list reads by the recipient: give the collection an index on `recipient` and
 * `createdAt` in a store that needs one.
 */
export class InboxNotificationChannel implements NotificationChannel {
  readonly name: string;
  private readonly _store: string;
  private readonly _collection: string;

  constructor(options: InboxNotificationChannelOptions = {}) {
    this.name = options.name ?? 'inbox';
    this._store = options.store ?? RECORD_DEFAULT_NAME;
    this._collection = options.collection ?? 'leyyo_notification_inbox';
  }

  /** Keeps a delivery in the inbox; one that is there already stays as it is. */
  async send(delivery: NotificationDelivery): Promise<void> {
    const kept: InboxNotification = {
      id: delivery.id,
      notification: delivery.notification,
      recipient: delivery.recipient.id,
      ...(delivery.recipient.kind === undefined ? {} : { recipientKind: delivery.recipient.kind }),
      content: delivery.content,
      entity: delivery.entity,
      createdAt: delivery.createdAt,
    };
    const col = this._col();
    // Sent twice: kept once, and a read mark stays.
    if (!(await col.exists(delivery.id))) {
      await col.upsert(delivery.id, kept as unknown as Record<string, unknown>);
    }
  }

  /** Never: a delivery that comes twice is kept once. */
  isUncertain(): boolean {
    return false;
  }

  /**
   * A page of the notifications of a recipient, newest first, as `{ items, pagination }` with
   * `limit`, `offset` and `total`; a `limit` or `offset` out of range is corrected.
   */
  async list(
    recipient: InboxRecipient,
    window: InboxWindow = {},
  ): Promise<ListResponse<InboxNotification>> {
    const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(window.limit ?? DEFAULT_LIMIT)));
    const offset = Math.max(0, Math.trunc(window.offset ?? 0));
    const where = [
      ...this._of(recipient),
      ...(window.isUnread === true ? [{ path: 'readAt', op: 'undefined' as const }] : []),
    ];
    const col = this._col();
    const [records, total] = await Promise.all([
      col.find({
        where,
        orderBy: [
          { path: 'createdAt', direction: 'desc' },
          { path: 'id', direction: 'desc' },
        ],
        limit,
        offset,
      }),
      col.count(where),
    ]);
    return {
      items: records.map((r) => r.value as unknown as InboxNotification),
      pagination: { limit, offset, total },
    };
  }

  /** How many notifications of a recipient are unread. */
  async countUnread(recipient: InboxRecipient): Promise<number> {
    return this._col().count([...this._of(recipient), { path: 'readAt', op: 'undefined' }]);
  }

  /**
   * Marks a notification of a recipient read; one already read keeps its time.
   * @throws {RecordNotFoundError} for a notification that is not the recipient's.
   */
  async markRead(recipient: InboxRecipient, id: string): Promise<void> {
    const col = this._col();
    const found = await col.get(id);
    const { id: owner, kind } =
      typeof recipient === 'string' ? { id: recipient, kind: undefined } : recipient;
    if (found?.value['recipient'] !== owner || found.value['recipientKind'] !== kind) {
      throw new RecordNotFoundError({ entity: 'notification', id });
    }
    if (found.value['readAt'] !== undefined) {
      return;
    }
    try {
      await col.patch(id, { set: { readAt: new Date().toISOString() } });
    } catch (e) {
      // Removed meanwhile.
      if (e instanceof StoreMissingError) {
        throw new RecordNotFoundError({ entity: 'notification', id });
      }
      throw e;
    }
  }

  /** The conditions of the notifications of a recipient. */
  private _of(recipient: InboxRecipient): StoreCondition[] {
    const { id, kind } =
      typeof recipient === 'string' ? { id: recipient, kind: undefined } : recipient;
    return [
      { path: 'recipient', op: 'eq', values: [id] },
      kind === undefined
        ? { path: 'recipientKind', op: 'undefined' }
        : { path: 'recipientKind', op: 'eq', values: [kind] },
    ];
  }

  private _col(): StoreCollection {
    return recordStores.get(this._store).collection(this._collection);
  }
}
