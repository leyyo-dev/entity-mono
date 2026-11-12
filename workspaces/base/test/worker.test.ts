import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Field, hub } from '@leyyo/core';
import { brokerHubTopics, brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import {
  Entity,
  entityContext,
  entityMeta,
  EntityWorker,
  Enum,
  OutboxRelay,
  Relation,
  Repo,
  repositories,
  Unique,
  type EntityDocument,
  entityStores,
} from '@leyyo/entity';
import { applySchema, openStores } from './stores.ts';

// samet-define:literal
const RegionItems = ['europe', 'asia'] as const;

@Entity('test.worker.Country', { mode: 'current' })
class Country {
  @Field('text') id!: string;
  @Field('object') @Enum(RegionItems, { inPortion: true }) region!: { id: string };
}

@Entity('test.worker.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('text') id!: string;
  @Field('object') @Relation(() => Country, { inPortion: true }) country!: { id: string };
}

@Entity('test.worker.Product', { isolation: ['tenant'], mode: 'current' })
class Product {
  @Field('text') id!: string;
  @Field('object') @Relation(() => Brand, { onDelete: 'mark' }) brand!: { id: string };
}

@Entity('test.worker.Order', { isolation: ['tenant'], mode: 'current' })
class Order {
  @Field('text') id!: string;
}

@Entity('test.worker.OrderLine', { isolation: ['tenant'], mode: 'current' })
class OrderLine {
  @Field('text') id!: string;
  @Field('text') @Unique() code!: string;
  @Field('object') @Relation(() => Order, { onDelete: 'cascade' }) order!: { id: string };
}

@Entity('test.worker.Shop', { isolation: ['tenant'], mode: 'current' })
class Shop {
  @Field('text') id!: string;
  @Field('object[]')
  @Relation(() => Country, { isMany: true, inPortion: true, onDelete: 'mark' })
  countries!: { id: string }[];
}

@Entity('test.worker.Mall', { isolation: ['tenant'], mode: 'current' })
class Mall {
  @Field('text') id!: string;
  @Field('object[]') @Relation(() => Shop, { isMany: true }) shops!: { id: string }[];
}

// A source reached only through a historical hop, with the default onDelete (keep).
@Entity('test.worker.Supplier', { mode: 'current' })
class Supplier {
  @Field('text') id!: string;
}

@Entity('test.worker.Invoice', { mode: 'historical' })
class Invoice {
  @Field('text') id!: string;
  @Field('object') @Relation(() => Supplier) supplier!: { id: string };
}

const repo = (cls: new () => object, collection: string, ids?: 'given'): Repo => {
  const Named = class extends Repo {
    constructor() {
      super(cls, { collection, cache: 'main', ...(ids === undefined ? {} : { ids }) });
    }
  };
  return new Named();
};

let tenant = 't1';
let countries: Repo;
let brands: Repo;
let products: Repo;
let orders: Repo;
let lines: Repo;
let relay: OutboxRelay;
let shops: Repo;
let malls: Repo;

/** Publishes what waits in the outbox and lets the worker handle it, until nothing is left. */
async function settle(broker: BrokerMemory): Promise<void> {
  while ((await relay.runOnce()) > 0) {
    await broker.drain();
  }
}

let broker: BrokerMemory;
let closeStores: () => Promise<void>;
let worker: EntityWorker;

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
      'trashes',
      'outbox',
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
  relay = new OutboxRelay({ broker });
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
  entityStores.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[8.1] propagation', () => {
  it('[8.1.1] a changed portion reaches every owner that follows it, in every tenant', async () => {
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
        expect(now['brand']).toMatchObject({ country: { id: 'TR', region: { id: 'asia' } } });
        expect(now['_revision']).toBe((p['_revision'] as number) + 1);
        expect(now['updatedAt']).toBe(p['updatedAt']);
      }
      const brand = await brands.get((mine[0]?.['brand'] as { id: string }).id);
      expect(brand['country']).toEqual({ id: 'TR', region: { id: 'asia' } });
    }
  });
});

describe('[8.2] mark', () => {
  it('[8.2.1] a trashed source marks its owners, and recover takes the mark away', async () => {
    tenant = 't1';
    const brand = await brands.insert({ country: { id: 'TR' } });
    const product = await products.insert({ brand: { id: brand['id'] } });
    const trashId = await brands.trash(brand['id'] as string);
    await settle(broker);
    expect((await products.get(product['id'] as string))['brand']).toMatchObject({
      id: brand['id'],
      _trashId: trashId,
    });

    await brands.recover(trashId);
    await settle(broker);
    const after = await products.get(product['id'] as string);
    expect(after['brand']).toEqual({ id: brand['id'], country: brand['country'] });
  });
});

describe('[8.3] cascade', () => {
  it('[8.3.1] the lines follow their order to the trash, back, and away', async () => {
    tenant = 't1';
    const order = await orders.insert({});
    const made: EntityDocument[] = [];
    for (let i = 0; i < 5; i++) {
      made.push(await lines.insert({ code: `L-${String(i)}`, order: { id: order['id'] } }));
    }
    const ids = made.map((l) => l['id'] as string);

    const trashId = await orders.trash(order['id'] as string);
    await settle(broker);
    expect(await lines.getMany(ids)).toEqual(ids.map(() => undefined));
    // Their unique values are free while they are in the trash.
    const other = await orders.insert({});
    const taken = await lines.insert({ code: 'L-0', order: { id: other['id'] } });

    await orders.recover(trashId);
    await settle(broker);
    const back = await lines.getMany(ids);
    expect(back.map((l) => l?.['id'])).toEqual([undefined, ...ids.slice(1)]);

    await lines.remove(taken['id'] as string);
    await orders.remove(order['id'] as string);
    await settle(broker);
    expect(await lines.find(ids[1] ?? '')).toBeUndefined();
    await expect(lines.recover(trashId)).rejects.toThrow();
  });
});

describe('[8.4] lists', () => {
  it('[8.4.1] a changed portion reaches its elements in lists, two lists deep; the others stay', async () => {
    tenant = 't1';
    await countries.insert({ id: 'DE', region: { id: 'europe' } });
    await countries.insert({ id: 'FR', region: { id: 'europe' } });
    const shop = await shops.insert({ countries: [{ id: 'FR' }, { id: 'DE' }] });
    const mall = await malls.insert({ shops: [{ id: shop['id'] }] });
    await countries.update('DE', { region: { id: 'asia' } });
    await settle(broker);

    expect((await shops.get(shop['id'] as string))['countries']).toEqual([
      { id: 'FR', region: { id: 'europe' } },
      { id: 'DE', region: { id: 'asia' } },
    ]);
    expect((await malls.get(mall['id'] as string))['shops']).toEqual([
      {
        id: shop['id'],
        countries: [
          { id: 'FR', region: { id: 'europe' } },
          { id: 'DE', region: { id: 'asia' } },
        ],
      },
    ]);
  });

  it('[8.4.2] a trashed source marks only its own element of a list, and recover unmarks it', async () => {
    tenant = 't1';
    const shop = await shops.insert({ countries: [{ id: 'FR' }, { id: 'DE' }] });
    const trashId = await countries.trash('FR');
    await settle(broker);
    expect((await shops.get(shop['id'] as string))['countries']).toEqual([
      { id: 'FR', region: { id: 'europe' }, _trashId: trashId },
      { id: 'DE', region: { id: 'asia' } },
    ]);
    await countries.recover(trashId);
    await settle(broker);
    expect((await shops.get(shop['id'] as string))['countries']).toEqual([
      { id: 'FR', region: { id: 'europe' } },
      { id: 'DE', region: { id: 'asia' } },
    ]);
  });
});

describe('[8.5] topics', () => {
  it('[8.5.1] the worker needs a portion topic only for a current path, delete topics only when an owner acts', async () => {
    await hub.whenSynced();
    const topics = hub.topics;
    // The shared topics.
    expect(topics).toEqual(
      expect.arrayContaining([
        'entity.record-written',
        'entity.schema-outdated',
        'entity.exchange-outdated',
      ]),
    );
    // Sources of a current path; Country and Brand also have owners that mark, Order owners that cascade.
    for (const source of ['country', 'brand', 'order', 'shop']) {
      expect(topics).toContain(`test.worker.${source}.portion-changed`);
    }
    for (const source of ['country', 'brand', 'order']) {
      for (const event of ['record-trashed', 'record-recovered', 'record-removed']) {
        expect(topics).toContain(`test.worker.${source}.${event}`);
      }
    }
    // Mall keeps its shops when one is deleted.
    expect(topics).not.toContain('test.worker.shop.record-trashed');
    // Supplier is reached only through a historical hop of Invoice, which keeps it when deleted.
    expect(
      entityMeta
        .graph()
        .pathsTo(Supplier)
        .map((p) => p.owner),
    ).toEqual([Invoice]);
    expect(topics.filter((t) => t.startsWith('test.worker.supplier.'))).toEqual([]);
    // Owners that nothing points to have no topics of their own.
    expect(topics.filter((t) => t.startsWith('test.worker.mall.'))).toEqual([]);
    // What the worker needs is what the hub subscribed.
    expect(topics).toEqual(expect.arrayContaining([...worker.topics]));
  });
});
