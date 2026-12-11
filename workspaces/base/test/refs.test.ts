import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { DeveloperError, Field, hub } from '@leyyo/core';
import { brokerHubTopics, brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import type { MoneyDimension } from '@leyyo/entity-types';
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
  Relation,
  repositories,
  type EntityDocument,
} from '@leyyo/entity';
import { recordStores, type StoreCollection } from '@leyyo/record';
import { openStores } from './stores.ts';
import { repoOf, drainOutbox } from '@leyyo/entity/testing';
import { EntityOutbox } from '@leyyo/entity/outbox';
import type { Outbox } from '@leyyo/outbox';

@Entity('test.refs.Sale', { isolation: ['tenant'], dateParts: ['createdAt'] })
class Sale {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @DateParts()
  @Filterable()
  saleDate!: string;
  @Field('object')
  @Exchange({ at: 'saleDate' })
  @Filterable()
  total!: MoneyDimension;
  @Field('object | undefined')
  @Exchange()
  fee?: MoneyDimension;
}

@Entity('test.refs.Basket', { isolation: ['tenant'], mode: 'current' })
class Basket {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.refs.BasketItem', { isolation: ['tenant'], mode: 'current' })
class BasketItem {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Basket, { onDelete: 'cascade' })
  basket!: { id: string };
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
let relay: Outbox;
let closeStores: () => Promise<void>;

async function settle(): Promise<void> {
  await drainOutbox(relay, () => broker.drain());
}

beforeAll(async () => {
  closeStores = await openStores(['sales', 'baskets', 'basket_items', 'outbox', 'trashes'], 'refs');
  col = recordStores.get().collection('sales');
  broker = BrokerMemory.create().configure({}).attach();
  await broker.connect();
  relay = EntityOutbox.create('relay-1').configure({ broker }).attach();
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
  recordStores.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('date parts', () => {
  test('[entity-t236] breaks a date into its UTC parts, with the ISO week', () => {
    testMatch.same(datePartsTool.of('2026-11-06T09:30:00.000Z'), {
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
    testMatch.like(datePartsTool.of('2027-01-01T00:00:00.000Z'), {
      week: 53,
      weekYear: 2026,
    });
    // 31 December 2024 is a Tuesday: the first ISO week of 2025.
    testMatch.like(datePartsTool.of('2024-12-31T23:59:59.000Z'), {
      week: 1,
      weekYear: 2025,
      dayOfWeek: 2,
      hour: 23,
    });
    assert.equal(datePartsTool.of('not a date'), undefined);
    assert.equal(datePartsTool.dayOf('2026-11-06T23:00:00.000-02:00'), '2026-11-07');
  });

  test('[entity-t237] the repository writes them next to the date and the system dates, ignoring input', async () => {
    const sale = await sales.insert({
      id: 's1',
      saleDate: '2026-11-06T09:30:00.000Z',
      saleDateParts: { year: 1999 },
      total: { currency: { id: 'usd' }, amount: 10 },
    });
    testMatch.like(sale['saleDateParts'], { dateKey: 20261106, year: 2026, hour: 9 });
    testMatch.same(sale['createdAtParts'], datePartsTool.of(sale.createdAt));
    assert.ok(!('updatedAtParts' in sale));
    const moved = await sales.update('s1', { saleDate: '2026-11-07T10:00:00.000Z' });
    testMatch.like(moved['saleDateParts'], { dateKey: 20261107, dayOfWeek: 6 });
  });

  test('[entity-t238] lists filter and group by the parts of a filterable date', async () => {
    const found = await sales.list(
      { where: [{ name: 'saleDateParts.month', op: 'eq', values: [11] }] },
      { isConsistent: true },
    );
    testMatch.same(
      found.items.map((d) => d['id']),
      ['s1'],
    );
    const sorted = await sales.list(
      { orderBy: [{ name: 'createdAtParts.dateKey', direction: 'asc' }] },
      { isConsistent: true },
    );
    assert.equal(sorted.items.length, 1);
  });

  test('[entity-t239] an entity cannot declare the parts of a date itself', () => {
    @Entity('test.refs.Bad', {})
    class Bad {
      @Field('leyyo.core.PlainText')
      @DateParts()
      day!: string;
      @Field('object')
      dayParts!: object;
    }
    assert.throws(() => {
      entityMeta.verify([Bad]);
    }, DeveloperError);
  });
});

describe('exchange refs', () => {
  test('[entity-t240] stores the amount in every currency at the rates of the day of its date', async () => {
    const sale = await sales.insert({
      id: 's2',
      saleDate: '2026-11-06T12:00:00.000Z',
      total: { currency: { id: 'usd' }, amount: 100, values: { try: 1 }, rateAt: '2000-01-01' },
    });
    testMatch.same(sale['total'], {
      currency: { id: 'usd' },
      amount: 100,
      rateAt: '2026-11-06',
      values: { try: 3450, usd: 100, eur: 86.25, inr: 8625 },
    });
  });

  test('[entity-t241] keeps the values while the amount, the currency and the day stay', async () => {
    const changed = await sales.update('s2', {
      total: { currency: { id: 'usd' }, amount: 100 },
    });
    assert.equal((changed['total'] as MoneyDimension).values['try'], 3450);
    const moved = await sales.update('s2', { saleDate: '2026-11-07T08:00:00.000Z' });
    testMatch.like(moved['total'], { rateAt: '2026-11-07', values: { try: 3500 } });
    const more = await sales.update('s2', {
      total: { currency: { id: 'try' }, amount: 70 },
    });
    testMatch.like(more['total'], { amount: 70, values: { try: 70, usd: 2 } });
  });

  test('[entity-t242] refuses an unknown currency or amount, and a day without rates', async () => {
    await assert.rejects(
      sales.insert({
        id: 's3',
        saleDate: '2026-11-06T12:00:00.000Z',
        total: { currency: { id: 'xyz' }, amount: 1 },
      }),
      InvalidExchangeError,
    );
    await assert.rejects(
      sales.insert({
        id: 's3',
        saleDate: '2026-11-06T12:00:00.000Z',
        total: { currency: 'usd', amount: 1 },
      }),
      InvalidExchangeError,
    );
    await assert.rejects(
      sales.insert({
        id: 's3',
        saleDate: '2030-01-01T12:00:00.000Z',
        total: { currency: { id: 'usd' }, amount: 1 },
      }),
      ExchangeRateMissingError,
    );
  });

  test('[entity-t243] a new currency is filled into stored amounts by a worker that starts', async () => {
    currencies = [...currencies, 'gbp'];
    const worker = new EntityWorker({ purgesTrash: false });
    await worker.start();
    await settle();
    await worker.stop();
    const raw = async (key: string): Promise<EntityDocument | undefined> =>
      (await col.get(key))?.value;
    testMatch.like((await raw('t1::s2'))?.['total'], {
      values: { try: 70, gbp: 1.52 },
    });
    testMatch.like((await raw('t1::s1'))?.['total'], {
      rateAt: '2026-11-07',
      values: { usd: 10, gbp: 7.61 },
    });
    assert.equal(await sales.requestExchange(), false);
  });

  test('[entity-t244] reports sum the amounts in one currency, by the parts of a date', async () => {
    const report = await sales.report(
      `
select:
  - saleDateParts.month
  - usd: sum(total.values.usd)
  - try: sum(total.values.try)
`,
      { isConsistent: true },
    );
    testMatch.same(report.items, [{ 'saleDateParts.month': 11, usd: 12, try: 420 }]);
  });
});

describe('trash purge', () => {
  test('[entity-t245] removes what was trashed before the cutoff, with its cascade', async () => {
    const worker = new EntityWorker({ purgesTrash: false });
    await worker.start();
    await baskets.insert({ id: 'b1' });
    await basketItems.insert({ id: 'i1', basket: { id: 'b1' } });
    await baskets.trash('b1');
    await settle();
    const items = recordStores.get().collection('basket_items');
    assert.notEqual((await items.get('t1::i1'))?.value['_trashId'], undefined);
    // Within the retention (30 days) nothing goes.
    assert.equal(await baskets.purgeTrash(), 0);
    assert.equal(await baskets.purgeTrash(new Date(Date.now() + 1000)), 1);
    await settle();
    assert.equal(await recordStores.get().collection('baskets').get('t1::b1'), undefined);
    assert.equal(await items.get('t1::i1'), undefined);
    assert.equal(
      await recordStores.get().collection('trashes').count([], { isConsistent: true }),
      0,
    );
    await worker.stop();
  });

  test('[entity-t246] a record recovered or trashed again since stays', async () => {
    await baskets.insert({ id: 'b2' });
    const first = await baskets.trash('b2');
    await baskets.recover(first);
    await baskets.insert({ id: 'b3' });
    await baskets.trash('b3');
    const later = new Date(Date.now() + 1000);
    // A trash record whose record moved on to another trash.
    await recordStores
      .get()
      .collection('trashes')
      .insert('t1::old', {
        id: 'old',
        entity: 'test.refs.Basket',
        ids: ['b3'],
        count: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        tenant: { id: 't1' },
      });
    assert.equal(await baskets.purgeTrash('2026-02-01T00:00:00.000Z'), 1);
    assert.equal((await baskets.find('b2'))?.['id'], 'b2');
    assert.notEqual(await recordStores.get().collection('baskets').get('t1::b3'), undefined);
    const worker = new EntityWorker();
    await worker.start();
    await worker.stop();
    assert.equal(await worker.purgeTrash(), 0);
    assert.equal(await baskets.purgeTrash(later), 1);
    assert.equal(await recordStores.get().collection('baskets').get('t1::b3'), undefined);
  });
});
