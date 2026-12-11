import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { Field } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import type { MoneyDimension } from '@leyyo/entity-types';
import type { Repo } from '@leyyo/entity';
import {
  entities,
  Entity,
  entityContext,
  EntitySearchFeeder,
  EntityWorker,
  Enum,
  Exchange,
  recordFeeds,
  Relation,
  repositories,
  Search,
  searchIndexHook,
  type EntityDocument,
  type EntityEventData,
  type OutboxHandler,
} from '@leyyo/entity';
import { recordStores, type StoreCollection } from '@leyyo/record';
import { SearchMemory, searches } from '@leyyo/search';
import { applySchema, openStores } from './stores.ts';
import { repoOf, drainOutbox } from '@leyyo/entity/testing';
import { EntityOutbox } from '@leyyo/entity/outbox';
import type { Outbox } from '@leyyo/outbox';

// leyyo-define:literal
const RegionItems = ['europe', 'asia'] as const;

@Entity('test.feeds.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Enum(RegionItems, { inRef: true })
  region!: { id: string };
}

@Entity('test.feeds.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Country, { inRef: true })
  country!: { id: string };
}

@Entity('test.feeds.Product', { isolation: ['tenant'], mode: 'current' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Brand, { onDelete: 'mark' })
  brand!: { id: string };
  @Field('object | undefined')
  @Exchange()
  price?: MoneyDimension;
}

// Version 1 had `title`; 2 renamed it to `label`.
@Entity('test.feeds.Item', {
  isolation: ['tenant'],
  mode: 'current',
  schema: 2,
  upgrades: {
    2: (d) => {
      d['label'] = d['title'];
      delete d['title'];
    },
  },
})
class Item {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  label!: string;
}

const repo = (cls: new () => object, collection: string): Repo =>
  repoOf(cls, { collection, cache: 'main', ids: 'given' });

/** What one unit of a currency is worth in TRY, on every day. */
const IN_TRY: Record<string, number> = { try: 1, usd: 35, eur: 40, gbp: 46 };

/** The `entity.record-written` events handed to the feed, in order. */
const written: EntityEventData[] = [];
const recorder: OutboxHandler = {
  handle: (topic, data) => {
    if (topic === 'entity.record-written') {
      written.push(data as EntityEventData);
    }
    return Promise.resolve();
  },
};

let currencies = ['try', 'usd'];
let countries: Repo;
let brands: Repo;
let products: Repo;
let items: Repo;
let itemCol: StoreCollection;
let relay: Outbox;
let closeStores: () => Promise<void>;
let unfollow: (() => void)[] = [];

/** Hands what waits in the outbox to the worker and the feed, until nothing is left. */
async function settle(): Promise<void> {
  await drainOutbox(relay);
}

/** The ids of the records of an entity that `entity.record-written` named, sorted. */
function writtenIds(entity: string): string[] {
  return written
    .filter((d) => d.entity === entity)
    .map((d) => d.id)
    .sort();
}

/** Follows the entities with a feed until the end of the test. */
function follow(...classes: (new () => object)[]): void {
  for (const cls of classes) {
    unfollow.push(recordFeeds.follow(`test.feeds.${cls.name}`));
  }
}

/** A record as an old deploy stored it. */
async function stored(tenant: string, id: string, doc: EntityDocument): Promise<void> {
  await itemCol.insert(`${tenant}::${id}`, {
    id,
    tenant: { id: tenant },
    updatedAt: '2026-01-01T00:00:00.000Z',
    _revision: 1,
    ...doc,
  });
}

beforeAll(async () => {
  closeStores = await openStores(
    ['countries', 'brands', 'products', 'items', 'trashes', 'outbox'],
    'feeds',
  );
  entityContext.use({
    user: () => 'u-1',
    isolation: { tenant: () => 't1' },
    exchange: {
      get currencies() {
        return currencies;
      },
      rates: (_day, from) => {
        const base = IN_TRY[from];
        return Promise.resolve(
          base === undefined
            ? undefined
            : Object.fromEntries(Object.entries(IN_TRY).map(([c, inTry]) => [c, base / inTry])),
        );
      },
    },
  });
  countries = repo(Country, 'countries');
  brands = repo(Brand, 'brands');
  products = repo(Product, 'products');
  items = repo(Item, 'items');
  itemCol = recordStores.get().collection('items');
  await applySchema();
  relay = EntityOutbox.create('relay-1')
    .configure({ handlers: [new EntityWorker({ batchSize: 2 }), recorder] })
    .attach();
  await countries.insert({ id: 'TR', region: { id: 'europe' } });
  await brands.insert({ id: 'b1', country: { id: 'TR' } });
  await brands.insert({ id: 'b2', country: { id: 'TR' } });
  for (const id of ['p1', 'p2', 'p3']) {
    await products.insert({
      id,
      brand: { id: 'b1' },
      price: { currency: { id: 'usd' }, amount: 2 },
    });
  }
  await products.insert({ id: 'p4', brand: { id: 'b2' } });
  await settle();
}, 60_000);

afterAll(async () => {
  await closeStores();
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

afterEach(() => {
  for (const stop of unfollow) {
    stop();
  }
  unfollow = [];
  written.length = 0;
  entities.$testReset();
  searches.$testReset();
});

describe('the bulk writes of the workers, for a followed entity', () => {
  test('[entity-t159] a ref refresh leaves one event per changed owner; an entity not followed none', async () => {
    follow(Product);
    await countries.update('TR', { region: { id: 'asia' } });
    await settle();
    testMatch.same(writtenIds('test.feeds.Product'), ['p1', 'p2', 'p3', 'p4']);
    testMatch.same(writtenIds('test.feeds.Brand'), []);
    const p1 = await products.get('p1');
    testMatch.same(p1['brand'], { id: 'b1', country: { id: 'TR', region: { id: 'asia' } } });
    // Each event names the revision the refresh wrote.
    assert.equal(written.find((d) => d.id === 'p1')?.revision, p1._revision);
    testMatch.same(written.find((d) => d.id === 'p1')?.isolation, { tenant: 't1' });
  });

  test('[entity-t160] a mark and its removal leave one event per owner of the source', async () => {
    follow(Product);
    const trashId = await brands.trash('b1');
    await settle();
    testMatch.same(writtenIds('test.feeds.Product'), ['p1', 'p2', 'p3']);
    assert.equal(((await products.get('p2'))['brand'] as EntityDocument)['_trashId'], trashId);
    written.length = 0;
    await brands.recover(trashId);
    await settle();
    testMatch.same(writtenIds('test.feeds.Product'), ['p1', 'p2', 'p3']);
    assert.equal(((await products.get('p2'))['brand'] as EntityDocument)['_trashId'], undefined);
  });

  test('[entity-t161] an exchange fill leaves one event per filled record', async () => {
    follow(Product);
    currencies = [...currencies, 'eur'];
    assert.equal(await products.requestExchange(), true);
    await settle();
    testMatch.same(writtenIds('test.feeds.Product'), ['p1', 'p2', 'p3']);
    testMatch.like((await products.get('p3'))['price'], { values: { usd: 2, eur: 1.75 } });
  });

  test('[entity-t162] setInternal leaves an event; without a feed it leaves none', async () => {
    await products.setInternal('p4', '_auth', { owner: 'us.ada' });
    await settle();
    testMatch.same(written, []);
    follow(Product);
    const p4 = await products.setInternal('p4', '_auth', { owner: 'us.eve' });
    await settle();
    testMatch.same(written, [
      {
        entity: 'test.feeds.Product',
        id: 'p4',
        revision: p4._revision,
        isolation: { tenant: 't1' },
      },
    ]);
    testMatch.same((await products.get('p4'))['_auth'], { owner: 'us.eve' });
  });

  test('[entity-t163] the upgrade of stored records leaves one event per live record, none for the trash', async () => {
    follow(Item);
    await stored('t1', 'i1', { title: 'One' });
    await stored('t2', 'i2', { title: 'Two' });
    await stored('t2', 'i3', { title: 'Three', _trashId: 'x' });
    assert.equal(await items.upgradeStored(), 3);
    await settle();
    testMatch.same(writtenIds('test.feeds.Item'), ['i1', 'i2']);
    testMatch.same(written.find((d) => d.id === 'i2')?.isolation, { tenant: 't2' });
    assert.equal((await items.get('i1'))['label'], 'One');
  });
});

describe('the bulk writes of the workers, for search', () => {
  test('[entity-t164] an upgraded record is found in search by its new value', async () => {
    const engine = SearchMemory.create().configure({}).attach();
    await engine.connect();
    entities.hook(searchIndexHook(engine, { index: 'entity_feeds' }));
    const local = EntityOutbox.create('relay-2')
      .configure({ handlers: [new EntitySearchFeeder()] })
      .attach();
    await stored('t1', 'i4', { title: 'Copper kettle' });
    assert.equal(await items.upgradeStored(), 1);
    await drainOutbox(local);
    const page = await items.list({ query: 'kettle' });
    testMatch.same(
      page.items.map((i) => (i as { id: string }).id),
      ['i4'],
    );
  });
});
