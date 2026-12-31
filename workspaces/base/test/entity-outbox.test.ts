import { afterAll, afterEach, beforeAll, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { asl, DeveloperError, Field, ServiceUnavailableError, testResets } from '@leyyo/core';
import { brokers, type BrokerMessage } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { outboxes, outboxTargets, OUTBOX_EVENT_ID_HEADER } from '@leyyo/outbox';
import { outboxStoreSuite } from '@leyyo/outbox-testing/suite';
import {
  recordStores,
  StoreCollection,
  StoreUnavailableError,
  type StoreRecord,
} from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entities,
  entityContext,
  ENTITY_TOPICS,
  EntityLookupListener,
  EntitySearchFeeder,
  EntityWorker,
  NOTIFICATION_TOPIC,
  notifier,
  repositories,
  WorkerStoppedError,
  type EntityEventData,
  type OutboxEvent,
  type OutboxHandler,
} from '@leyyo/entity';
import { EntityOutbox, EntityOutboxStore, type EntityOutboxRoute } from '@leyyo/entity/outbox';
import { drainOutbox, repoOf } from '@leyyo/entity/testing';

@Entity('test.entity-outbox.Invoice', { mode: 'current' })
class Invoice {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  status!: string;
}

@Entity('test.entity-outbox.Receipt', { mode: 'current' })
class Receipt {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  status!: string;
}

@Entity('test.entity-outbox.Voucher', { mode: 'current' })
class Voucher {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  status!: string;
}

let broker: BrokerMemory;
let suiteCollections = 0;

beforeAll(async () => {
  // A reader of the lifecycle events, as an application attaches one: without it no write
  // leaves one (prd.11).
  entities.hook({ lifecycle: {} });
  await MemoryRecordStore.create().attach().connect();
  await CacheMemory.create().configure({ prefix: 'entity-outbox' }).attach().connect();
  broker = BrokerMemory.create().configure({}).attach();
  await broker.connect();
  entityContext.use({ user: () => 'u-1' });
});

afterEach(async () => {
  // Forgets the outboxes and the targets they defined.
  outboxes.$testReset();
  outboxTargets.$testReset();
  const col = recordStores.get().collection('leyyo_broker_outbox');
  for (const r of await col.find({ isConsistent: true })) {
    await col.remove(r.key);
  }
});

afterAll(async () => {
  entities.$testReset();
  recordStores.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  await testResets.$testRun();
});

// The contract of every outbox store, on the outbox collection of a record store: one collection
// per test, so each starts empty.
outboxStoreSuite('entity (memory record store)', () => {
  const collection = `outbox_suite_${String(++suiteCollections)}`;
  const store = new EntityOutboxStore({
    outbox: 'suite',
    collection,
    route: { target: 'fake', connection: 'main' },
  });
  return Promise.resolve({
    store,
    inTransaction: (work) => recordStores.get().transaction((tx) => work(tx)),
  });
});

/** An event of a record as a repository writes it, at `revision`, by the clock of its pod at `at`. */
const written = (id: string, key: string, revision: number, at: number): OutboxEvent => ({
  id,
  topic: 'test.entity-outbox.invoice.record-updated',
  key,
  data: { entity: 'test.entity-outbox.Invoice', id, revision },
  dataVersion: 1,
  createdAt: new Date(at).toISOString(),
  revision,
  seq: 0,
});

/** Writes events straight into the outbox collection, as other pods would have. */
async function put(...events: OutboxEvent[]): Promise<void> {
  const col = recordStores.get().collection('leyyo_broker_outbox');
  for (const e of events) {
    await col.insert(e.id, e as unknown as Record<string, unknown>);
  }
}

/** The ids the handler of an outbox got, in order. */
function collecting(): { got: string[]; handlers: [{ handle: EntityHandle }] } {
  const got: string[] = [];
  return {
    got,
    handlers: [
      {
        handle: (_topic, data) => {
          got.push((data as EntityEventData).id);
          return Promise.resolve();
        },
      },
    ],
  };
}
type EntityHandle = (topic: string, data: OutboxEvent['data']) => Promise<void>;

describe('order', () => {
  test('[entity-t1097] the schema of an outbox asks for its indexes at once on a store that takes that, so they settle together', async () => {
    const records = MemoryRecordStore.create('outbox-at-once').attach();
    await records.connect();
    const capabilities = { ...records.capabilities, hasConcurrentIndexes: true };
    vi.spyOn(records, 'capabilities', 'get').mockReturnValue(capabilities);
    const collection = records.collection('outbox_at_once');
    vi.spyOn(records, 'collection').mockReturnValue(collection);
    const asked: string[] = [];
    let running = 0;
    let most = 0;
    vi.spyOn(collection, 'ensureIndex').mockImplementation(async (index) => {
      asked.push(index.name);
      running++;
      most = Math.max(most, running);
      await Promise.resolve();
      running--;
    });
    await new EntityOutboxStore({
      outbox: 'at-once',
      store: 'outbox-at-once',
      collection: 'outbox_at_once',
      route: { target: 'fake', connection: 'main' },
    }).applySchema();
    assert.deepEqual(asked, [
      'ix_outbox_at_once_created_at_revision_seq',
      'ix_outbox_at_once_key_revision_seq',
    ]);
    assert.equal(most, 2);
  });

  test('[entity-t859] the revisions of a record go out in order when the pod of the first had a clock ahead', async () => {
    const now = Date.now();
    // Revision 1 came from a pod 2 seconds ahead: its createdAt is after revision 2 and after an
    // event of another record.
    await put(
      written('a-1', 'urn:skew:a', 1, now - 1000),
      written('a-2', 'urn:skew:a', 2, now - 3000),
      written('b-1', 'urn:skew:b', 1, now - 2000),
    );
    const { got, handlers } = collecting();
    const outbox = EntityOutbox.create().configure({ handlers, batchSize: 1 }).attach();
    await drainOutbox(outbox);
    testMatch.same(got, ['a-1', 'a-2', 'b-1']);
    testMatch.same(await outbox.stats(), { backlog: 0, parked: 0 });
  });

  test('[entity-t860] a lower revision another relay holds keeps the later ones of its record back, not other records', async () => {
    const now = Date.now();
    await put(
      {
        ...written('c-1', 'urn:skew:c', 1, now - 1000),
        claimedBy: 'another-relay',
        claimedUntil: new Date(now + 600_000).toISOString(),
      },
      written('c-2', 'urn:skew:c', 2, now - 3000),
      written('d-1', 'urn:skew:d', 1, now - 2000),
    );
    const { got, handlers } = collecting();
    const outbox = EntityOutbox.create().configure({ handlers }).attach();
    assert.equal(await outbox.runOnce(), 1);
    testMatch.same(got, ['d-1']);
    // The other relay died: its claim ends, and both of its record go, in order.
    await recordStores
      .get()
      .collection('leyyo_broker_outbox')
      .patch('c-1', { set: { claimedUntil: new Date(now - 1).toISOString() } });
    await drainOutbox(outbox);
    testMatch.same(got, ['d-1', 'c-1', 'c-2']);
  });

  test('[entity-t861] the events of writes in one millisecond go out by revision and seq; a failed one holds the later ones of its record, a parked one too', async () => {
    const invoices = repoOf(Invoice, { collection: 'invoices_order', ids: 'given' });
    await invoices.insert(
      { id: 'i-1', status: 'draft' },
      { events: [{ topic: 'velo.billing.invoice-drafted', data: { id: 'i-1' } }] },
    );
    await invoices.update('i-1', { status: 'sent' });
    await invoices.insert({ id: 'i-2', status: 'draft' });
    const got: string[] = [];
    let isPoisoned = true;
    const outbox = EntityOutbox.create()
      .configure({
        handlers: [
          {
            handle: (topic, data) => {
              const id = (data as { id: string }).id;
              if (isPoisoned && id === 'i-1' && topic.endsWith('record-created')) {
                return Promise.reject(new TypeError('poison'));
              }
              got.push(`${id} ${topic}`);
              return Promise.resolve();
            },
          },
        ],
        maxAttempts: 1,
      })
      .attach();
    await drainOutbox(outbox);
    // Parked at the first failure: the later events of i-1 wait behind it; i-2 goes.
    testMatch.same(got, ['i-2 test.entity-outbox.invoice.record-created']);
    testMatch.same(await outbox.stats(), { backlog: 2, parked: 1 });
    // An operator sends it again by removing its parkedAt.
    isPoisoned = false;
    const col = recordStores.get().collection('leyyo_broker_outbox');
    const [parked] = await col.find({
      where: [{ path: 'parkedAt', op: 'not-undefined' }],
      isConsistent: true,
    });
    assert.ok(parked !== undefined);
    await col.patch(parked.key, { unset: ['parkedAt'] });
    await drainOutbox(outbox);
    testMatch.same(got.slice(1), [
      'i-1 test.entity-outbox.invoice.record-created',
      'i-1 velo.billing.invoice-drafted',
      'i-1 test.entity-outbox.invoice.record-updated',
    ]);
  });
});

describe('targets', () => {
  test('[entity-t862] to a broker: keyed by the URN, the event id and the correlation id of the write as headers, its topic made first', async () => {
    const receipts = repoOf(Receipt, { collection: 'receipts', ids: 'given' });
    await asl.$test({}, async () => {
      asl.setCorrelationId('req-42');
      await receipts.insert({ id: 'b-1', status: 'draft' });
    });
    const [stored] = await recordStores
      .get()
      .collection('leyyo_broker_outbox')
      .find({ isConsistent: true });
    const event = stored?.value as unknown as OutboxEvent;
    const received: BrokerMessage<EntityEventData>[] = [];
    await broker.subscribe<EntityEventData>({
      topics: ['test.entity-outbox.receipt.record-created'],
      purpose: 'entity-outbox-broker',
      fromBeginning: true,
      handler: (m) => {
        received.push(m);
        return Promise.resolve();
      },
    });
    const outbox = EntityOutbox.create().configure({ broker: 'main' }).attach();
    assert.equal(await outbox.runOnce(), 1);
    await broker.drain();
    testMatch.like(received[0], {
      topic: 'test.entity-outbox.receipt.record-created',
      key: receipts.urn({ id: 'b-1', status: 'draft' }),
      dataVersion: 1,
      data: { entity: 'test.entity-outbox.Receipt', id: 'b-1' },
      headers: { 'correlation-id': 'req-42', [OUTBOX_EVENT_ID_HEADER]: event.id },
    });
  });

  test('[entity-t1015] to handlers: each gets the id of the event, the one a broker gets as the header, and the same one when the event is tried again', async () => {
    const vouchers = repoOf(Voucher, { collection: 'vouchers', ids: 'given' });
    await vouchers.insert({ id: 'v-1', status: 'draft' });
    const col = recordStores.get().collection('leyyo_broker_outbox');
    const [stored] = await col.find({ isConsistent: true });
    const event = stored?.value as unknown as OutboxEvent;
    const got: (string | undefined)[] = [];
    const first: OutboxHandler = {
      handle: (_topic, _data, meta) => {
        got.push(meta?.eventId);
        // The first try fails: the event is delivered again, under the same id.
        return got.length === 1 ? Promise.reject(new TypeError('once')) : Promise.resolve();
      },
    };
    // A handler written before the id was handed over: two parameters are still a handler.
    const seen: string[] = [];
    const second: OutboxHandler = {
      handle: (topic) => {
        seen.push(topic);
        return Promise.resolve();
      },
    };
    const outbox = EntityOutbox.create()
      .configure({ handlers: [first, second] })
      .attach();
    await drainOutbox(outbox);
    testMatch.same(got, [event.id]);
    // Its wait ended: the next round sends it again.
    assert.ok(stored !== undefined);
    await col.patch(stored.key, { unset: ['retryAt'] });
    await drainOutbox(outbox);
    testMatch.same(got, [event.id, event.id]);
    testMatch.same(seen, ['test.entity-outbox.voucher.record-created']);
    testMatch.same(await outbox.stats(), { backlog: 0, parked: 0 });

    // The same outbox row again, to a broker this time: its header is the id the handler got.
    outboxes.$testReset();
    outboxTargets.$testReset();
    await col.insert(stored.key, stored.value);
    const received: BrokerMessage<EntityEventData>[] = [];
    await broker.subscribe<EntityEventData>({
      topics: ['test.entity-outbox.voucher.record-created'],
      purpose: 'entity-outbox-event-id',
      fromBeginning: true,
      handler: (m) => {
        received.push(m);
        return Promise.resolve();
      },
    });
    assert.equal(await EntityOutbox.create().configure({ broker: 'main' }).attach().runOnce(), 1);
    await broker.drain();
    testMatch.same(
      received.map((m) => m.headers[OUTBOX_EVENT_ID_HEADER]),
      [got[0]],
    );
  });

  test('[entity-t1134] to handlers: one that fails holds none of the others back, and only it runs again', async () => {
    const got: string[] = [];
    let failures = 2;
    const outbox = EntityOutbox.create('relay-1')
      .configure({
        handlers: [
          {
            handle: () => {
              got.push('search');
              return failures-- > 0 ? Promise.reject(new TypeError('no index')) : Promise.resolve();
            },
          },
          {
            handle: () => {
              got.push('worker');
              return Promise.resolve();
            },
          },
        ],
      })
      .attach();
    await put(written('e-1', 'k-1', 1, Date.now()));
    for (let round = 0; round < 3; round++) {
      await drainOutbox(outbox);
      // Its wait ended: the next round sends it again.
      const col = recordStores.get().collection('leyyo_broker_outbox');
      if ((await col.get('e-1')) !== undefined) {
        await col.patch('e-1', { unset: ['retryAt'] });
      }
    }
    testMatch.same(got, ['search', 'worker', 'search', 'search']);
    testMatch.same(await outbox.stats(), { backlog: 0, parked: 0 });
  });

  /** One round; an unavailable target is thrown by some relays, which is no matter here. */
  const runQuietly = async (outbox: { runOnce(): Promise<number> }): Promise<void> => {
    await outbox.runOnce().catch(() => undefined);
    await testTool.settle(5);
  };

  /** An outbox whose first handler fails with what `failure` gives, beside a second one. */
  const beside = (
    failure: (topic: string) => Error | undefined,
    second: () => Promise<void> = () => Promise.resolve(),
  ): { outbox: ReturnType<EntityOutbox['attach']>; calls: string[] } => {
    const calls: string[] = [];
    const first = (topic: string): Promise<void> => {
      calls.push(topic);
      const error = failure(topic);
      return error === undefined ? Promise.resolve() : Promise.reject(error);
    };
    const outbox = EntityOutbox.create('relay-1')
      .configure({ handlers: [{ handle: first }, { handle: second }], maxAttempts: 2, retryMs: 1 })
      .attach();
    return { outbox, calls };
  };

  test('[entity-t1161] a handler that is unavailable counts as a try of its event and holds no other event back', async () => {
    const { outbox, calls } = beside(() => new ServiceUnavailableError('sms 503'));
    await put(written('e-1', 'k-1', 1, Date.now()), written('e-2', 'k-2', 1, Date.now()));
    for (let round = 0; round < 6; round++) {
      await outbox.runOnce();
      await testTool.settle(5);
    }
    // Two tries of each, then parked.
    assert.equal(calls.length, 4);
    testMatch.same(await outbox.stats(), { backlog: 0, parked: 2 });
  });

  test('[entity-t1162] all handlers unavailable for one connection, or a worker that stops, leave the events for later without a try', async () => {
    const down = (): Error => new StoreUnavailableError({ connection: 'main', driver: 'memory' });
    const all = beside(down, () => Promise.reject(down()));
    await put(written('e-1', 'k-1', 1, Date.now()), written('e-2', 'k-2', 1, Date.now()));
    for (let round = 0; round < 5; round++) {
      await runQuietly(all.outbox);
    }
    testMatch.same(await all.outbox.stats(), { backlog: 2, parked: 0 });
    outboxes.$testReset();
    outboxTargets.$testReset();
    const stopping = beside(() => new WorkerStoppedError({ entity: 'x' }));
    for (let round = 0; round < 5; round++) {
      await runQuietly(stopping.outbox);
    }
    testMatch.same(await stopping.outbox.stats(), { backlog: 2, parked: 0 });
  });

  test('[entity-t1165] an outage of every handler that acts on the topic holds the target, whatever stands beside it', async () => {
    let isUp = false;
    const got: string[] = [];
    const search = {
      handle: (_topic: string, _data: unknown, meta?: { readonly eventId: string }) => {
        if (!isUp) {
          return Promise.reject(new StoreUnavailableError({ connection: 'main', driver: 'es' }));
        }
        got.push(meta?.eventId ?? '');
        return Promise.resolve();
      },
    };
    const outbox = EntityOutbox.create('relay-1')
      .configure({
        handlers: [search, notifier, new EntityWorker(), new EntityLookupListener()],
        maxAttempts: 2,
        retryMs: 1,
      })
      .attach();
    const topic = 'test.outbox.Unrelated.record-removed';
    await put({ ...written('e-1', 'k-1', 1, Date.now()), topic });
    for (let round = 0; round < 5; round++) {
      await runQuietly(outbox);
    }
    testMatch.same(await outbox.stats(), { backlog: 1, parked: 0 });
    isUp = true;
    await drainOutbox(outbox);
    testMatch.same(got, ['e-1']);
  });

  test('[entity-t1166] the handlers of the package say which topics they act on', () => {
    const removed = 'test.outbox.Unrelated.record-removed';
    const written = ENTITY_TOPICS.recordWritten;
    assert.equal(notifier.handles(removed), false);
    assert.equal(notifier.handles(NOTIFICATION_TOPIC), true);
    assert.equal(new EntityWorker().handles(removed), false);
    assert.equal(new EntityWorker().handles(ENTITY_TOPICS.schemaOutdated), true);
    assert.equal(new EntitySearchFeeder().handles(NOTIFICATION_TOPIC), false);
    assert.equal(new EntitySearchFeeder().handles(written), true);
    assert.equal(new EntityLookupListener().handles(written), false);
  });

  test('[entity-t1135] a claim passes a long tail behind a parked event and reaches the other records', async () => {
    const at = Date.now() - 100_000;
    const col = recordStores.get().collection('leyyo_broker_outbox');
    const parked = written('p-0', 'stuck', 1, at);
    await col.insert('p-0', { ...parked, parkedAt: new Date(at).toISOString() });
    await put(
      ...Array.from({ length: 300 }, (_, i) =>
        written(`p-${String(i + 1)}`, 'stuck', i + 2, at + i),
      ),
      written('free-1', 'free', 1, at + 5000),
      written('free-2', 'free', 2, at + 5001),
    );
    const store = new EntityOutboxStore({
      outbox: 'tail',
      collection: 'leyyo_broker_outbox',
      route: { target: 'fake', connection: 'main' },
    });
    testMatch.same(
      (await store.claim('relay-1', 10, 60_000)).map((r) => r.id),
      ['free-1', 'free-2'],
    );
  });

  test('[entity-t1147] unpark makes parked events due again, uncounted, all, by id or by target; the events behind them go too', async () => {
    const at = Date.now() - 10_000;
    await put(
      written('u-1', 'one', 1, at),
      written('u-2', 'one', 2, at + 1),
      written('u-3', 'two', 1, at + 2),
    );
    const store = new EntityOutboxStore({
      outbox: 'unpark',
      collection: 'leyyo_broker_outbox',
      route: { target: 'entity:unpark', connection: 'main' },
    });
    await store.write(undefined, [
      {
        id: 'u-4',
        target: 'http',
        connection: 'main',
        destination: 'x',
        payload: '{}',
        orderKey: undefined,
        correlationId: undefined,
      },
    ]);
    const [first, behind, ...others] = await store.claim('relay-1', 10, 60_000);
    assert.ok(first !== undefined && behind !== undefined);
    testMatch.same([first.id, behind.id], ['u-1', 'u-2']);
    // The relay gives the later event of a failed one back.
    await store.release(behind.id, 'relay-1');
    for (const row of [first, ...others]) {
      await store.fail(row.id, 'relay-1', { attempts: 5, name: 'TypeError' });
    }
    testMatch.same(await store.stats(), { backlog: 1, parked: 3 });
    assert.equal(await store.unpark({ ids: [] }), 0);
    assert.equal(await store.unpark({ ids: ['u-3', 'u-1'], target: 'http' }), 0);
    assert.equal(await store.unpark({ target: 'http' }), 1);
    assert.equal(await store.unpark({ ids: ['u-1', 'u-2'] }), 1);
    testMatch.same(
      (await store.claim('relay-2', 10, 60_000)).map((r) => [r.id, r.attempts]),
      [
        ['u-1', 0],
        ['u-2', 0],
        ['u-4', 0],
      ],
    );
    assert.equal(await store.unpark({}), 1);
    testMatch.same(await store.stats(), { backlog: 4, parked: 0 });
  });

  test('[entity-t1154] a claim leaves out the events of closed targets before its limit, and what waits behind them', async () => {
    const at = Date.now() - 100_000;
    const store = new EntityOutboxStore({
      outbox: 'closed',
      collection: 'leyyo_broker_outbox',
      route: { target: 'entity:closed', connection: 'main' },
    });
    const to = (id: string, target: string, connection: string, orderKey?: string) => ({
      id,
      target,
      connection,
      destination: 'x',
      payload: '{}',
      orderKey,
      correlationId: undefined,
    });
    const claimed = async (closed: readonly EntityOutboxRoute[], limit = 2): Promise<string[]> => {
      const rows = await store.claim('relay-1', limit, 60_000, closed);
      for (const row of rows) {
        await store.release(row.id, 'relay-1');
      }
      return rows.map((r) => r.id);
    };
    const http = { target: 'http', connection: 'main' };
    const own = { target: 'entity:closed', connection: 'main' };
    // More than the pages of a claim are for the closed target.
    await store.write(
      undefined,
      Array.from({ length: 60 }, (_v, index) => to(`d-${String(index)}`, 'http', 'main')),
    );
    await store.write(undefined, [
      to('held', 'http', 'main', 'k1'),
      to('behind', 'mail', 'main', 'k1'),
      to('other-connection', 'http', 'eu'),
      to('other-target', 'mail', 'main', 'k2'),
    ]);
    const find = vi.spyOn(StoreCollection.prototype, 'find');
    onTestFinished(() => {
      find.mockRestore();
    });
    testMatch.same(await claimed([http]), ['other-connection', 'other-target']);
    // Left out by the query: no page of the backlog is read.
    const pages = await Promise.all(
      find.mock.results.map((r) => r.value as Promise<readonly StoreRecord[]>),
    );
    assert.ok(!pages.flat().some((r) => String(r.value['id']).startsWith('d-')));
    // The events of the repositories go to the route of the outbox, which their record does not name.
    await put(written('r-1', 'k3', 1, at), written('r-2', 'k3', 2, at + 1));
    testMatch.same(await claimed([http], 3), ['r-1', 'r-2', 'other-connection']);
    testMatch.same(await claimed([own, http], 9), ['other-connection', 'other-target']);
    testMatch.same(await claimed([own], 1), ['d-0']);
    assert.equal((await claimed([], 100)).length, 66);
  });

  test('[entity-t863] an outbox names a broker or handlers, one of them, and is configured once before it attaches', () => {
    const codeOf = (work: () => unknown): string | undefined => {
      try {
        work();
      } catch (e) {
        return e instanceof DeveloperError ? e.code : 'other';
      }
      return undefined;
    };
    assert.equal(
      codeOf(() => EntityOutbox.create().configure({ broker: 'main', handlers: [] })),
      'leyyo.entity.outbox.invalid-target',
    );
    assert.equal(
      codeOf(() => EntityOutbox.create().configure({})),
      'leyyo.entity.outbox.invalid-target',
    );
    assert.equal(
      codeOf(() => EntityOutbox.create().attach()),
      'leyyo.entity.outbox.not-configured',
    );
    const setup = EntityOutbox.create('second').configure({ handlers: [] });
    assert.equal(
      codeOf(() => setup.configure({ handlers: [] })),
      'leyyo.entity.outbox.configured',
    );
    const outbox = setup.attach();
    assert.equal(outbox.name, 'second');
    assert.equal(outbox.storeName, 'entity:main/leyyo_broker_outbox');
    assert.ok(outboxTargets.has('entity:second'));
  });

  test('[entity-t864] a message written through the outbox goes with the commit of a record store transaction, never with a rollback; another transaction is refused', async () => {
    const sent: string[] = [];
    outboxTargets.define('fake', {
      send: (m) => {
        sent.push(m.destination);
        return Promise.resolve();
      },
    });
    const outbox = EntityOutbox.create().configure({ handlers: [] }).attach();
    const store = recordStores.get();
    await store.transaction((tx) => outbox.in(tx).send('fake', 'committed', { a: 1 }));
    await assert.rejects(
      store.transaction(async (tx) => {
        await outbox.in(tx).send('fake', 'rolled-back', { a: 2 });
        throw new TypeError('rollback');
      }),
      TypeError,
    );
    const error = await testTool.rejectionOf(outbox.in({}).send('fake', 'foreign', {}));
    assert.equal((error as DeveloperError).code, 'leyyo.entity.outbox.invalid-transaction');
    await drainOutbox(outbox);
    testMatch.same(sent, ['committed']);
  });
});
