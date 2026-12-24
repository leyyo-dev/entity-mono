import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { asl, DeveloperError, Field, testResets } from '@leyyo/core';
import { brokers, type BrokerMessage } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { outboxes, outboxTargets, OUTBOX_EVENT_ID_HEADER } from '@leyyo/outbox';
import { outboxStoreSuite } from '@leyyo/outbox-testing/suite';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entities,
  entityContext,
  repositories,
  type EntityEventData,
  type OutboxEvent,
  type OutboxHandler,
} from '@leyyo/entity';
import { EntityOutbox, EntityOutboxStore } from '@leyyo/entity/outbox';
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
  const col = recordStores.get().collection('outbox');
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
  const col = recordStores.get().collection('outbox');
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
      .collection('outbox')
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
    const col = recordStores.get().collection('outbox');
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
    const [stored] = await recordStores.get().collection('outbox').find({ isConsistent: true });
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
    const col = recordStores.get().collection('outbox');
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
    assert.equal(outbox.storeName, 'entity:main/outbox');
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
