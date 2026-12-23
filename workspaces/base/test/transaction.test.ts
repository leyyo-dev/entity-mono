import { afterAll, beforeAll, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { AsyncResource } from 'node:async_hooks';
import { Field, type DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import {
  Entity,
  entities,
  entityContext,
  entityNames,
  entitySchema,
  Filterable,
  InHistory,
  RecordNotFoundError,
  Relation,
  Repo,
  repositories,
  Unique,
  UniqueConflictError,
  type EntityEvent,
  type EntityEventData,
  type OutboxEvent,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';

const ORDER = 'test.tx.Order';

@Entity(ORDER, { mode: 'current' })
class Order {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Unique()
  @Field('leyyo.core.PlainText | undefined')
  code?: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  @InHistory()
  status!: string;
  @Field('number')
  @InHistory()
  total!: number;
}

@Entity('test.tx.OrderLine', { mode: 'historical' })
class OrderLine {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Order)
  order!: { id: string };
  @Field('leyyo.core.PlainText')
  sku!: string;
}

@Entity('test.tx.Note')
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  text!: string;
}

/** The `after*` hooks the order repository heard, as `<hook>:<id>`. */
const heard: string[] = [];

class OrderRepo extends Repo<Order> {
  constructor() {
    super(Order, { collection: 'orders', cache: 'main', ids: 'given' });
  }

  protected override afterInsert(order: Order): void {
    heard.push(`afterInsert:${order.id}`);
  }

  protected override afterUpdate(order: Order): void {
    heard.push(`afterUpdate:${order.id}`);
  }
}

let orders: OrderRepo;
let lines: Repo<OrderLine>;
let notes: Repo<Note>;
let sequence = 0;
const nextId = (prefix: string): string => `${prefix}-${String(++sequence)}`;

/**
 * The lifecycle events of the orders waiting in the outbox, as `<event>:<id>`, oldest first. The
 * events of one transaction may share their millisecond, and a store ends such a tie by the key
 * of the event, which is random (record 0.1.19; a database never promised an order there): the
 * events of a record follow their revision and their place in the write, as the relay sends them,
 * and the records of one millisecond follow their ids, which the tests number.
 */
async function orderEvents(): Promise<string[]> {
  const records = await recordStores.get().collection('outbox').find({ isConsistent: true });
  const idOf = (e: OutboxEvent): string => (e.data as EntityEventData).id;
  const events: EntityEvent[] = ['record-created', 'record-updated'];
  return records
    .map((r) => r.value as unknown as OutboxEvent)
    .sort(
      (x, y) =>
        x.createdAt.localeCompare(y.createdAt) ||
        idOf(x).localeCompare(idOf(y), 'en', { numeric: true }) ||
        x.revision - y.revision ||
        x.seq - y.seq,
    )
    .flatMap((e) =>
      events
        .filter((name) => e.topic === entityNames.eventTopic(ORDER, name))
        .map((name) => `${name}:${(e.data as EntityEventData).id}`),
    );
}

async function clearOutbox(): Promise<void> {
  const col = recordStores.get().collection('outbox');
  for (const r of await col.find({ isConsistent: true })) {
    await col.remove(r.key);
  }
}

beforeAll(async () => {
  // A reader of the lifecycle events, as an application attaches one: without it no write
  // leaves one (prd.11).
  entities.hook({ lifecycle: {} });
  await MemoryRecordStore.create().attach().connect();
  await MemoryRecordStore.create('other').attach().connect();
  await CacheMemory.create('main').configure({ prefix: 'tx' }).attach().connect();
  entityContext.use({ client: () => 'velo-web', user: () => 'defne-yildirim' });
  orders = new OrderRepo();
  lines = repoOf<OrderLine>(OrderLine, { collection: 'order_lines', ids: 'given' });
  notes = repoOf<Note>(Note, { collection: 'notes', store: 'other', ids: 'given' });
  // The unique indexes of the memory store, which it checks when a transaction commits.
  await entitySchema.apply();
});

beforeEach(async () => {
  heard.length = 0;
  await clearOutbox();
});

afterAll(() => {
  entities.$testReset();
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('repositories.transaction', () => {
  test('[entity-t989] the writes of several records commit together, each with its events; the work returns its value', async () => {
    const [a, b] = [nextId('o'), nextId('o')];
    const result = await repositories.transaction(async (tx) => {
      assert.equal(tx.store, 'main');
      await tx.of(Order).insert({ id: a, status: 'open', total: 10 });
      await orders.insert({ id: b, status: 'open', total: 20 });
      // Nothing is committed while the work runs: no record, no event.
      assert.equal(await recordStores.get().collection('orders').get(a), undefined);
      testMatch.same(await orderEvents(), []);
      return 'done';
    });
    assert.equal(result, 'done');
    assert.equal((await orders.get(a)).total, 10);
    assert.equal((await orders.get(b)).total, 20);
    testMatch.same(await orderEvents(), [`record-created:${a}`, `record-created:${b}`]);
  });

  test('[entity-t990] after a failed second write the first does not stay, nor its event (its history entry), nor its unique key', async () => {
    const [a, kept] = [nextId('o'), nextId('o')];
    await orders.insert({ id: kept, status: 'open', total: 1200 });
    await clearOutbox();
    const error = await testTool.rejectionOf(
      repositories.transaction(async () => {
        await orders.update(kept, { total: 0 });
        await orders.insert({ id: a, code: 'SWAP', status: 'open', total: 5 });
        await orders.update('missing', { total: 1 });
      }),
    );
    assert.ok(error instanceof RecordNotFoundError);
    assert.equal((await orders.get(kept)).total, 1200);
    assert.equal(await orders.find(a), undefined);
    testMatch.same(await orderEvents(), []);
    // The code is free again: its key did not stay.
    await orders.insert({ id: a, code: 'SWAP', status: 'open', total: 5 });
  });

  test('[entity-t991] the after hooks run once the transaction committed, in the order of the writes, and never after a rollback', async () => {
    const [a, b] = [nextId('o'), nextId('o')];
    await repositories.transaction(async () => {
      await orders.insert({ id: a, status: 'open', total: 1 });
      await orders.update(a, { total: 2 });
      testMatch.same(heard, []);
    });
    testMatch.same(heard, [`afterInsert:${a}`, `afterUpdate:${a}`]);
    heard.length = 0;
    await testTool.rejectionOf(
      repositories.transaction(async () => {
        await orders.insert({ id: b, status: 'open', total: 1 });
        await orders.update('missing', { total: 1 });
      }),
    );
    testMatch.same(heard, []);
  });

  test('[entity-t992] a record written in the transaction is read by its id as written there: a second write of it and a relation to it work', async () => {
    const [a, line] = [nextId('o'), nextId('l')];
    await repositories.transaction(async () => {
      await orders.insert({ id: a, status: 'open', total: 1 });
      assert.equal((await orders.get(a)).total, 1);
      await orders.update(a, { total: 2 });
      assert.equal((await orders.get(a)).total, 2);
      // The relation finds its target, which is not committed yet.
      await lines.insert({ id: line, order: { id: a }, sku: 'A-1' });
    });
    assert.equal((await orders.get(a)).total, 2);
    testMatch.like(await lines.get(line), { order: { id: a } });
    testMatch.same(await orderEvents(), [`record-created:${a}`, `record-updated:${a}`]);
  });

  test('[entity-t993] a write the store refused ends the transaction though the work catches it; one refused before it wrote does not', async () => {
    const [a, taken, b] = [nextId('o'), nextId('o'), nextId('o')];
    await orders.insert({ id: taken, status: 'open', total: 1 });
    const error = await testTool.rejectionOf(
      repositories.transaction(async () => {
        await orders.insert({ id: a, status: 'open', total: 1 });
        // The id is taken: the store refuses the insert inside the transaction.
        await orders.insert({ id: taken, status: 'open', total: 2 }).catch(() => undefined);
        return 'went on';
      }),
    );
    assert.ok(error instanceof UniqueConflictError);
    assert.equal(error.params['field'], 'id');
    assert.equal(await orders.find(a), undefined);
    // A record that is not there is refused before anything is written: the work may go on.
    await repositories.transaction(async () => {
      await orders.insert({ id: b, status: 'open', total: 1 });
      await orders.update('missing', { total: 1 }).catch(() => undefined);
    });
    assert.equal((await orders.get(b)).total, 1);
  });

  test('[entity-t994] a unique value taken inside the transaction is the conflict of its field and rolls everything back', async () => {
    const [a, b] = [nextId('o'), nextId('o')];
    const error = await testTool.rejectionOf(
      repositories.transaction(async () => {
        await orders.insert({ id: a, code: 'TWICE', status: 'open', total: 1 });
        await orders.insert({ id: b, code: 'TWICE', status: 'open', total: 2 });
      }),
    );
    assert.ok(error instanceof UniqueConflictError);
    assert.equal(error.params['field'], 'code');
    assert.equal(await orders.find(a), undefined);
    assert.equal(await orders.find(b), undefined);
  });

  test('[entity-t995] a write of a repository of another store is refused, and nothing of the transaction stays', async () => {
    const [a, n] = [nextId('o'), nextId('n')];
    const error = await testTool.rejectionOf(
      repositories.transaction(async () => {
        await orders.insert({ id: a, status: 'open', total: 1 });
        await notes.insert({ id: n, text: 'never' });
      }),
    );
    assert.equal((error as DeveloperError).code, 'leyyo.entity.transaction.other-store');
    testMatch.like((error as DeveloperError).params, {
      entity: 'test.tx.Note',
      store: 'other',
      transaction: 'main',
    });
    assert.equal(await orders.find(a), undefined);
    assert.equal(await notes.find(n), undefined);
    // On its own store the same repository writes in a transaction.
    await repositories.transaction(() => notes.insert({ id: n, text: 'now' }), { store: 'other' });
    assert.equal((await notes.get(n)).text, 'now');
  });

  test('[entity-t996] a store without transactions is refused before the work runs', async () => {
    const store = MemoryRecordStore.create('plain').attach();
    Object.defineProperty(store, 'capabilities', {
      get: () => ({ hasUniqueIndexes: true, hasTransactions: false }),
    });
    let hasRun = false;
    const error = await testTool.rejectionOf(
      repositories.transaction(
        () => {
          hasRun = true;
          return Promise.resolve();
        },
        { store: 'plain' },
      ),
    );
    assert.equal((error as DeveloperError).code, 'leyyo.entity.transaction.no-transactions');
    assert.equal(hasRun, false);
  });

  test('[entity-t997] a write that joins after the transaction ended is refused', async () => {
    const a = nextId('o');
    let late: (() => Promise<unknown>) | undefined;
    await repositories.transaction(() => {
      // Kept with the context of the transaction, called after its end.
      late = AsyncResource.bind(() => orders.insert({ id: a, status: 'open', total: 1 }));
      return Promise.resolve();
    });
    const error = await testTool.rejectionOf(late?.() ?? Promise.resolve());
    assert.equal((error as DeveloperError).code, 'leyyo.entity.transaction.ended');
    assert.equal(await orders.find(a), undefined);
  });

  test('[entity-t998] a transaction inside another joins it: an error after it rolls back its writes too', async () => {
    const [a, b] = [nextId('o'), nextId('o')];
    await testTool.rejectionOf(
      repositories.transaction(async () => {
        await repositories.transaction(() => orders.insert({ id: a, status: 'open', total: 1 }));
        await orders.insert({ id: b, status: 'open', total: 1 });
        await orders.update('missing', { total: 1 });
      }),
    );
    assert.equal(await orders.find(a), undefined);
    assert.equal(await orders.find(b), undefined);
    const error = await testTool.rejectionOf(
      repositories.transaction(() =>
        repositories.transaction(() => Promise.resolve(), { store: 'other' }),
      ),
    );
    assert.equal((error as DeveloperError).code, 'leyyo.entity.transaction.other-store');
  });

  test('[entity-t999] the caches learn a write at the commit: a rolled back change leaves the cached record, a committed one replaces it', async () => {
    const a = nextId('o');
    await orders.insert({ id: a, status: 'open', total: 1 });
    assert.equal((await orders.get(a)).total, 1);
    await testTool.rejectionOf(
      repositories.transaction(async () => {
        await orders.update(a, { total: 2 });
        await orders.update('missing', { total: 1 });
      }),
    );
    assert.equal((await orders.get(a)).total, 1);
    await repositories.transaction(() => orders.update(a, { total: 3 }));
    assert.equal((await orders.get(a)).total, 3);
  });
});

describe('repo.updateMany', () => {
  test('[entity-t1000] changes every record the filter matches, each with an event and a revision of its own; the others stay', async () => {
    const [a, b, c] = [nextId('m'), nextId('m'), nextId('m')];
    await orders.insert({ id: a, status: 'sale', total: 100 });
    await orders.insert({ id: b, status: 'sale', total: 200 });
    await orders.insert({ id: c, status: 'kept', total: 300 });
    await clearOutbox();
    heard.length = 0;
    const count = await orders.updateMany(
      { where: [{ name: 'status', op: 'eq', values: ['sale'] }] },
      { status: 'discounted' },
      { batchSize: 1 },
    );
    assert.equal(count, 2);
    assert.equal((await orders.get(a)).status, 'discounted');
    assert.equal((await orders.get(b)).status, 'discounted');
    assert.equal((await orders.get(c)).status, 'kept');
    testMatch.same((await orderEvents()).sort(), [`record-updated:${a}`, `record-updated:${b}`]);
    testMatch.same([...heard].sort(), [`afterUpdate:${a}`, `afterUpdate:${b}`]);
  });

  test('[entity-t1001] a filter without a search text and conditions is refused; a filter is checked like the filter of a list', async () => {
    const error = await testTool.rejectionOf(orders.updateMany({}, { status: 'gone' }));
    assert.equal((error as DeveloperError).code, 'leyyo.entity.update-many.no-filter');
    const unlisted = await testTool.rejectionOf(
      orders.updateMany({ where: [{ name: 'total', op: 'gt', values: [0] }] }, { status: 'x' }),
    );
    assert.equal((unlisted as Error).name, 'FilterFieldError');
  });

  test('[entity-t1002] a failure ends the job and what was written stays; inside a transaction all the updates roll back with it', async () => {
    const [a, b] = [nextId('u'), nextId('u')];
    await orders.insert({ id: a, status: 'batch', total: 1 });
    await orders.insert({ id: b, status: 'batch', total: 2 });
    await clearOutbox();
    const filter = { where: [{ name: 'status', op: 'eq' as const, values: ['batch'] }] };
    // The same unique code for both: the second update is a conflict.
    const inside = await testTool.rejectionOf(
      repositories.transaction(() => orders.updateMany(filter, { code: 'ONE' })),
    );
    assert.ok(inside instanceof UniqueConflictError);
    assert.equal((await orders.get(a)).code, undefined);
    assert.equal((await orders.get(b)).code, undefined);
    testMatch.same(await orderEvents(), []);
    const outside = await testTool.rejectionOf(orders.updateMany(filter, { code: 'ONE' }));
    assert.ok(outside instanceof UniqueConflictError);
    const coded = [(await orders.get(a)).code, (await orders.get(b)).code];
    testMatch.same(coded.filter((c) => c === 'ONE').length, 1);
    assert.equal((await orderEvents()).length, 1);
  });

  test('[entity-t1003] inside a transaction every update commits with the other writes, one event per record', async () => {
    const [a, b, extra] = [nextId('t'), nextId('t'), nextId('t')];
    await orders.insert({ id: a, status: 'tx-batch', total: 1 });
    await orders.insert({ id: b, status: 'tx-batch', total: 2 });
    await clearOutbox();
    const count = await repositories.transaction(async () => {
      await orders.insert({ id: extra, status: 'new', total: 0 });
      return orders.updateMany(
        { where: [{ name: 'status', op: 'eq', values: ['tx-batch'] }] },
        { total: 9 },
      );
    });
    assert.equal(count, 2);
    assert.equal((await orders.get(a)).total, 9);
    assert.equal((await orders.get(b)).total, 9);
    testMatch.same((await orderEvents()).sort(), [
      `record-created:${extra}`,
      `record-updated:${a}`,
      `record-updated:${b}`,
    ]);
  });
});
