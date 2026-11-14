import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeveloperError, Field, hub } from '@leyyo/core';
import { brokerHubTopics, brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import type { ExchangePortion } from '@leyyo/entity-types';
import type { Repo } from '@leyyo/entity';
import {
  DateParts,
  datePartsTool,
  Entity,
  entityContext,
  entityMeta,
  EntityWorker,
  Exchange,
  ExchangeRateMissingError,
  Filterable,
  InvalidExchangeError,
  OutboxRelay,
  Relation,
  repositories,
  type EntityDocument,
  entityStores,
  type StoreCollection,
} from '@leyyo/entity';
import { openStores } from './stores.ts';
import { repoOf, drainOutbox } from '@leyyo/entity/testing';

@Entity('test.portions.Sale', { isolation: ['tenant'], dateParts: ['createdAt'] })
class Sale {
  @Field('text') id!: string;
  @Field('text') @DateParts() @Filterable() saleDate!: string;
  @Field('object') @Exchange({ at: 'saleDate' }) @Filterable() total!: ExchangePortion;
  @Field('object | undefined') @Exchange() fee?: ExchangePortion;
}

@Entity('test.portions.Basket', { isolation: ['tenant'], mode: 'current' })
class Basket {
  @Field('text') id!: string;
}

@Entity('test.portions.BasketItem', { isolation: ['tenant'], mode: 'current' })
class BasketItem {
  @Field('text') id!: string;
  @Field('object') @Relation(() => Basket, { onDelete: 'cascade' }) basket!: { id: string };
}

const repo = (cls: abstract new () => unknown, collection: string): Repo =>
  repoOf(cls, { collection, cache: 'main', ids: 'given' });

/** What one unit of a currency is worth in TRY, per day. */
const TRY_RATES: Record<string, Record<string, number>> = {
  '2026-11-06': { try: 1, usd: 34.5, eur: 40, inr: 0.4, gbp: 45 },
  '2026-11-07': { try: 1, usd: 35, eur: 40, inr: 0.4, gbp: 46 },
};

let currencies = ['try', 'usd', 'eur', 'inr'];
let sales: Repo;
let baskets: Repo;
let basketItems: Repo;
let col: StoreCollection;
let broker: BrokerMemory;
let relay: OutboxRelay;
let closeStores: () => Promise<void>;

async function settle(): Promise<void> {
  await drainOutbox(relay, () => broker.drain());
}

beforeAll(async () => {
  closeStores = await openStores(
    ['sales', 'baskets', 'basket_items', 'outbox', 'trashes'],
    'portions',
  );
  col = entityStores.get().collection('sales');
  broker = BrokerMemory.create().configure({}).attach();
  await broker.connect();
  relay = new OutboxRelay({ broker });
  hub.useTopics(brokerHubTopics(broker));
  await hub.start();
  entityContext.use({
    isolation: { tenant: () => 't1' },
    exchange: {
      get currencies() {
        return currencies;
      },
      rates: (day, from) => {
        const table = TRY_RATES[day];
        const base = table?.[from];
        if (table === undefined || base === undefined) {
          return Promise.resolve(undefined);
        }
        return Promise.resolve(
          Object.fromEntries(Object.entries(table).map(([c, inTry]) => [c, base / inTry])),
        );
      },
    },
  });
  sales = repo(Sale, 'sales');
  baskets = repo(Basket, 'baskets');
  basketItems = repo(BasketItem, 'basket_items');
}, 60_000);

afterAll(async () => {
  await hub.stop();
  hub.$testReset();
  await closeStores();
  entityStores.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[12.1] date parts', () => {
  it('[12.1.1] breaks a date into its UTC parts, with the ISO week', () => {
    expect(datePartsTool.of('2026-11-06T09:30:00.000Z')).toEqual({
      dateKey: 20261106,
      year: 2026,
      quarter: 4,
      month: 11,
      week: 45,
      weekYear: 2026,
      day: 6,
      dayOfWeek: 5,
      hour: 9,
    });
    // 1 January 2027 is a Friday: the last ISO week of 2026.
    expect(datePartsTool.of('2027-01-01T00:00:00.000Z')).toMatchObject({
      week: 53,
      weekYear: 2026,
    });
    // 31 December 2024 is a Tuesday: the first ISO week of 2025.
    expect(datePartsTool.of('2024-12-31T23:59:59.000Z')).toMatchObject({
      week: 1,
      weekYear: 2025,
      dayOfWeek: 2,
      hour: 23,
    });
    expect(datePartsTool.of('not a date')).toBeUndefined();
    expect(datePartsTool.dayOf('2026-11-06T23:00:00.000-02:00')).toBe('2026-11-07');
  });

  it('[12.1.2] the repository writes them next to the date and the system dates, ignoring input', async () => {
    const sale = await sales.insert({
      id: 's1',
      saleDate: '2026-11-06T09:30:00.000Z',
      saleDateParts: { year: 1999 },
      total: { currency: { id: 'usd' }, amount: 10 },
    });
    expect(sale['saleDateParts']).toMatchObject({ dateKey: 20261106, year: 2026, hour: 9 });
    expect(sale['createdAtParts']).toEqual(datePartsTool.of(sale['createdAt']));
    expect(sale).not.toHaveProperty('updatedAtParts');
    const moved = await sales.update('s1', { saleDate: '2026-11-07T10:00:00.000Z' });
    expect(moved['saleDateParts']).toMatchObject({ dateKey: 20261107, dayOfWeek: 6 });
  });

  it('[12.1.3] lists filter and group by the parts of a filterable date', async () => {
    const found = await sales.list(
      { where: [{ name: 'saleDateParts.month', op: 'eq', values: [11] }] },
      { isConsistent: true },
    );
    expect(found.items.map((d) => d['id'])).toEqual(['s1']);
    const sorted = await sales.list(
      { orderBy: [{ name: 'createdAtParts.dateKey', direction: 'asc' }] },
      { isConsistent: true },
    );
    expect(sorted.items).toHaveLength(1);
  });

  it('[12.1.4] an entity cannot declare the parts of a date itself', () => {
    @Entity('test.portions.Bad', {})
    class Bad {
      @Field('text') @DateParts() day!: string;
      @Field('object') dayParts!: object;
    }
    expect(() => {
      entityMeta.verify([Bad]);
    }).toThrow(DeveloperError);
  });
});

describe('[12.2] exchange portions', () => {
  it('[12.2.1] stores the amount in every currency at the rates of the day of its date', async () => {
    const sale = await sales.insert({
      id: 's2',
      saleDate: '2026-11-06T12:00:00.000Z',
      total: { currency: { id: 'usd' }, amount: 100, values: { try: 1 }, rateAt: '2000-01-01' },
    });
    expect(sale['total']).toEqual({
      currency: { id: 'usd' },
      amount: 100,
      rateAt: '2026-11-06',
      values: { try: 3450, usd: 100, eur: 86.25, inr: 8625 },
    });
  });

  it('[12.2.2] keeps the values while the amount, the currency and the day stay', async () => {
    const changed = await sales.update('s2', {
      total: { currency: { id: 'usd' }, amount: 100 },
    });
    expect((changed['total'] as ExchangePortion).values['try']).toBe(3450);
    const moved = await sales.update('s2', { saleDate: '2026-11-07T08:00:00.000Z' });
    expect(moved['total']).toMatchObject({ rateAt: '2026-11-07', values: { try: 3500 } });
    const more = await sales.update('s2', {
      total: { currency: { id: 'try' }, amount: 70 },
    });
    expect(more['total']).toMatchObject({ amount: 70, values: { try: 70, usd: 2 } });
  });

  it('[12.2.3] refuses an unknown currency or amount, and a day without rates', async () => {
    await expect(
      sales.insert({
        id: 's3',
        saleDate: '2026-11-06T12:00:00.000Z',
        total: { currency: { id: 'xyz' }, amount: 1 },
      }),
    ).rejects.toThrow(InvalidExchangeError);
    await expect(
      sales.insert({
        id: 's3',
        saleDate: '2026-11-06T12:00:00.000Z',
        total: { currency: 'usd', amount: 1 },
      }),
    ).rejects.toThrow(InvalidExchangeError);
    await expect(
      sales.insert({
        id: 's3',
        saleDate: '2030-01-01T12:00:00.000Z',
        total: { currency: { id: 'usd' }, amount: 1 },
      }),
    ).rejects.toThrow(ExchangeRateMissingError);
  });

  it('[12.2.4] a new currency is filled into stored amounts by a worker that starts', async () => {
    currencies = [...currencies, 'gbp'];
    const worker = new EntityWorker({ purgesTrash: false });
    await worker.start();
    await settle();
    await worker.stop();
    const raw = async (key: string): Promise<EntityDocument | undefined> =>
      (await col.get(key))?.value;
    expect((await raw('t1::s2'))?.['total']).toMatchObject({
      values: { try: 70, gbp: 1.52 },
    });
    expect((await raw('t1::s1'))?.['total']).toMatchObject({
      rateAt: '2026-11-07',
      values: { usd: 10, gbp: 7.61 },
    });
    expect(await sales.requestExchange()).toBe(false);
  });

  it('[12.2.5] reports sum the amounts in one currency, by the parts of a date', async () => {
    const report = await sales.report(
      `
select:
  - saleDateParts.month
  - usd: sum(total.values.usd)
  - try: sum(total.values.try)
`,
      { isConsistent: true },
    );
    expect(report.items).toEqual([{ 'saleDateParts.month': 11, usd: 12, try: 420 }]);
  });
});

describe('[12.3] trash purge', () => {
  it('[12.3.1] removes what was trashed before the cutoff, with its cascade', async () => {
    const worker = new EntityWorker({ purgesTrash: false });
    await worker.start();
    await baskets.insert({ id: 'b1' });
    await basketItems.insert({ id: 'i1', basket: { id: 'b1' } });
    await baskets.trash('b1');
    await settle();
    const items = entityStores.get().collection('basket_items');
    expect((await items.get('t1::i1'))?.value['_trashId']).toBeDefined();
    // Within the retention (30 days) nothing goes.
    expect(await baskets.purgeTrash()).toBe(0);
    expect(await baskets.purgeTrash(new Date(Date.now() + 1000))).toBe(1);
    await settle();
    expect(await entityStores.get().collection('baskets').get('t1::b1')).toBeUndefined();
    expect(await items.get('t1::i1')).toBeUndefined();
    expect(await entityStores.get().collection('trashes').count([], { isConsistent: true })).toBe(
      0,
    );
    await worker.stop();
  });

  it('[12.3.2] a record recovered or trashed again since stays', async () => {
    await baskets.insert({ id: 'b2' });
    const first = await baskets.trash('b2');
    await baskets.recover(first);
    await baskets.insert({ id: 'b3' });
    await baskets.trash('b3');
    const later = new Date(Date.now() + 1000);
    // A trash record whose record moved on to another trash.
    await entityStores
      .get()
      .collection('trashes')
      .insert('t1::old', {
        id: 'old',
        entity: 'test.portions.Basket',
        ids: ['b3'],
        count: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        tenant: { id: 't1' },
      });
    expect(await baskets.purgeTrash('2026-02-01T00:00:00.000Z')).toBe(1);
    expect((await baskets.find('b2'))?.['id']).toBe('b2');
    expect(await entityStores.get().collection('baskets').get('t1::b3')).toBeDefined();
    const worker = new EntityWorker();
    await worker.start();
    await worker.stop();
    expect(await worker.purgeTrash()).toBe(0);
    expect(await baskets.purgeTrash(later)).toBe(1);
    expect(await entityStores.get().collection('baskets').get('t1::b3')).toBeUndefined();
  });
});
