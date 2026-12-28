import {
  asl,
  BaseError,
  DeveloperError,
  GatewayTimeoutError,
  hub,
  logger,
  testResets,
} from '@leyyo/core';
import { randomUUID } from 'node:crypto';
import type {
  EntityNotification,
  NotificationChannel,
  NotificationDelivery,
  NotificationRecipient,
} from './entity-notification.ts';
import { NotificationUncertainError } from './errors/notification-uncertain.error.ts';
import type { OutboxEvent, OutboxHandler } from './outbox.ts';
import { FQN } from './leyyo/namespace.ts';

/**
 * The topic of a notification delivery in the outbox, one event per recipient and channel
 * (`NotificationDelivery`). Not one of `ENTITY_TOPICS`: only the notifier needs it.
 */
export const NOTIFICATION_TOPIC = 'entity.notification-due';

const log = logger.named(FQN.of('Notifier'));

/**
 * Sends the notifications of the record hooks (entity-23): a hook calls `ctx.notify(recipients,
 * notification)`, which writes one delivery per recipient and channel into the outbox
 * (`NOTIFICATION_TOPIC`); the notifier takes them from the outbox relay (a handler of
 * `EntityOutbox` without a broker) or from the hub (`listen`, with a broker) and hands each to its
 * channel. The channels are added by the application: `InboxNotificationChannel` of this package,
 * and those of channel packages (mail, SMS, websocket).
 *
 * ```ts
 * notifier.use(new InboxNotificationChannel());
 * EntityOutbox.create().configure({ handlers: [worker, notifier] }).attach();
 * // with a broker: notifier.listen() at start
 * ```
 */
export interface Notifier extends OutboxHandler {
  /** The names of the channels added, in the order added. */
  readonly channels: readonly string[];
  /**
   * Adds a channel; returns what removes it again.
   * @throws {DeveloperError} `leyyo.entity.notification-channel-taken` for a second channel of a name.
   */
  use(channel: NotificationChannel): () => void;
  /**
   * The outbox events of a notification: one per recipient and channel it goes on for them
   * (`notification.via(recipient)`), each with its content rendered now
   * (`notification.render(channel, recipient)`), keyed by its own id so a delivery that keeps
   * failing holds no other one back. A recipient whose choice leaves no channel gets none.
   */
  eventsOf(
    entity: string,
    recipients: readonly NotificationRecipient[],
    notification: EntityNotification,
  ): OutboxEvent[];
  /**
   * Hands a delivery of the outbox to its channel; another topic is skipped, and so is data of
   * another shape (logged). A channel that rejects leaves the delivery in the outbox.
   * @throws {NotificationUncertainError} when the channel failed but the message may have gone.
   * @throws {DeveloperError} `leyyo.entity.notification-channel-missing` for a channel not added.
   */
  handle(topic: string, data: OutboxEvent['data']): Promise<void>;
  /** Whether it acts on a topic: `NOTIFICATION_TOPIC` only. */
  handles(topic: string): boolean;
  /**
   * Needs `NOTIFICATION_TOPIC` from the hub of `@leyyo/core` (`mode: 'shared'`: one pod of the
   * service sends each delivery), for an application whose outbox publishes to a broker. A delivery
   * that may have gone (`NotificationUncertainError`) is logged and done, since the broker would
   * send it again. Returns what stops it.
   */
  listen(): () => void;
  /** Forgets the channels. Only for tests. */
  $testReset(): void;
}

class NotifierImpl implements Notifier {
  private readonly _channels = new Map<string, NotificationChannel>();

  get channels(): readonly string[] {
    return [...this._channels.keys()];
  }

  use(channel: NotificationChannel): () => void {
    if (this._channels.has(channel.name)) {
      throw new DeveloperError(
        'leyyo.entity.notification-channel-taken',
        `A notification channel named ${channel.name} is added already`,
        {
          channel: channel.name,
          hint: 'Notifications and recipients choose a channel by its name; two channels of one name would make the choice ambiguous.',
          fix: 'Add each channel once, at start, or give the second one another name.',
        },
      );
    }
    this._channels.set(channel.name, channel);
    return () => {
      if (this._channels.get(channel.name) === channel) {
        this._channels.delete(channel.name);
      }
    };
  }

  eventsOf(
    entity: string,
    recipients: readonly NotificationRecipient[],
    notification: EntityNotification,
  ): OutboxEvent[] {
    const createdAt = new Date().toISOString();
    const correlationId = asl.correlationId;
    return recipients.flatMap((recipient) =>
      [...new Set(notification.via(recipient))].map((channel): OutboxEvent => {
        const id = randomUUID();
        const address = recipient.addresses?.[channel];
        const data: NotificationDelivery = {
          id,
          notification: notification.name,
          channel,
          recipient: {
            id: recipient.id,
            ...(recipient.kind === undefined ? {} : { kind: recipient.kind }),
          },
          ...(address === undefined ? {} : { address }),
          content: notification.render(channel, recipient),
          entity,
          createdAt,
        };
        return {
          id,
          topic: NOTIFICATION_TOPIC,
          key: `notification:${id}`,
          data,
          dataVersion: 1,
          createdAt,
          // About no revision of a record: the only event of its key.
          revision: 0,
          seq: 0,
          ...(correlationId === undefined ? {} : { correlationId }),
        };
      }),
    );
  }

  handles(topic: string): boolean {
    return topic === NOTIFICATION_TOPIC;
  }

  async handle(topic: string, data: OutboxEvent['data']): Promise<void> {
    if (!this.handles(topic)) {
      return;
    }
    if (!this._isDelivery(data)) {
      log.warn('a notification delivery of another shape is skipped', { topic });
      return;
    }
    const channel = this._channels.get(data.channel);
    if (channel === undefined) {
      throw new DeveloperError(
        'leyyo.entity.notification-channel-missing',
        `No notification channel named ${data.channel} is added`,
        {
          channel: data.channel,
          notification: data.notification,
          channels: this.channels,
          hint: 'A delivery goes to the channel its notification named; the channel is added in the process that takes the deliveries.',
          fix: `Add it at start: notifier.use(new ...Channel()), named '${data.channel}'.`,
        },
      );
    }
    try {
      await channel.send(data);
    } catch (e) {
      if (!(channel.isUncertain?.(e) ?? this._isUncertain(e))) {
        throw e;
      }
      throw NotificationUncertainError.from(e, {
        channel: data.channel,
        notification: data.notification,
        delivery: data.id,
      });
    }
  }

  listen(): () => void {
    return hub.need(
      'entity',
      NOTIFICATION_TOPIC,
      (data) => this._take(data as OutboxEvent['data']),
      { mode: 'shared' },
    );
  }

  $testReset(): void {
    this._channels.clear();
  }

  /** A delivery of the hub: its broker tries every rejection again, so one that may have gone ends. */
  private async _take(data: OutboxEvent['data']): Promise<void> {
    try {
      await this.handle(NOTIFICATION_TOPIC, data);
    } catch (e) {
      if (!(e instanceof NotificationUncertainError)) {
        throw e;
      }
      log.error('a notification may have gone; it is not sent again', e, { ...e.params });
    }
  }

  /**
   * Whether a failed send may have gone, for a channel that does not say (`isUncertain`): the counts
   * of its error (`params.recipients`, SMS and mail) say, else a timeout may have, unless the client
   * was still connecting (`op: 'connect'`).
   */
  private _isUncertain(e: unknown): boolean {
    const counts = e instanceof BaseError ? e.params['recipients'] : undefined;
    if (typeof counts === 'object' && counts !== null) {
      const { accepted, unknown } = counts as { accepted?: unknown; unknown?: unknown };
      return Number(accepted ?? 0) + Number(unknown ?? 0) > 0;
    }
    return e instanceof GatewayTimeoutError && e.params['op'] !== 'connect';
  }

  /** Whether outbox data has the shape of a delivery. */
  private _isDelivery(data: unknown): data is NotificationDelivery {
    const d = data as Partial<NotificationDelivery> | null;
    return (
      typeof d === 'object' &&
      d !== null &&
      typeof d.id === 'string' &&
      typeof d.channel === 'string' &&
      typeof d.notification === 'string' &&
      typeof d.recipient?.id === 'string' &&
      typeof d.content === 'object'
    );
  }
}

/** The notifier of the record hooks. */
export const notifier: Notifier = new NotifierImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.notifier', () => {
  notifier.$testReset();
});
