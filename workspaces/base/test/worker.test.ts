import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  backgroundWork,
  Field,
  hub,
  isolateBackgroundWorkHost,
  nodeBackgroundWorkHost,
  settings,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { brokerHubTopics, brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache, CacheUnavailableError } from '@leyyo/cache';
import type { Repo } from '@leyyo/entity';
import {
  Entity,
  entityContext,
  entityMeta,
  entityNames,
  EntityWorker,
  Enum,
  RecordBehindError,
  Relation,
  repositories,
  Unique,
  type EntityDocument,
  BulkStalledError,
  TrashSettings,
  WorkerStoppedError,
} from '@leyyo/entity';
import {
  RecordStore,
  recordStores,
  StoreChangedError,
  StoreCollection,
  type StoreTransaction,
} from '@leyyo/record';
import { applySchema, openStores, useStoreRun } from './stores.ts';
import { repoOf, drainOutbox } from '@leyyo/entity/testing';
import { EntityOutbox } from '@leyyo/entity/outbox';
import type { Outbox } from '@leyyo/outbox';

/**
 * Makes the replaces of the records the test picks fail as if another write came first, on both
 * paths a repository writes by: the collection's own `replace` (a store without transactions) and
 * `tx.replace` in a transaction (a store with them, as PostgreSQL). Returns the restore.
 */
function conflictOn(isConflicted: (collection: StoreCollection) => boolean): () => void {
  const changed = (c: StoreCollection): Promise<never> =>
    Promise.reject(new StoreChangedError({ key: 'k', collection: c.name }));
  const { value: replace } = Object.getOwnPropertyDescriptor(
    StoreCollection.prototype,
    'replace',
  ) as {
    value: StoreCollection['replace'];
  };
  const own = vi.spyOn(StoreCollection.prototype, 'replace').mockImplementation(function (
    this: StoreCollection,
    ...args
  ) {
    return isConflicted(this) ? changed(this) : replace.apply(this, args);
  });
  const { value: transaction } = Object.getOwnPropertyDescriptor(
    RecordStore.prototype,
    'transaction',
  ) as {
    value: RecordStore['transaction'];
  };
  const inTx = vi.spyOn(RecordStore.prototype, 'transaction').mockImplementation(function <T>(
    this: RecordStore,
    work: (tx: StoreTransaction) => Promise<T>,
  ) {
    return transaction.call(this, (tx: StoreTransaction) => {
      const txReplace = tx.replace.bind(tx);
      (tx as { replace: StoreTransaction['replace'] }).replace = (c, record, value) =>
        isConflicted(c) ? changed(c) : txReplace(c, record, value);
      return work(tx);
    });
  });
  return () => {
    own.mockRestore();
    inTx.mockRestore();
  };
}

// leyyo-define:literal
const RegionItems = ['europe', 'asia'] as const;

@Entity('test.worker.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Enum(RegionItems, { inRef: true })
  region!: { id: string };
}

@Entity('test.worker.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Country, { inRef: true })
  country!: { id: string };
}

@Entity('test.worker.Product', { isolation: ['tenant'], mode: 'current' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Brand, { onDelete: 'mark' })
  brand!: { id: string };
}

@Entity('test.worker.Order', { isolation: ['tenant'], mode: 'current' })
class Order {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.worker.OrderLine', { isolation: ['tenant'], mode: 'current' })
class OrderLine {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  code!: string;
  @Field('object')
  @Relation(() => Order, { onDelete: 'cascade' })
  order!: { id: string };
}

@Entity('test.worker.Shop', { isolation: ['tenant'], mode: 'current' })
class Shop {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object[]')
  @Relation(() => Country, { isMany: true, inRef: true, onDelete: 'mark' })
  countries!: { id: string }[];
}

@Entity('test.worker.Mall', { isolation: ['tenant'], mode: 'current' })
class Mall {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object[]')
  @Relation(() => Shop, { isMany: true })
  shops!: { id: string }[];
}

// A source reached only through a historical hop, with the default onDelete (keep).
@Entity('test.worker.Supplier', { mode: 'current' })
class Supplier {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.worker.Invoice', { mode: 'historical' })
class Invoice {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Supplier)
  supplier!: { id: string };
}

const repo = (cls: new () => object, collection: string, ids?: 'given'): Repo =>
  repoOf(cls, { collection, cache: 'main', ...(ids === undefined ? {} : { ids }) });

let tenant = 't1';
let countries: Repo;
let brands: Repo;
let products: Repo;
let orders: Repo;
let lines: Repo;
let relay: Outbox;
let shops: Repo;
let malls: Repo;

/** Publishes what waits in the outbox and lets the worker handle it, until nothing is left. */
async function settle(broker: BrokerMemory): Promise<void> {
  await drainOutbox(relay, () => broker.drain());
}

let broker: BrokerMemory;
let closeStores: () => Promise<void>;
let worker: EntityWorker;

useStoreRun();

beforeAll(async () => {
  closeStores = await openStores(
    [
      'countries',
      'brands',
      'products',
      'orders',
      'order_lines',
      'shops',
      'malls',
      'leyyo_broker_outbox',
    ],
    'worker',
  );
  broker = BrokerMemory.create().configure({}).attach();
  await broker.connect();
  entityContext.use({ user: () => 'u-1', isolation: { tenant: () => tenant } });
  countries = repo(Country, 'countries', 'given');
  brands = repo(Brand, 'brands');
  products = repo(Product, 'products');
  orders = repo(Order, 'orders');
  lines = repo(OrderLine, 'order_lines');
  shops = repo(Shop, 'shops');
  malls = repo(Mall, 'malls');
  await applySchema();
  relay = EntityOutbox.create('relay-1').configure({ broker }).attach();
  hub.useTopics(brokerHubTopics(broker));
  await hub.start();
  worker = new EntityWorker({ batchSize: 2 });
  await worker.start();
}, 180_000);

afterAll(async () => {
  await worker.stop();
  await hub.stop();
  hub.$testReset();
  await closeStores();
  recordStores.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('propagation', () => {
  test('[entity-t411] a changed ref reaches every owner that follows it, in every tenant', async () => {
    await countries.insert({ id: 'TR', region: { id: 'europe' } });
    const made: EntityDocument[] = [];
    for (const t of ['t1', 't2']) {
      tenant = t;
      const brand = await brands.insert({ country: { id: 'TR' } });
      for (let i = 0; i < 3; i++) {
        made.push(await products.insert({ brand: { id: brand['id'] } }));
      }
    }
    await countries.update('TR', { region: { id: 'asia' } });
    await settle(broker);

    for (const t of ['t1', 't2']) {
      tenant = t;
      const mine = made.filter((p) => (p['tenant'] as { id: string }).id === t);
      for (const p of mine) {
        const now = await products.get(p['id'] as string);
        testMatch.like(now['brand'], { country: { id: 'TR', region: { id: 'asia' } } });
        assert.equal(now._revision, (p['_revision'] as number) + 1);
        assert.equal(now.updatedAt, p['updatedAt']);
      }
      const brand = await brands.get((mine[0]?.['brand'] as { id: string }).id);
      testMatch.same(brand['country'], { id: 'TR', region: { id: 'asia' } });
    }
  });
});

describe('mark', () => {
  test('[entity-t412] a trashed source marks its owners', async () => {
    tenant = 't1';
    const brand = await brands.insert({ country: { id: 'TR' } });
    const product = await products.insert({ brand: { id: brand['id'] } });
    const trashId = await brands.trash(brand['id'] as string);
    await settle(broker);
    testMatch.like((await products.get(product['id'] as string))['brand'], {
      id: brand['id'],
      _trashId: trashId,
    });
  });
});

describe('cascade', () => {
  test('[entity-t588] a delete event without the isolation of its entity reaches no owner of any tenant', async () => {
    tenant = 't1';
    const order = await orders.insert({});
    const line = await lines.insert({ code: 'L-iso', order: { id: order['id'] } });
    await worker.handle(entityNames.eventTopic('test.worker.Order', 'record-removed'), {
      entity: 'test.worker.Order',
      id: order['id'] as string,
      revision: 1,
      at: new Date().toISOString(),
      by: {},
      isSystem: true,
    });
    testMatch.like(await lines.find(line['id'] as string), { code: 'L-iso' });
  });

  test('[entity-t413] the lines follow their order to the trash and away', async () => {
    tenant = 't1';
    const order = await orders.insert({});
    const made: EntityDocument[] = [];
    for (let i = 0; i < 5; i++) {
      made.push(await lines.insert({ code: `L-${String(i)}`, order: { id: order['id'] } }));
    }
    const ids = made.map((l) => l['id'] as string);

    const trashId = await orders.trash(order['id'] as string);
    await settle(broker);
    testMatch.same(
      await lines.getMany(ids),
      ids.map(() => undefined),
    );
    // Marked with the trash id of their order, each still stored.
    for (const id of ids) {
      testMatch.like(await lines.stateIn({ tenant: 't1' }, id), { trashId });
    }
    // Their unique values are free while they are in the trash.
    const other = await orders.insert({});
    const taken = await lines.insert({ code: 'L-0', order: { id: other['id'] } });

    await orders.remove(order['id'] as string);
    await settle(broker);
    for (const id of ids) {
      assert.equal(await lines.stateIn({ tenant: 't1' }, id), undefined);
    }
    // The line of another order stays.
    testMatch.like(await lines.find(taken['id'] as string), { code: 'L-0' });
    await lines.remove(taken['id'] as string);
  });
});

describe('lists', () => {
  test('[entity-t414] a changed ref reaches its elements in lists, two lists deep; the others stay', async () => {
    tenant = 't1';
    await countries.insert({ id: 'DE', region: { id: 'europe' } });
    await countries.insert({ id: 'FR', region: { id: 'europe' } });
    const shop = await shops.insert({ countries: [{ id: 'FR' }, { id: 'DE' }] });
    const mall = await malls.insert({ shops: [{ id: shop['id'] }] });
    await countries.update('DE', { region: { id: 'asia' } });
    await settle(broker);

    testMatch.same((await shops.get(shop['id'] as string))['countries'], [
      { id: 'FR', region: { id: 'europe' } },
      { id: 'DE', region: { id: 'asia' } },
    ]);
    testMatch.same((await malls.get(mall['id'] as string))['shops'], [
      {
        id: shop['id'],
        countries: [
          { id: 'FR', region: { id: 'europe' } },
          { id: 'DE', region: { id: 'asia' } },
        ],
      },
    ]);
  });

  test('[entity-t415] a trashed source marks only its own element of a list', async () => {
    tenant = 't1';
    await countries.insert({ id: 'IT', region: { id: 'europe' } });
    const shop = await shops.insert({ countries: [{ id: 'IT' }, { id: 'DE' }] });
    const trashId = await countries.trash('IT');
    await settle(broker);
    testMatch.same((await shops.get(shop['id'] as string))['countries'], [
      { id: 'IT', region: { id: 'europe' }, _trashId: trashId },
      { id: 'DE', region: { id: 'asia' } },
    ]);
  });

  test('[entity-t416] an owner of a list ref written meanwhile is read again and refreshed', async () => {
    tenant = 't1';
    const shop = await shops.insert({ countries: [{ id: 'FR' }] });
    const mall = await malls.insert({ shops: [{ id: shop['id'] }] });
    // A concurrent write of the mall: its first write (a replace, in a transaction with its
    // record-updated where the store has them) finds another CAS. Only the mall's.
    let isConflicted = false;
    const restore = conflictOn((c) => {
      if (isConflicted || c.name !== 'malls') {
        return false;
      }
      isConflicted = true;
      return true;
    });
    await shops.update(shop['id'] as string, { countries: [{ id: 'FR' }, { id: 'DE' }] });
    await settle(broker);
    restore();
    assert.equal(isConflicted, true);
    const [first] = (await malls.get(mall['id'] as string))['shops'] as EntityDocument[];
    testMatch.same(
      (first?.['countries'] as EntityDocument[]).map((c) => c['id']),
      ['FR', 'DE'],
    );
  });
});

describe('topics', () => {
  test('[entity-t417] the worker needs a ref topic only for a current path, delete topics only when an owner acts', async () => {
    await hub.whenSynced();
    const topics = hub.topics;
    // The shared topics.
    testMatch.same(
      topics,
      testMatch.someOf([
        'entity.record-written',
        'entity.schema-outdated',
        'entity.exchange-outdated',
      ]),
    );
    // Sources of a current path; Country and Brand also have owners that mark, Order owners that cascade.
    for (const source of ['country', 'brand', 'order', 'shop']) {
      assert.ok(topics.includes(`test.worker.${source}.ref-changed`));
    }
    for (const source of ['country', 'brand', 'order']) {
      for (const event of ['record-trashed', 'record-removed']) {
        assert.ok(topics.includes(`test.worker.${source}.${event}`));
      }
    }
    // Mall keeps its shops when one is deleted.
    assert.ok(!topics.includes('test.worker.shop.record-trashed'));
    // Supplier is reached only through a historical hop of Invoice, which keeps it when deleted.
    testMatch.same(
      entityMeta
        .graph()
        .pathsTo(Supplier)
        .map((p) => p.owner),
      [Invoice],
    );
    testMatch.same(
      topics.filter((t) => t.startsWith('test.worker.supplier.')),
      [],
    );
    // Owners that nothing points to have no topics of their own.
    testMatch.same(
      topics.filter((t) => t.startsWith('test.worker.mall.')),
      [],
    );
    // What the worker needs is what the hub subscribed.
    testMatch.same(topics, testMatch.someOf([...worker.topics]));
  });
});

describe('stale events, stalls and stops', () => {
  test('[entity-t418] a record-trashed that comes for a source the store holds live leaves the owners unmarked', async () => {
    tenant = 't1';
    const brand = await brands.insert({ country: { id: 'TR' } });
    const product = await products.insert({ brand: { id: brand['id'] } });
    await settle(broker);
    // A late trash event (of an earlier record with this id): the brand is live, so nothing is marked.
    await worker.handle('test.worker.brand.record-trashed', {
      entity: 'test.worker.Brand',
      id: brand['id'] as string,
      revision: 2,
      isolation: { tenant: 't1' },
      trashId: 'trash-of-an-earlier-record',
    });
    testMatch.same((await products.get(product['id'] as string))['brand'], {
      id: brand['id'],
      country: brand['country'],
    });
  });

  test('[entity-t1053] a purge that removes the source before its trash event was handled still marks the owners; the mark stays after the remove', async () => {
    tenant = 't1';
    const brand = await brands.insert({ country: { id: 'TR' } });
    const product = await products.insert({ brand: { id: brand['id'] } });
    await settle(broker);
    const trashId = await brands.trash(brand['id'] as string);
    // The wait of the purge is minutes: it may come before the worker took the event.
    assert.ok((await brands.purgeTrash(new Date(Date.now() + 60_000))) >= 1);
    assert.equal(await brands.stateIn({ tenant: 't1' }, brand['id'] as string), undefined);
    testMatch.same((await products.get(product['id'] as string))['brand'], {
      id: brand['id'],
      country: brand['country'],
    });
    // record-trashed, then record-removed, in the order they were written.
    await settle(broker);
    testMatch.like((await products.get(product['id'] as string))['brand'], {
      id: brand['id'],
      _trashId: trashId,
    });
  });

  test('[entity-t1054] a purge that removes the source before its trash event was handled still cascades: the owners are trashed, then removed', async () => {
    tenant = 't1';
    const order = await orders.insert({});
    const line = await lines.insert({ code: 'L-early', order: { id: order['id'] } });
    await settle(broker);
    const trashId = await orders.trash(order['id'] as string);
    assert.ok((await orders.purgeTrash(new Date(Date.now() + 60_000))) >= 1);
    // The order is gone, its line still live: no job ran yet.
    assert.equal(await orders.stateIn({ tenant: 't1' }, order['id'] as string), undefined);
    testMatch.like(await lines.find(line['id'] as string), { code: 'L-early' });
    // The trash event alone: the line is marked with the order's trash id, though the order is gone.
    await worker.handle('test.worker.order.record-trashed', {
      entity: 'test.worker.Order',
      id: order['id'] as string,
      revision: 2,
      isolation: { tenant: 't1' },
      trashId,
    });
    testMatch.like(await lines.stateIn({ tenant: 't1' }, line['id'] as string), { trashId });
    // The remove event that follows it takes the line away.
    await settle(broker);
    assert.equal(await lines.stateIn({ tenant: 't1' }, line['id'] as string), undefined);
  });

  test('[entity-t1055] a marked record waits 5 minutes by default, a round comes every minute; the wait is a setting', async () => {
    tenant = 't1';
    testMatch.like(settings.get(TrashSettings), { retentionMs: 300_000, intervalMs: 60_000 });
    const order = await orders.insert({});
    const id = order['id'] as string;
    await orders.trash(id);
    await settle(broker);
    await testTool.settle(5);
    assert.equal(await orders.purgeTrash(), 0);
    assert.notEqual(await orders.stateIn({ tenant: 't1' }, id), undefined);
    settings.$testSet(TrashSettings, { retentionMs: 3_600_000 });
    try {
      // Marked less than an hour ago, though past the default.
      assert.equal(await orders.purgeTrash(new Date(Date.now() - 3_600_000)), 0);
      assert.equal(await orders.purgeTrash(), 0);
      settings.$testSet(TrashSettings, { retentionMs: 0 });
      assert.ok((await orders.purgeTrash()) >= 1);
      assert.equal(await orders.stateIn({ tenant: 't1' }, id), undefined);
    } finally {
      settings.$testReset();
    }
    await settle(broker);
  });

  test('[entity-t419] a bulk job that only meets concurrent writes fails with BulkStalledError, without the store key', async () => {
    tenant = 't1';
    const brand = await brands.insert({ country: { id: 'TR' } });
    const product = await products.insert({ brand: { id: brand['id'] } });
    const restore = conflictOn(() => true);
    const error = await testTool.rejectionOf(
      products.markOwners('brand', brand['id'] as string, { tenant: 't1' }, 'trash-x', {
        batchSize: 1,
      }),
    );
    restore();
    assert.ok(error instanceof BulkStalledError);
    const params = JSON.stringify(error.params);
    assert.ok(params.includes('test.worker.Product'));
    assert.ok(!params.includes(product['id'] as string));
  });

  test('[entity-t420] stop ends a running purge between two records; the rest of the trash waits', async () => {
    tenant = 't1';
    for (let i = 0; i < 3; i++) {
      await orders.trash((await orders.insert({}))['id'] as string);
    }
    const marked = recordStores.get().collection('orders');
    const waiting = (): Promise<number> =>
      marked.count([{ path: '_trashId', op: 'not-undefined' }], { isConsistent: true });
    const before = await waiting();
    settings.$testSet(TrashSettings, { retentionMs: 0 });
    // The cutoff is `updatedAt < now`: let the clock pass the last mark.
    await testTool.settle(5);
    const stopping = new EntityWorker({ purgesTrash: false, batchSize: 1 });
    let stopped: Promise<void> | undefined;
    // The worker stops while the purge reads its first batch: nothing after that read is removed.
    vi.spyOn(StoreCollection.prototype, 'find').mockImplementationOnce(function (
      this: StoreCollection,
      ...args: Parameters<StoreCollection['find']>
    ) {
      stopped = stopping.stop();
      // The implementation was taken once: this is the collection's own read.
      return this.find(...args);
    });
    try {
      await assert.rejects(stopping.purgeTrash(), WorkerStoppedError);
      await stopped;
      // At most the first marked record went; the others wait.
      assert.ok(before - (await waiting()) <= 1);
    } finally {
      settings.$testReset();
    }
  });

  test('[entity-t646] a worker purges trash at a tick without a loop of its own: once per interval, never after the deadline', async () => {
    tenant = 't1';
    for (let i = 0; i < 2; i++) {
      await orders.trash((await orders.insert({}))['id'] as string);
    }
    const marked = recordStores.get().collection('orders');
    const waiting = (): Promise<number> =>
      marked.count([{ path: '_trashId', op: 'not-undefined' }], { isConsistent: true });
    settings.$testSet(TrashSettings, { retentionMs: 0, intervalMs: 3_600_000 });
    // The cutoff is `updatedAt < now`: let the clock pass the last mark.
    await testTool.settle(5);
    const ticking = new EntityWorker();
    try {
      assert.equal(await ticking.tick(new Date(Date.now() - 1)), 0);
      assert.ok((await waiting()) >= 2);
      assert.ok((await ticking.tick(new Date(Date.now() + 60_000))) >= 2);
      assert.equal(await waiting(), 0);
      // Within the interval a tick purges nothing.
      await orders.trash((await orders.insert({}))['id'] as string);
      await testTool.settle(5);
      assert.equal(await ticking.tick(), 0);
      assert.equal(await waiting(), 1);
      // Without the purge, neither.
      assert.equal(await new EntityWorker({ purgesTrash: false }).tick(), 0);
    } finally {
      settings.$testReset();
    }
  });

  test('[entity-t1207] a tick ends at its deadline inside one repository, tells what it removed, and the next one goes on', async () => {
    tenant = 't1';
    for (let i = 0; i < 3; i++) {
      await orders.trash((await orders.insert({}))['id'] as string);
    }
    const marked = recordStores.get().collection('orders');
    const waiting = (): Promise<number> =>
      marked.count([{ path: '_trashId', op: 'not-undefined' }], { isConsistent: true });
    settings.$testSet(TrashSettings, { retentionMs: 0, intervalMs: 0 });
    await testTool.settle(5);
    const before = await waiting();
    // The deadline passes once the first record is gone.
    const late = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(late.signal);
    const inner = orders as unknown as { _removeIn(...args: unknown[]): Promise<boolean> };
    const removeIn = inner._removeIn.bind(orders);
    vi.spyOn(inner, '_removeIn').mockImplementation(async (...args) => {
      const isRemoved = await removeIn(...args);
      late.abort();
      return isRemoved;
    });
    const ticking = new EntityWorker();
    try {
      assert.equal(await ticking.tick(new Date(Date.now() + 60_000)), 1);
      assert.equal(await waiting(), before - 1);
      timeout.mockRestore();
      assert.ok((await ticking.tick(new Date(Date.now() + 60_000))) >= 2);
      assert.equal(await waiting(), 0);
    } finally {
      vi.restoreAllMocks();
      settings.$testReset();
    }
  });

  test('[entity-t1006] under the isolate host a started worker runs no purge loop and plans no wait; the purge comes at a tick', async () => {
    tenant = 't1';
    for (let i = 0; i < 2; i++) {
      await orders.trash((await orders.insert({}))['id'] as string);
    }
    const marked = recordStores.get().collection('orders');
    const waiting = (): Promise<number> =>
      marked.count([{ path: '_trashId', op: 'not-undefined' }], { isConsistent: true });
    settings.$testSet(TrashSettings, { retentionMs: 0, intervalMs: 0 });
    // The cutoff is `updatedAt < now`: let the clock pass the last mark.
    await testTool.settle(5);
    const waits = vi.spyOn(backgroundWork, 'retryLater');
    const edge = new EntityWorker();
    backgroundWork.use(isolateBackgroundWorkHost);
    try {
      await edge.start();
      // Started, yet nothing purges: neither at once nor when the due work of the host runs.
      await testTool.settle(20);
      await backgroundWork.runDue(new Date(Date.now() + 3_600_000));
      assert.ok((await waiting()) >= 2);
      assert.ok(waits.mock.calls.every(([name]) => name !== 'leyyo.entity.EntityWorker.wait'));
      assert.ok((await edge.tick(new Date(Date.now() + 60_000))) >= 2);
      assert.equal(await waiting(), 0);
    } finally {
      await edge.stop();
      backgroundWork.use(nodeBackgroundWorkHost);
      waits.mockRestore();
      settings.$testReset();
    }
  });

  test('[entity-t421] a ref event reads its source from the store, never an older cached copy', async () => {
    tenant = 't1';
    await countries.insert({ id: 'NL', region: { id: 'europe' } });
    const brand = await brands.insert({ country: { id: 'NL' } });
    await settle(broker);
    await countries.get('NL');
    // A blip of the cache: the update's retire is lost, the cache keeps revision 1.
    vi.spyOn(cache.get('main'), 'retire').mockRejectedValueOnce(new CacheUnavailableError());
    await countries.update('NL', { region: { id: 'asia' } });
    await settle(broker);
    testMatch.same((await brands.get(brand['id'] as string))['country'], {
      id: 'NL',
      region: { id: 'asia' },
    });
    // An event newer than what the store gives is rejected, so it is delivered again.
    await assert.rejects(
      worker.handle('test.worker.country.ref-changed', {
        entity: 'test.worker.Country',
        id: 'NL',
        revision: 9,
        fields: ['region'],
      }),
      RecordBehindError,
    );
  });
});
