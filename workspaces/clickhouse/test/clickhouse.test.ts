import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { container, DeveloperError, Field, token } from '@leyyo/core';
import { columnars } from '@leyyo/columnar';
import { ColumnarClickhouse, type ColumnarClickhouseOptions } from '@leyyo/columnar-clickhouse';
import type { ExchangePortion } from '@leyyo/entity-types';
import {
  DateParts,
  Entity,
  entityContext,
  entityMeta,
  entityStores,
  Exchange,
  OutboxRelay,
  recordFeeds,
  Repo,
  repositories,
} from '@leyyo/entity';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  MemoryEntityStore,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import {
  ClickhouseEntityMirror,
  ClickhouseEntityStore,
  clickhouseColumns,
} from '@leyyo/entity-clickhouse';

// Runs against a real server when COLUMNAR_CLICKHOUSE_URL is set, with the other
// COLUMNAR_CLICKHOUSE_* keys of @leyyo/columnar-clickhouse's config (my-clickhouse); skipped
// otherwise. Each run makes tables of its own in the connection's database and drops them.
const env = (key: string): string | undefined => process.env[`COLUMNAR_CLICKHOUSE_${key}`];
const isSet = env('URL') !== undefined;
const options = (): ColumnarClickhouseOptions => ({
  url: env('URL') ?? '',
  user: env('USER'),
  password: env('PASSWORD'),
  database: env('DATABASE'),
});

const create: EntityStoreSuiteFactory = async (name) => {
  const prefix = name.replaceAll('_', '-');
  const database = ColumnarClickhouse.create(`${prefix}-db`).configure(options()).attach();
  await database.connect();
  const store = ClickhouseEntityStore.create(prefix).database(database).attach();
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

describe.skipIf(!isSet)('[2] clickhouse', () => {
  entityStoreSuite(2, create);
  entityStoreUniqueSuite(2, 5, create);
});

const codeOf = async (call: () => Promise<unknown>): Promise<unknown> =>
  call().then(
    () => undefined,
    (e: unknown) => (e as DeveloperError).code,
  );

@Entity('test.clickhouse.Sale', { isolation: ['tenant'], dateParts: ['createdAt'] })
class Sale {
  @Field('text') id!: string;
  @Field('text') @DateParts() saleDate!: string;
  @Field('object') @Exchange({ at: 'saleDate' }) total!: ExchangePortion;
  @Field('text | undefined') note?: string;
}

describe('[3.1] setup without a server', () => {
  afterEach(() => {
    entityStores.$testReset();
    columnars.$testReset();
  });

  it('[3.1.1] the database is not there before connecting; no transactions, no unique indexes', () => {
    const store = ClickhouseEntityStore.create('early').attach();
    expect(store.isConnected).toBe(false);
    expect(store.tech).toBe('clickhouse');
    expect(() => store.native).toThrow(DeveloperError);
    expect(store.collection('items').table).toBe('`items`');
    expect(store.capabilities).toEqual({ hasUniqueIndexes: false, hasTransactions: false });
  });

  it('[3.1.2] a missing name or a token of something else is a developer error', async () => {
    expect(
      await codeOf(() =>
        ClickhouseEntityStore.create('none').database('missing').attach().connect(),
      ),
    ).toBe('leyyo.columnar.not-found');
    const key = token<ColumnarClickhouse>('test.entity.clickhouse.NotADatabase');
    container.provide(key, { useValue: {} as ColumnarClickhouse });
    expect(
      await codeOf(() => ClickhouseEntityStore.create('wrong').database(key).attach().connect()),
    ).toBe('leyyo.entity.clickhouse.wrong-database');
  });

  it('[3.1.3] a plain column has a snake_case name of its own, a path and one type', async () => {
    const col = ClickhouseEntityStore.create('cols').attach().collection('items');
    for (const column of [
      { name: 'Bad', path: 'a', type: 'UInt8' },
      { name: 'value', path: 'a', type: 'UInt8' },
      { name: 'ok', path: 'a b', type: 'UInt8' },
      { name: 'ok', path: 'a', type: 'UInt8; DROP TABLE x' },
    ]) {
      await expect(col.ensureColumns([column])).rejects.toThrow(DeveloperError);
    }
  });

  it('[3.1.4] a transaction is refused', async () => {
    const store = ClickhouseEntityStore.create('tx').attach();
    expect(await codeOf(() => store.transaction(() => Promise.resolve()))).toBe(
      'leyyo.entity.store.no-transactions',
    );
  });
});

describe('[3.2] plain columns of an entity', () => {
  it('[3.2.1] the date parts and the exchange values, snake_case', () => {
    const columns = clickhouseColumns.of(entityMeta.of(Sale), ['try', 'usd']);
    const names = columns.map((c) => `${c.name} ${c.type} ${c.path}`);
    expect(names).toContain('sale_date_year UInt16 saleDateParts.year');
    expect(names).toContain('sale_date_date_key UInt32 saleDateParts.dateKey');
    expect(names).toContain('sale_date_day_of_week UInt8 saleDateParts.dayOfWeek');
    expect(names).toContain('created_at_week_year UInt16 createdAtParts.weekYear');
    expect(names).toContain('total_amount Float64 total.amount');
    expect(names).toContain('total_currency String total.currency.id');
    expect(names).toContain('total_rate_at Date total.rateAt');
    expect(names).toContain('total_usd Decimal(18, 2) total.values.usd');
    expect(columns).toHaveLength(9 * 2 + 3 + 2);
  });

  it('[3.2.2] no currencies, no value columns', () => {
    const columns = clickhouseColumns.of(entityMeta.of(Sale));
    expect(columns.filter((c) => c.name.startsWith('total_'))).toHaveLength(3);
  });
});

describe.skipIf(!isSet)('[4.1] mirror: change data capture through the outbox', () => {
  const table = `sales_${String(process.pid)}_${String(Date.now())}`;
  let database: ColumnarClickhouse;
  let sales: Repo;
  let mirror: ClickhouseEntityMirror;
  let relay: OutboxRelay;

  const rows = async (): Promise<Record<string, unknown>[]> =>
    (
      await database.execute(
        `SELECT key, sale_date_year, sale_date_month, created_at_year, total_amount, total_currency, ` +
          `toString(total_rate_at) AS rate_at, toString(total_usd) AS usd, toString(total_try) AS try, ` +
          `doc.note AS note FROM ${table} FINAL WHERE is_deleted = 0 ORDER BY key`,
      )
    ).rows;

  beforeAll(async () => {
    await MemoryEntityStore.create().attach().connect();
    database = ColumnarClickhouse.create('mirror-db').configure(options()).attach();
    await database.connect();
    await ClickhouseEntityStore.create('analytics').database(database).attach().connect();
    entityContext.use({
      isolation: { tenant: () => 't1' },
      exchange: {
        currencies: ['try', 'usd'],
        rates: (_day, from) =>
          Promise.resolve(from === 'usd' ? { try: 34.5, usd: 1 } : { try: 1, usd: 1 / 34.5 }),
      },
    });
    sales = new (class extends Repo {
      constructor() {
        super(Sale, { collection: table, ids: 'given' });
      }
    })();
    mirror = new ClickhouseEntityMirror({ store: 'analytics' });
    relay = new OutboxRelay({ handlers: [mirror] });
  }, 120_000);

  afterAll(async () => {
    await mirror.stop();
    await database.execute(`DROP TABLE IF EXISTS ${table}`).catch(() => undefined);
    await database.close();
    entityStores.$testReset();
    columnars.$testReset();
    repositories.$testReset();
    entityContext.$testReset();
    recordFeeds.$testReset();
  }, 120_000);

  it('[4.1.1] copies only the repositories of other stores', () => {
    expect(mirror.repositories).toEqual([sales]);
  });

  it('[4.1.2] creates the table with the plain columns', async () => {
    await mirror.ensureTables();
    await mirror.ensureTables();
    const columns = await database.execute<{ name: string; type: string }>(
      `SELECT name, type FROM system.columns WHERE database = currentDatabase() AND table = {t:String}`,
      { t: table },
    );
    const byName = new Map(columns.rows.map((c) => [c.name, c.type]));
    expect(byName.get('sale_date_year')).toBe('Nullable(UInt16)');
    expect(byName.get('total_usd')).toBe('Nullable(Decimal(18, 2))');
    expect(byName.get('doc')).toBe('JSON');
  }, 60_000);

  it('[4.1.3] a written record is copied with its date parts and exchange values', async () => {
    await mirror.start();
    expect(recordFeeds.isFollowed('test.clickhouse.Sale')).toBe(true);
    await sales.insert({
      id: 's1',
      saleDate: '2026-11-06T09:30:00.000Z',
      total: { currency: { id: 'usd' }, amount: 100 },
      note: 'first',
    });
    expect(await relay.runOnce()).toBe(1);
    expect(await rows()).toEqual([
      expect.objectContaining({
        key: 't1::s1',
        sale_date_year: 2026,
        sale_date_month: 11,
        total_amount: 100,
        total_currency: 'usd',
        rate_at: '2026-11-06',
        usd: '100',
        try: '3450',
        note: 'first',
      }),
    ]);
    expect((await rows())[0]?.['created_at_year']).toBe(new Date().getUTCFullYear());
  }, 60_000);

  it('[4.1.4] an update is copied again, a trash removes the copy, a recover brings it back', async () => {
    await sales.update('s1', { note: 'second' });
    await relay.runOnce();
    expect((await rows())[0]?.['note']).toBe('second');
    const trashId = await sales.trash('s1');
    await relay.runOnce();
    expect(await rows()).toEqual([]);
    await sales.recover(trashId);
    await relay.runOnce();
    expect((await rows()).map((r) => r['key'])).toEqual(['t1::s1']);
  }, 60_000);

  it('[4.1.5] copyAll copies the records written before; a stop stops the events', async () => {
    await mirror.stop();
    expect(recordFeeds.isFollowed('test.clickhouse.Sale')).toBe(false);
    await sales.insert({
      id: 's2',
      saleDate: '2026-11-07T10:00:00.000Z',
      total: { currency: { id: 'try' }, amount: 69 },
    });
    expect(await relay.runOnce()).toBe(0);
    expect((await rows()).map((r) => r['key'])).toEqual(['t1::s1']);
    expect(await mirror.copyAll()).toBe(2);
    expect((await rows()).map((r) => [r['key'], r['usd']])).toEqual([
      ['t1::s1', '100'],
      ['t1::s2', '2'],
    ]);
  }, 60_000);

  it('[4.1.6] a mirror into a store of another kind is a developer error', async () => {
    await MemoryEntityStore.create('other').attach().connect();
    const wrong = new ClickhouseEntityMirror({ store: 'other', entities: [Sale] });
    expect(wrong.repositories).toEqual([sales]);
    expect(
      await codeOf(() =>
        wrong.handle('entity.record-written', {
          entity: 'test.clickhouse.Sale',
          id: 's1',
          revision: 1,
          isolation: { tenant: 't1' },
        }),
      ),
    ).toBe('leyyo.entity.clickhouse.not-clickhouse');
  });
});
