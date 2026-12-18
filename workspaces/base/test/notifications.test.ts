import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { ConflictError, ErrorDef, Field, defineNamespace, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { outboxes, outboxTargets } from '@leyyo/outbox';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  EntityNotification,
  InboxNotificationChannel,
  NOTIFICATION_TOPIC,
  notifier,
  RecordNotFoundError,
  Repo,
  repositories,
  type NotificationContent,
  type NotificationDelivery,
  type NotificationRecipient,
  type OutboxEvent,
  type RecordBeforeHookContext,
  type RecordHookContext,
} from '@leyyo/entity';
import { EntityOutbox } from '@leyyo/entity/outbox';
import { drainOutbox, MemoryNotificationChannel } from '@leyyo/entity/testing';

const FQN = defineNamespace('test.notify');

/** An order that may not ship twice. */
@ErrorDef(FQN, { message: 'The order is shipped' })
class OrderShippedTwiceError extends ConflictError {}

@Entity('test.notify.Order')
class Order {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  customer!: string;
  @Field('leyyo.core.PlainText | undefined')
  status?: string;
}

/** The notification of a shipped order: an inbox entry and a mail of its own shape. */
class OrderShipped extends EntityNotification {
  readonly name = 'test.notify.OrderShipped';
  override readonly channels = ['inbox', 'mail'];

  constructor(private readonly _order: Order) {
    super();
  }

  override render(channel: string, recipient: NotificationRecipient): NotificationContent {
    return channel === 'mail'
      ? { subject: `Order ${this._order.id} shipped`, to: recipient.id }
      : this.toData();
  }

  toData(): NotificationContent {
    return { orderId: this._order.id };
  }
}

/** Who hears of an order: its customer (inbox only) and the shop (both channels). */
const recipientsOf = (order: Order): NotificationRecipient[] => [
  { id: order.customer, kind: 'customer', channels: ['inbox'] },
  { id: 'shop', addresses: { mail: 'shop@velo.example' } },
];

/** Whether a hook refuses the write after the notification was sent. */
let isRefused = false;

class OrderRepo extends Repo<Order> {
  constructor() {
    super(Order, { collection: 'orders' });
  }

  protected override async beforeUpdate(
    next: Order,
    current: Order,
    ctx: RecordBeforeHookContext,
  ): Promise<void> {
    if (next.status === 'shipped' && current.status !== 'shipped') {
      await ctx.notify(recipientsOf(next), new OrderShipped(next));
    }
    if (isRefused) {
      throw new OrderShippedTwiceError();
    }
  }

  protected override async afterRemove(record: Order, ctx: RecordHookContext): Promise<void> {
    await ctx.notify({ id: record.customer }, new OrderShipped(record));
  }
}

let orders: OrderRepo;
let store: MemoryRecordStore;

/** The deliveries waiting in the outbox. */
const waiting = async (): Promise<NotificationDelivery[]> =>
  (await recordStores.get().collection('outbox').find({ isConsistent: true }))
    .map((r) => r.value as unknown as OutboxEvent)
    .filter((e) => e.topic === NOTIFICATION_TOPIC)
    .map((e) => e.data as unknown as NotificationDelivery);

beforeAll(async () => {
  store = MemoryRecordStore.create().attach();
  await store.connect();
  await CacheMemory.create().configure({ prefix: 'notify' }).attach().connect();
  entityContext.use({ user: () => 'u-1' });
  orders = new OrderRepo();
});

afterEach(() => {
  isRefused = false;
  notifier.$testReset();
  outboxes.$testReset();
  outboxTargets.$testReset();
  for (const name of ['outbox', 'orders', 'notification_inbox']) {
    for (const key of [...store.docs(name).keys()]) {
      store.docs(name).delete(key);
    }
  }
});

afterAll(async () => {
  await store.close();
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  await testResets.$testRun();
});

describe('notifications of the record hooks', () => {
  test('[entity-t963] a before hook sends through the write: one delivery per recipient and chosen channel, none when the write is refused', async () => {
    const id = (await orders.insert({ customer: 'c-1' })).id;
    isRefused = true;
    assert.ok(
      (await testTool.rejectionOf(orders.update(id, { status: 'shipped' }))) instanceof
        OrderShippedTwiceError,
    );
    testMatch.same(await waiting(), [], 'a refused write sends nothing');
    isRefused = false;
    await orders.update(id, { status: 'shipped' });
    const sent = await waiting();
    testMatch.same(sent.map((d) => `${d.recipient.id}:${d.channel}`).sort(), [
      'c-1:inbox',
      'shop:inbox',
      'shop:mail',
    ]);
    const mail = sent.find((d) => d.channel === 'mail');
    testMatch.like(mail, {
      notification: 'test.notify.OrderShipped',
      recipient: { id: 'shop' },
      address: 'shop@velo.example',
      content: { subject: `Order ${id} shipped`, to: 'shop' },
      entity: 'test.notify.Order',
    });
    testMatch.like(
      sent.find((d) => d.recipient.id === 'c-1'),
      { recipient: { id: 'c-1', kind: 'customer' }, content: { orderId: id } },
    );
    assert.equal(new Set(sent.map((d) => d.id)).size, 3, 'every delivery has its own id');
  });

  test('[entity-t964] an after hook writes its deliveries after the commit; the notifier hands each to its channel', async () => {
    const id = (await orders.insert({ customer: 'c-2' })).id;
    await orders.remove(id);
    const [delivery] = await waiting();
    assert.ok(delivery !== undefined);
    testMatch.like(delivery, { channel: 'inbox', recipient: { id: 'c-2' } });
    const inbox = new MemoryNotificationChannel('inbox');
    notifier.use(inbox);
    assert.equal(
      testTool.codeOf(() => notifier.use(new MemoryNotificationChannel('inbox'))),
      'leyyo.entity.notification-channel-taken',
    );
    await notifier.handle('entity.record-written', delivery);
    testMatch.same(inbox.sent, [], 'another topic is skipped');
    await notifier.handle(NOTIFICATION_TOPIC, delivery);
    await notifier.handle(NOTIFICATION_TOPIC, delivery);
    testMatch.same(
      inbox.sent.map((d) => d.id),
      [delivery.id],
    );
    const mail = { ...delivery, channel: 'mail' } as unknown as OutboxEvent['data'];
    assert.equal(
      await testTool.rejectionCodeOf(notifier.handle(NOTIFICATION_TOPIC, mail)),
      'leyyo.entity.notification-channel-missing',
    );
    testMatch.same(notifier.channels, ['inbox']);
  });

  test('[entity-t965] the database inbox keeps a delivery once, lists a recipient newest first and marks read', async () => {
    const inbox = new InboxNotificationChannel();
    const delivery = (id: string, recipient: string, at: string): NotificationDelivery => ({
      id,
      notification: 'test.notify.OrderShipped',
      channel: 'inbox',
      recipient: { id: recipient },
      content: { orderId: id },
      entity: 'test.notify.Order',
      createdAt: at,
    });
    await inbox.send(delivery('n-1', 'c-1', '2026-12-18T10:00:00.000Z'));
    await inbox.send(delivery('n-2', 'c-1', '2026-12-18T11:00:00.000Z'));
    await inbox.send(delivery('n-3', 'c-2', '2026-12-18T12:00:00.000Z'));
    await inbox.markRead('c-1', 'n-1');
    await inbox.send(delivery('n-1', 'c-1', '2026-12-18T10:00:00.000Z'));
    const page = await inbox.list('c-1');
    testMatch.same(
      page.items.map((n) => n.id),
      ['n-2', 'n-1'],
    );
    testMatch.same(page.pagination, { limit: 20, offset: 0, total: 2 });
    assert.ok(page.items[1]?.readAt !== undefined, 'sent again, the read mark stays');
    testMatch.same(
      (await inbox.list('c-1', { isUnread: true })).items.map((n) => n.id),
      ['n-2'],
    );
    testMatch.same(
      (await inbox.list('c-1', { limit: 1, offset: 1 })).items.map((n) => n.id),
      ['n-1'],
    );
    assert.equal(await inbox.countUnread('c-1'), 1);
    assert.ok(
      (await testTool.rejectionOf(inbox.markRead('c-1', 'n-3'))) instanceof RecordNotFoundError,
    );
  });

  test('[entity-t966] through the outbox relay without a broker, a shipped order lands in the inbox of each recipient', async () => {
    const inbox = new InboxNotificationChannel();
    const mail = new MemoryNotificationChannel('mail');
    notifier.use(inbox);
    notifier.use(mail);
    const outbox = EntityOutbox.create()
      .configure({ handlers: [notifier] })
      .attach();
    const id = (await orders.insert({ customer: 'c-3' })).id;
    await orders.update(id, { status: 'shipped' });
    await drainOutbox(outbox);
    testMatch.same(
      (await inbox.list('c-3')).items.map((n) => n.content),
      [{ orderId: id }],
    );
    assert.equal((await inbox.list('shop')).pagination.total, 1);
    testMatch.same(
      mail.sent.map((d) => d.address),
      ['shop@velo.example'],
    );
    testMatch.same(await outbox.stats(), { backlog: 0, parked: 0 });
  });
});
