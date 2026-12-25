import { afterAll, afterEach, beforeAll, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { container, DeveloperError, Field, Pii, Secret, token } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { columnars } from '@leyyo/columnar';
import { ColumnarClickhouse, type ColumnarClickhouseOptions } from '@leyyo/columnar-clickhouse';
import type { MoneyDimension } from '@leyyo/entity-types';
import type { EntityLoop, Repo } from '@leyyo/entity';
import {
  DateParts,
  entities,
  Entity,
  entityContext,
  entityMeta,
  Exchange,
  recordFeeds,
  repositories,
} from '@leyyo/entity';
import { recordStores, type StoreValue } from '@leyyo/record';
import { drainOutbox, repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  recordStoreSuite,
  recordStoreUniqueSuite,
  type RecordStoreSuiteFactory,
} from '@leyyo/record-testing';
import {
  ClickhouseEntityMirror,
  ClickhouseRecordStore,
  clickhouseColumns,
  type ClickhouseEntityMirrorOptions,
} from '@leyyo/entity-clickhouse';
import { EntityOutbox } from '@leyyo/entity/outbox';
import type { Outbox } from '@leyyo/outbox';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a real server when COLUMNAR_CLICKHOUSE_URL is set, with the other
// COLUMNAR_CLICKHOUSE_* keys of @leyyo/columnar-clickhouse's config (ly-clickhouse); skipped
// otherwise. Each run makes tables of its own in the connection's database and drops them.
const env = testTool.envOf('COLUMNAR_CLICKHOUSE');
const isSet = env['url'] !== undefined;
const options = (): ColumnarClickhouseOptions => ({
  url: env['url'] ?? '',
  user: env['user'],
  password: env['password'],
  database: env['database'],
});

// The battery reading of a bike, for the copy without a server.
@Entity('test.clickhouse.Reading')
class Reading {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('number')
  percent!: number;
}

const create: RecordStoreSuiteFactory = async (name) => {
  const prefix = name.replaceAll('_', '-');
  const database = ColumnarClickhouse.create(`${prefix}-db`).configure(options()).attach();
  await database.connect();
  const store = ClickhouseRecordStore.create(prefix).database(database).attach();
  await store.connect();
  const collection = store.collection(name);
  await collection.ensureCollection();
  return {
    collection,
    dispose: async () => {
      await database.execute(`DROP TABLE IF EXISTS ${collection.table}`);
      await database.close();
    },
  };
};

describe.skipIf(!isSet)('clickhouse', () => {
  vitestKit.useRealRun({
    package: '@leyyo/entity-clickhouse',
    target: 'ClickHouse 25.8 (clickhouse/clickhouse-server:25.8)',
    kind: 'container',
  });
  recordStoreSuite(2, create);
  recordStoreUniqueSuite(2, 5, create);
});

@Entity('test.clickhouse.Sale', { isolation: ['tenant'], dateParts: ['createdAt'] })
class Sale {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @DateParts()
  saleDate!: string;
  @Field('object')
  @Exchange({ at: 'saleDate' })
  total!: MoneyDimension;
  @Field('leyyo.core.PlainText | undefined')
  note?: string;
}

@Entity('test.clickhouse.Visit', { isolation: ['tenant'], mode: 'current' })
class Visit {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  place!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Pii()
  email?: string;
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  pin?: string;
}

describe('setup without a server', () => {
  afterEach(() => {
    recordStores.$testReset();
    columnars.$testReset();
  });

  test('[entity-t422] the database is not there before connecting; no transactions, no unique indexes', () => {
    const store = ClickhouseRecordStore.create('early').attach();
    assert.equal(store.isConnected, false);
    assert.equal(store.tech, 'clickhouse');
    assert.throws(() => store.native, DeveloperError);
    assert.equal(store.collection('items').table, '`items`');
    testMatch.same(store.capabilities, { hasUniqueIndexes: false, hasTransactions: false });
  });

  test('[entity-t423] a missing name or a token of something else is a developer error', async () => {
    assert.equal(
      await testTool.rejectionCodeOf(() =>
        ClickhouseRecordStore.create('none').database('missing').attach().connect(),
      ),
      'leyyo.columnar.not-found',
    );
    const key = token<ColumnarClickhouse>('test.entity.clickhouse.NotADatabase');
    container.provide(key, { useValue: {} as ColumnarClickhouse });
    assert.equal(
      await testTool.rejectionCodeOf(() =>
        ClickhouseRecordStore.create('wrong').database(key).attach().connect(),
      ),
      'leyyo.record.store.wrong-connection',
    );
  });

  test('[entity-t424] a plain column has a snake_case name of its own, a path and one type', async () => {
    const col = ClickhouseRecordStore.create('cols').attach().collection('items');
    for (const column of [
      { name: 'Bad', path: 'a', type: 'UInt8' },
      { name: 'value', path: 'a', type: 'UInt8' },
      { name: 'ok', path: 'a b', type: 'UInt8' },
      { name: 'ok', path: 'a', type: 'UInt8; DROP TABLE x' },
    ]) {
      await assert.rejects(col.ensureColumns([column]), DeveloperError);
    }
  });

  test('[entity-t1009] the mirror is an entity loop whose tick has nothing to do: it only copies the events it is handed', async () => {
    const mirror: EntityLoop = new ClickhouseEntityMirror({ store: 'analytics' });
    assert.equal(await mirror.tick(new Date(Date.now() + 60_000)), undefined);
    testMatch.same((mirror as ClickhouseEntityMirror).topics, []);
  });

  test('[entity-t1031] copyAll passes no record when one of a batch it read is removed meanwhile (a fake table)', async () => {
    await MemoryRecordStore.create().attach().connect();
    entityContext.use({ user: () => 'arjun-mehta' });
    const readings = repoOf(Reading, { collection: 'readings', ids: 'given' });
    const ids = ['r1', 'r2', 'r3', 'r4', 'r5'];
    for (const id of ids) {
      await readings.insert({ id, percent: 80 });
    }
    // No server: the store is never connected and its table only keeps the keys it was handed.
    const copied: string[] = [];
    const store = ClickhouseRecordStore.create('fake').attach();
    const table = store.collection('readings');
    table.mirror = async (key) => {
      copied.push(key);
      if (copied.length === 1) {
        // Another pod removes a record of the first batch while the copy is on it.
        await readings.remove('r1');
      }
    };
    store.collection = () => table;
    try {
      const mirror = new ClickhouseEntityMirror({ store: 'fake', entities: [Reading] });
      assert.equal(await mirror.copyAll(Reading, { batchSize: 2 }), 5);
      // With an offset the second batch would start one record late and pass `r3`.
      testMatch.same(copied, ids);
    } finally {
      repositories.$testReset();
      entityContext.$testReset();
    }
  });

  /** A fake table that keeps the row with the highest version of a key, as ClickHouse does. */
  const fakeTable = (): {
    rows: Map<string, { value: StoreValue | undefined; version: number }>;
    mirrorOf: (options?: Partial<ClickhouseEntityMirrorOptions>) => ClickhouseEntityMirror;
    hold: { before?: () => Promise<void> };
  } => {
    const rows = new Map<string, { value: StoreValue | undefined; version: number }>();
    const hold: { before?: () => Promise<void> } = {};
    const target = ClickhouseRecordStore.create('fake').attach();
    const table = target.collection('any');
    table.mirror = async (key, value, version) => {
      const { before } = hold;
      delete hold.before;
      await before?.();
      if ((rows.get(key)?.version ?? 0) < version) {
        rows.set(key, { value, version });
      }
    };
    target.collection = () => table;
    onTestFinished(() => {
      repositories.$testReset();
      entityContext.$testReset();
    });
    return {
      rows,
      hold,
      mirrorOf: (options = {}) => new ClickhouseEntityMirror({ store: 'fake', ...options }),
    };
  };

  test('[entity-t1143] a state read before a write never hides the one read after it, in whatever order they arrive; a removed record stays removed', async () => {
    await MemoryRecordStore.create().attach().connect();
    entityContext.use({ user: () => 'arjun-mehta' });
    const readings = repoOf(Reading, { collection: 'readings', ids: 'given' });
    const { rows, hold, mirrorOf } = fakeTable();
    const mirror = mirrorOf({ entities: [Reading] });
    const written = (id: string): Promise<void> =>
      mirror.handle('entity.record-written', {
        entity: 'test.clickhouse.Reading',
        id,
        revision: 2,
      });
    await readings.insert({ id: 'r1', percent: 10 });
    // The copy of the old state is on its way while the record changes and its event is handled.
    hold.before = async () => {
      await readings.update('r1', { percent: 20 });
      await written('r1');
    };
    await mirror.copyAll(Reading);
    assert.equal(rows.get('r1')?.value?.['percent'], 20);
    hold.before = async () => {
      await readings.remove('r1');
      await written('r1');
    };
    await mirror.copyAll(Reading);
    assert.equal(rows.get('r1')?.value, undefined);
    assert.ok(rows.has('r1'));
  });

  test('[entity-t1144] an event names the stored record by its isolation; one without it is refused', async () => {
    await MemoryRecordStore.create().attach().connect();
    entityContext.use({ isolation: { tenant: () => 't1' } });
    const visits = repoOf(Visit, { collection: 'visits', ids: 'given' });
    await visits.insert({ id: 'v1', place: 'Izmir', email: 'ada@velo.example', pin: '1234' });
    const { rows, mirrorOf } = fakeTable();
    const mirror = mirrorOf({ entities: [Visit] });
    const event = { entity: 'test.clickhouse.Visit', id: 'v1', revision: 1 };
    await mirror.handle('entity.record-written', { ...event, isolation: { tenant: 't1' } });
    const [stored] = await recordStores.get().collection('visits').find({ isConsistent: true });
    testMatch.same([...rows.keys()], [stored?.key]);
    await assert.rejects(mirror.handle('entity.record-written', event), DeveloperError);
    assert.equal(rows.size, 1);
  });

  test('[entity-t1145] private fields and the ACL stay out of the copy, unless they are named', async () => {
    await MemoryRecordStore.create().attach().connect();
    entityContext.use({ isolation: { tenant: () => 't1' } });
    const visits = repoOf(Visit, { collection: 'visits', ids: 'given' });
    await visits.insert({ id: 'v1', place: 'Izmir', email: 'ada@velo.example', pin: '1234' });
    await visits.setInternal('v1', '_auth', { allowTokens: ['ro.editor~us.ada'] });
    const { rows, mirrorOf } = fakeTable();
    const copied = async (options: Partial<ClickhouseEntityMirrorOptions>): Promise<string[]> => {
      rows.clear();
      await mirrorOf({ entities: [Visit], ...options }).copyAll(Visit);
      const [row] = rows.values();
      return ['place', 'email', 'pin', '_auth'].filter((n) => row?.value?.[n] !== undefined);
    };
    testMatch.same(await copied({}), ['place']);
    testMatch.same(await copied({ includePrivate: ['test.clickhouse.Visit.email', '_auth'] }), [
      'place',
      'email',
      '_auth',
    ]);
  });

  test('[entity-t425] a transaction is refused', async () => {
    const store = ClickhouseRecordStore.create('tx').attach();
    assert.equal(
      await testTool.rejectionCodeOf(() => store.transaction(() => Promise.resolve())),
      'leyyo.record.store.no-transactions',
    );
  });
});

describe('plain columns of an entity', () => {
  test('[entity-t426] the date parts and the exchange values, snake_case', () => {
    const columns = clickhouseColumns.of(entityMeta.of(Sale), ['try', 'usd']);
    const names = columns.map((c) => `${c.name} ${c.type} ${c.path}`);
    assert.ok(names.includes('sale_date_year UInt16 saleDateParts.year'));
    assert.ok(names.includes('sale_date_date_key UInt32 saleDateParts.dateKey'));
    assert.ok(names.includes('sale_date_day_of_week UInt8 saleDateParts.dayOfWeek'));
    assert.ok(names.includes('created_at_week_year UInt16 createdAtParts.weekYear'));
    assert.ok(names.includes('total_amount Float64 total.amount'));
    assert.ok(names.includes('total_currency String total.currency.id'));
    assert.ok(names.includes('total_rate_at Date total.rateAt'));
    assert.ok(names.includes('total_usd Decimal(18, 2) total.values.usd'));
    assert.equal(columns.length, 9 * 2 + 3 + 2);
  });

  test('[entity-t427] no currencies, no value columns', () => {
    const columns = clickhouseColumns.of(entityMeta.of(Sale));
    assert.equal(columns.filter((c) => c.name.startsWith('total_')).length, 3);
  });
});

describe.skipIf(!isSet)('mirror: change data capture through the outbox', () => {
  vitestKit.useRealRun({
    package: '@leyyo/entity-clickhouse',
    target: 'ClickHouse 25.8 (clickhouse/clickhouse-server:25.8)',
    kind: 'container',
  });
  const table = `sales_${String(process.pid)}_${String(Date.now())}`;
  let database: ColumnarClickhouse;
  let sales: Repo;
  let mirror: ClickhouseEntityMirror;
  let relay: Outbox;
  /** The topics the relay handed over, in order. */
  const topics: string[] = [];

  const rows = async (): Promise<Record<string, unknown>[]> =>
    (
      await database.execute(
        `SELECT key, sale_date_year, sale_date_month, created_at_year, total_amount, total_currency, ` +
          `toString(total_rate_at) AS rate_at, toString(total_usd) AS usd, toString(total_try) AS try, ` +
          `doc.note AS note FROM ${table} FINAL WHERE is_deleted = 0 ORDER BY key`,
      )
    ).rows;

  beforeAll(async () => {
    // A reader of the lifecycle events: without one no write leaves them (prd.11).
    entities.hook({ lifecycle: {} });
    await MemoryRecordStore.create().attach().connect();
    database = ColumnarClickhouse.create('mirror-db').configure(options()).attach();
    await database.connect();
    await ClickhouseRecordStore.create('analytics').database(database).attach().connect();
    entityContext.use({
      isolation: { tenant: () => 't1' },
      exchange: {
        currencies: ['try', 'usd'],
        rates: (_day, from) =>
          Promise.resolve(from === 'usd' ? { try: 34.5, usd: 1 } : { try: 1, usd: 1 / 34.5 }),
      },
    });
    sales = repoOf(Sale, { collection: table, ids: 'given' });
    mirror = new ClickhouseEntityMirror({ store: 'analytics' });
    relay = EntityOutbox.create('relay-1')
      .configure({
        handlers: [
          mirror,
          {
            handle: (topic) => {
              topics.push(topic);
              return Promise.resolve();
            },
          },
        ],
      })
      .attach();
  }, 120_000);

  afterAll(async () => {
    await mirror.stop();
    await database.execute(`DROP TABLE IF EXISTS ${table}`).catch(() => undefined);
    await database.close();
    entities.$testReset();
    recordStores.$testReset();
    columnars.$testReset();
    repositories.$testReset();
    entityContext.$testReset();
    recordFeeds.$testReset();
  }, 120_000);

  test('[entity-t428] copies only the repositories of other stores', () => {
    testMatch.same(mirror.repositories, [sales]);
  });

  test('[entity-t429] creates the table with the plain columns', async () => {
    await mirror.ensureTables();
    await mirror.ensureTables();
    const columns = await database.execute<{ name: string; type: string }>(
      `SELECT name, type FROM system.columns WHERE database = currentDatabase() AND table = {t:String}`,
      { t: table },
    );
    const byName = new Map(columns.rows.map((c) => [c.name, c.type]));
    assert.equal(byName.get('sale_date_year'), 'Nullable(UInt16)');
    assert.equal(byName.get('total_usd'), 'Nullable(Decimal(18, 2))');
    assert.equal(byName.get('doc'), 'JSON');
  }, 60_000);

  test('[entity-t430] a written record is copied with its date parts and exchange values', async () => {
    await mirror.start();
    assert.equal(recordFeeds.isFollowed('test.clickhouse.Sale'), true);
    await sales.insert({
      id: 's1',
      saleDate: '2026-11-06T09:30:00.000Z',
      total: { currency: { id: 'usd' }, amount: 100 },
      note: 'first',
    });
    await drainOutbox(relay);
    testMatch.like(await rows(), [
      {
        key: 't1::s1',
        sale_date_year: 2026,
        sale_date_month: 11,
        total_amount: 100,
        total_currency: 'usd',
        rate_at: '2026-11-06',
        usd: '100',
        try: '3450',
        note: 'first',
      },
    ]);
    assert.equal((await rows())[0]?.['created_at_year'], new Date().getUTCFullYear());
  }, 60_000);

  test('[entity-t431] an update is copied again, a trash removes the copy, a record written again with the id is copied again', async () => {
    await sales.update('s1', { note: 'second' });
    await drainOutbox(relay);
    assert.equal((await rows())[0]?.['note'], 'second');
    await sales.trash('s1');
    await drainOutbox(relay);
    testMatch.same(await rows(), []);
    // Nothing brings a marked record back here; removed for good, its id is free again.
    await sales.remove('s1');
    await sales.insert({
      id: 's1',
      saleDate: '2026-11-06T09:30:00.000Z',
      total: { currency: { id: 'usd' }, amount: 100 },
      note: 'second',
    });
    await drainOutbox(relay);
    testMatch.same(
      (await rows()).map((r) => r['key']),
      ['t1::s1'],
    );
  }, 60_000);

  test('[entity-t432] copyAll copies the records written before; a stop stops the feed, never the lifecycle events', async () => {
    assert.ok(topics.includes('entity.record-written'));
    await mirror.stop();
    assert.equal(recordFeeds.isFollowed('test.clickhouse.Sale'), false);
    topics.length = 0;
    await sales.insert({
      id: 's2',
      saleDate: '2026-11-07T10:00:00.000Z',
      total: { currency: { id: 'try' }, amount: 69 },
    });
    await drainOutbox(relay);
    // The write of a record nobody follows leaves no `entity.record-written`; its lifecycle event
    // (and, for a given id, `lookup-changed` when the relation settings ask for it) still goes
    // out, and the mirror takes no copy from it.
    testMatch.same(topics, ['test.clickhouse.sale.record-created']);
    testMatch.same(
      (await rows()).map((r) => r['key']),
      ['t1::s1'],
    );
    assert.equal(await mirror.copyAll(), 2);
    testMatch.same(
      (await rows()).map((r) => [r['key'], r['usd']]),
      [
        ['t1::s1', '100'],
        ['t1::s2', '2'],
      ],
    );
  }, 60_000);

  test('[entity-t1146] the row with the later version counts, whatever order they are written in; a tombstone without a row too', async () => {
    const target = recordStores.get('analytics') as ClickhouseRecordStore;
    const states = target.collection(`${table}_states`);
    await states.ensureCollection();
    try {
      const early = Date.now() * 1000;
      await states.mirror('k1', { id: 'k1', n: 2 }, early + 2);
      await states.mirror('k1', { id: 'k1', n: 1 }, early + 1);
      assert.equal((await states.get('k1'))?.value['n'], 2);
      await states.mirror('k2', undefined, early + 2);
      await states.mirror('k2', { id: 'k2', n: 1 }, early + 1);
      assert.equal(await states.get('k2'), undefined);
    } finally {
      await database.execute(`DROP TABLE IF EXISTS ${states.table}`);
    }
  }, 60_000);

  test('[entity-t433] a mirror into a store of another kind is a developer error', async () => {
    await MemoryRecordStore.create('other').attach().connect();
    const wrong = new ClickhouseEntityMirror({ store: 'other', entities: [Sale] });
    testMatch.same(wrong.repositories, [sales]);
    assert.equal(
      await testTool.rejectionCodeOf(() =>
        wrong.handle('entity.record-written', {
          entity: 'test.clickhouse.Sale',
          id: 's1',
          revision: 1,
          isolation: { tenant: 't1' },
        }),
      ),
      'leyyo.entity.clickhouse.not-clickhouse',
    );
  });
});
