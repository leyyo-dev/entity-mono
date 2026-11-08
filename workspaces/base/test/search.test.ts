import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Field, type DeveloperError } from '@leyyo/core';
import { brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import {
  entities,
  Entity,
  entityContext,
  entityMeta,
  EntitySearchFeeder,
  entityStores,
  FilterFieldError,
  OutboxRelay,
  Relation,
  Repo,
  repositories,
  Search,
  searchIndexHook,
  Sortable,
  type EntityHook,
  type EntitySearchDocument,
} from '@leyyo/entity';
import { SearchMemory, searches, type SearchBase } from '@leyyo/search';
import { SearchMeili } from '@leyyo/search-meili';
import { openStores } from './stores.ts';

@Entity('test.search.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('text') id!: string;
  @Field('text') @Search('high') name!: string;
}

@Entity('test.search.Product', { isolation: ['tenant'], mode: 'current' })
class Product {
  @Field('text') id!: string;
  @Field('text') @Search('high') @Sortable() name!: string;
  @Field('text | undefined') @Search('middle') code?: string;
  @Field('text | undefined') note?: string;
  @Field('object | undefined') @Relation(() => Brand) @Search('middle') brand?: { id: string };
}

@Entity('test.search.Tag', { isolation: ['tenant'] })
class Tag {
  @Field('text') id!: string;
  @Field('text') name!: string;
}

const repo = (cls: new () => object, collection: string): Repo => {
  const Named = class extends Repo {
    constructor() {
      super(cls, { collection, cache: 'main' });
    }
  };
  return new Named();
};

let tenant = 't1';
let brands: Repo;
let products: Repo;
let tags: Repo;
let broker: BrokerMemory;
let relay: OutboxRelay;
let feeder: EntitySearchFeeder;
let closeStores: () => Promise<void>;

/** Publishes what waits in the outbox and lets the feeder handle it, until nothing is left. */
async function settle(): Promise<void> {
  while ((await relay.runOnce()) > 0) {
    await broker.drain();
  }
}

/** The ids of a search of products, in the order they come back. */
async function found(query: string, scope?: 'all' | 'suggest'): Promise<string[]> {
  const page = await products.list({ query }, scope === undefined ? {} : { scope });
  return page.items.map((p) => (p as { id: string }).id);
}

/** An open search engine. */
async function openEngine(engine: SearchBase): Promise<SearchBase> {
  await engine.connect();
  return engine;
}

beforeAll(async () => {
  closeStores = await openStores(['brands', 'products', 'tags', 'trashes', 'outbox'], 'search');
  broker = BrokerMemory.create().configure({}).attach();
  await broker.connect();
  entityContext.use({ user: () => 'u-1', isolation: { tenant: () => tenant } });
  brands = repo(Brand, 'brands');
  products = repo(Product, 'products');
  tags = repo(Tag, 'tags');
  relay = new OutboxRelay({ broker });
  feeder = new EntitySearchFeeder({ broker });
  await feeder.start();
}, 180_000);

afterAll(async () => {
  await feeder.stop();
  await closeStores();
  entityStores.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

afterEach(() => {
  entities.$testReset();
  searches.$testReset();
  tenant = 't1';
});

describe('[14.1] model', () => {
  it('[14.1.1] the levels of the fields become the paths of the search document', () => {
    expect(entityMeta.of(Product).search).toEqual({
      high: ['name'],
      middle: ['code', 'brand.name'],
    });
    expect(entityMeta.of(Tag).search).toEqual({ high: [], middle: [] });
  });

  it('[14.1.2] a search text needs @Search fields and a hook that answers', async () => {
    await expect(tags.list({ query: 'x' })).rejects.toBeInstanceOf(FilterFieldError);
    await expect(products.list({ query: 'x' })).rejects.toMatchObject({
      code: 'leyyo.entity.no-search',
    });
  });

  it('[14.1.3] only one attached hook answers searches', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    entities.hook(searchIndexHook(engine));
    entities.hook({ announced: () => undefined });
    let error: DeveloperError | undefined;
    try {
      entities.hook(searchIndexHook(engine, { index: 'other' }));
    } catch (e) {
      error = e as DeveloperError;
    }
    expect(error?.code).toBe('leyyo.entity.search-answered-twice');
  });
});

/** The flow of a search index: writes, searches, isolation, trash, recover, remove, reindex. */
function searchFlow(prefix: string, makeEngine: () => SearchBase): void {
  it(`[${prefix}.1] writes reach the index through the outbox and are found by their texts`, async () => {
    const engine = await openEngine(makeEngine());
    entities.hook(searchIndexHook(engine, { index: `entity_search_${prefix.replace('.', '_')}` }));
    const acme = await brands.insert({ name: 'Acme' });
    const phone = await products.insert({
      name: 'Smart phone',
      code: 'SP-1',
      brand: { id: acme['id'] },
    });
    const case_ = await products.insert({
      name: 'Phone case',
      note: 'leather',
      brand: { id: acme['id'] },
    });
    await settle();
    expect(await found('phone')).toHaveLength(2);
    expect(await found('acme')).toEqual(expect.arrayContaining([phone['id'], case_['id']]));
    expect(await found('leather')).toEqual([case_['id']]);
    // The pair search looks at high and middle only.
    expect(await found('leather', 'suggest')).toEqual([]);
    expect(await found('SP-1', 'suggest')).toEqual([phone['id']]);

    tenant = 't2';
    expect(await found('phone')).toEqual([]);
    tenant = 't1';

    await products.update(phone['id'] as string, { name: 'Smart watch' });
    await settle();
    expect(await found('watch')).toEqual([phone['id']]);
    expect(await found('phone')).toEqual([case_['id']]);

    const trashId = await products.trash(case_['id'] as string);
    await settle();
    expect(await found('leather')).toEqual([]);
    await products.recover(trashId);
    await settle();
    expect(await found('leather')).toEqual([case_['id']]);
    await products.remove(case_['id'] as string);
    await settle();
    expect(await found('leather')).toEqual([]);

    expect(await products.reindex()).toBe(1);
    const page = await products.list({
      query: 'watch',
      orderBy: [{ name: 'name', direction: 'asc' }],
    });
    expect(page.pagination.total).toBe(1);
    await products.remove(phone['id'] as string);
    await brands.remove(acme['id'] as string);
    await settle();
  });
}

describe('[14.2] memory index', () => {
  searchFlow('14.2', () => SearchMemory.create().configure({}).attach());
});

describe('[14.3] documents', () => {
  it('[14.3.1] carry the relations as search pairs and a hook gets them awaited', async () => {
    const got: EntitySearchDocument[] = [];
    const hook: EntityHook = {
      documentUpserted: (d) => {
        got.push(d);
        return Promise.resolve();
      },
      documentDeleted: () => Promise.resolve(),
    };
    entities.hook(hook);
    const acme = await brands.insert({ name: 'Acme' });
    const product = await products.insert({ name: 'Drill', brand: { id: acme['id'] } });
    await settle();
    const doc = got.find((d) => d.id === product['id']);
    expect(doc).toMatchObject({
      entity: 'test.search.Product',
      isolation: { tenant: 't1' },
      revision: 1,
      high: ['name'],
      middle: ['code', 'brand.name'],
      data: { name: 'Drill', brand: { id: acme['id'], name: 'Acme' } },
    });
    await products.remove(product['id'] as string);
    await brands.remove(acme['id'] as string);
    await settle();
  });

  it('[14.3.2] a failing hook rejects, so the broker retries the event', async () => {
    entities.hook({ documentUpserted: () => Promise.reject(new Error('down')) });
    const product = await products.insert({ name: 'Saw' });
    await expect(
      feeder.handle('entity.record-written', {
        urn: '',
        entity: 'test.search.Product',
        id: product['id'] as string,
        revision: 1,
        isolation: { tenant: 't1' },
      }),
    ).rejects.toThrow('down');
    entities.$testReset();
    await products.remove(product['id'] as string);
    await settle();
  });

  it('[14.3.3] an older revision never replaces a newer one in the index', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    const hook = searchIndexHook(engine, { index: 'entity_search_revisions' });
    const base = {
      entity: 'test.search.Product',
      id: 'p1',
      isolation: { tenant: 't1' },
      high: ['name'],
      middle: [],
    };
    await hook.documentUpserted?.({ ...base, revision: 2, data: { name: 'New' } });
    await hook.documentUpserted?.({ ...base, revision: 1, data: { name: 'Old' } });
    const result = await hook.searchIds?.({
      entity: base.entity,
      isolation: base.isolation,
      query: 'new',
      scope: 'all',
      limit: 10,
    });
    expect(result).toEqual({ ids: ['p1'], more: false });
  });
});

// Runs against Meilisearch when SEARCH_MEILI_URL is set (with SEARCH_MEILI_API_KEY); skipped
// otherwise.
const meiliUrl = process.env['SEARCH_MEILI_URL'];

describe.skipIf(meiliUrl === undefined)('[14.4] Meilisearch', () => {
  searchFlow('14.4', () =>
    SearchMeili.create()
      .configure({ url: meiliUrl ?? '', apiKey: process.env['SEARCH_MEILI_API_KEY'] })
      .attach(),
  );
});
