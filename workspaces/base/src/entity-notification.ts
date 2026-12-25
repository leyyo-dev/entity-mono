/** What a channel sends: JSON, shaped by the notification for the channel (`EntityNotification.render`). */
export type NotificationContent = Readonly<Record<string, unknown>>;

/** Who a notification goes to, and how they want to be reached. */
export interface NotificationRecipient {
  /** Who it is: a user id, a customer id. */
  readonly id: string;
  /** What kind of recipient it is (`user`, `customer`), when ids of several kinds meet in one inbox. */
  readonly kind?: string;
  /**
   * The channels the recipient chose (their notification settings): the notification goes only on
   * those of its own channels; on all of them when missing.
   */
  readonly channels?: readonly string[];
  /**
   * Where a channel reaches the recipient: `{ mail: 'ada@velo.example', sms: '+905551112233' }`,
   * handed to that channel as `address`.
   */
  readonly addresses?: Readonly<Record<string, string>>;
}

/**
 * One notification for one recipient on one channel, as it waits in the outbox
 * (`NOTIFICATION_TOPIC`) and as the channel gets it.
 */
export interface NotificationDelivery {
  /**
   * Its own id: the outbox delivers it at least once, so a channel that keeps what it sent (an
   * inbox, a mail log) keys it by this id and sends it once.
   */
  readonly id: string;
  /** The name of the notification (`EntityNotification.name`). */
  readonly notification: string;
  /** The channel, by its name. */
  readonly channel: string;
  /** The recipient, without its choices. */
  readonly recipient: { readonly id: string; readonly kind?: string };
  /** Where the channel reaches the recipient (`NotificationRecipient.addresses`), when given. */
  readonly address?: string;
  /** What the channel sends. */
  readonly content: NotificationContent;
  /** The FQN of the entity whose hook sent it. */
  readonly entity: string;
  /**
   * When it was sent (ISO 8601).
   * @see ISO 8601
   */
  readonly createdAt: string;
}

/**
 * A way to reach a recipient: a database inbox (`InboxNotificationChannel`), mail, SMS, a
 * websocket. A channel package implements it and the application adds it with `notifier.use`.
 */
export interface NotificationChannel {
  /** Its name, which notifications and recipients choose it by (`inbox`, `mail`, `sms`). */
  readonly name: string;
  /**
   * Sends one delivery. A rejection leaves the delivery in the outbox, tried again later; so a
   * delivery may come twice, and a channel that can tell sends it once (by `delivery.id`).
   */
  send(delivery: NotificationDelivery): Promise<void>;
  /**
   * Whether a delivery that `send` rejected with `error` may have reached the recipient all the
   * same: such a one is parked, never sent again by itself (`NotificationUncertainError`). Without
   * it the notifier decides: the counts of an SMS (`params.recipients` of `@leyyo/sms`) when the
   * error has them, else a timeout (504) may have gone. A channel that sends a delivery once
   * whatever comes (by its id) answers `false`.
   */
  isUncertain?(error: unknown): boolean;
}

/**
 * A notification, like Laravel's: a class per kind (`OrderShipped`) that says on which channels
 * it goes and what each one sends. A record hook sends it with `ctx.notify(recipients, new
 * OrderShipped(order))`; it goes through the outbox, one delivery per recipient and channel.
 *
 * ```ts
 * class OrderShipped extends EntityNotification {
 *   readonly name = 'velo.shop.OrderShipped';
 *   override readonly channels = ['inbox', 'mail'];
 *   constructor(private readonly _order: Order) { super(); }
 *   toData(): NotificationContent {
 *     return { orderId: this._order.id, trackingCode: this._order.trackingCode };
 *   }
 * }
 * ```
 */
export abstract class EntityNotification {
  /** Its name, an FQN (`velo.shop.OrderShipped`), which inboxes keep and channels pick a template by. */
  abstract readonly name: string;
  /** The channels it goes on; `inbox` by default. */
  readonly channels: readonly string[] = ['inbox'];

  /**
   * The channels it goes on for one recipient: those of `channels` the recipient chose
   * (`recipient.channels`), all of them when the recipient chose none.
   */
  via(recipient: NotificationRecipient): readonly string[] {
    const chosen = recipient.channels;
    return chosen === undefined ? this.channels : this.channels.filter((c) => chosen.includes(c));
  }

  /**
   * What a channel sends to `recipient`; `toData` for every channel by default. Override it to give
   * a channel its own shape (a subject and a body for mail, a short text for SMS).
   */
  render(_channel: string, recipient: NotificationRecipient): NotificationContent {
    return this.toData(recipient);
  }

  /** What it says, as JSON: what an inbox keeps, and what every channel sends unless `render` says otherwise. */
  abstract toData(recipient: NotificationRecipient): NotificationContent;
}
