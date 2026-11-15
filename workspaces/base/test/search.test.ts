import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Field, hub, type DeveloperError } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { brokerHubTopics, brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache, CacheUnavailableError } from '@leyyo/cache';
import type { Repo } from '@leyyo/entity';
import {
  entities,
  Entity,
  entityContext,
  entityMeta,
  EntitySearchFeeder,
  entityStores,
  FilterFieldError,
  OutboxRelay,
  RecordBehindError,
  Relation,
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
import { repoOf, drainOutbox } from '@leyyo/entity/testing';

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

/** Relations of every kind to two targets, for one read per target. */
@Entity('test.search.Kit', { isolation: ['tenant'], mode: 'historical' })
class Kit {
  @Field('text') id!: string;
  @Field('text') @Search('high') name!: string;
  @Field('object | undefined') @Relation(() => Brand) maker?: { id: string };
  @Field('object[] | undefined') @Relation(() => Brand, { isMany: true }) partners?: unknown;
  @Field('object[] | undefined') @Relation(() => Tag, { isMany: true }) tags?: unknown;
}

const repo = (cls: new () => object, collection: string): Repo =>
  repoOf(cls, { collection, cache: 'main' });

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
  await drainOutbox(relay, () => broker.drain());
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
  hub.useTopics(brokerHubTopics(broker));
  await hub.start();
  feeder = new EntitySearchFeeder();
  await feeder.start();
}, 180_000);

afterAll(async () => {
  await feeder.stop();
  await hub.stop();
  hub.$testReset();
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
const meili = testTool.envOf('SEARCH_MEILI');

describe.skipIf(meili['url'] === undefined)('[14.4] Meilisearch', () => {
  searchFlow('14.4', () =>
    SearchMeili.create()
      .configure({ url: meili['url'] ?? '', apiKey: meili['apiKey'] })
      .attach(),
  );
});

describe('[14.5] hook levels', () => {
  /** A hook that records the ids of the documents it gets. */
  const recorder = (): { hook: EntityHook; ids: string[] } => {
    const ids: string[] = [];
    return {
      ids,
      hook: {
        documentUpserted: (d) => {
          ids.push(d.id);
          return Promise.resolve();
        },
        documentDeleted: () => Promise.resolve(),
      },
    };
  };

  it('[14.5.1] a model with hooks of its own sends only to them, the others to the defaults', async () => {
    const all = recorder();
    const mine = recorder();
    entities.hook(all.hook);
    entities.hook(mine.hook, { models: [Product] });
    const brand = await brands.insert({ name: 'Bosch' });
    const product = await products.insert({ name: 'Grinder', brand: { id: brand['id'] } });
    await settle();
    expect(mine.ids).toEqual([product['id']]);
    expect(all.ids).toEqual([brand['id']]);
    await products.remove(product['id'] as string);
    await brands.remove(brand['id'] as string);
    await settle();
  });

  it('[14.5.2] a default with override takes every model and skips their own hooks', async () => {
    const all = recorder();
    const mine = recorder();
    const over = recorder();
    entities.hook(all.hook);
    entities.hook(mine.hook, { models: [Product] });
    entities.hook(over.hook, { override: true });
    const brand = await brands.insert({ name: 'Makita' });
    const product = await products.insert({ name: 'Sander', brand: { id: brand['id'] } });
    await settle();
    expect(mine.ids).toEqual([]);
    expect(over.ids).toEqual(expect.arrayContaining([brand['id'], product['id']]));
    expect(all.ids).toEqual([brand['id']]);
    await products.remove(product['id'] as string);
    await brands.remove(brand['id'] as string);
    await settle();
  });

  it('[14.5.3] each model is searched in the index of its own hooks, else of the defaults', async () => {
    const shared = await openEngine(SearchMemory.create('shared').configure({}).attach());
    const own = await openEngine(SearchMemory.create('own').configure({}).attach());
    entities.hook(searchIndexHook(shared, { index: 'entity_search_shared' }));
    entities.hook(searchIndexHook(own, { index: 'entity_search_own' }), { models: [Product] });
    const brand = await brands.insert({ name: 'Hilti' });
    const product = await products.insert({ name: 'Hammer drill', brand: { id: brand['id'] } });
    await settle();
    expect(await found('hammer')).toEqual([product['id']]);
    expect(
      (await brands.list({ query: 'hilti' })).items.map((b) => (b as { id: string }).id),
    ).toEqual([brand['id']]);
    expect(await own.count('entity_search_own')).toBe(1);
    expect(await shared.count('entity_search_shared')).toBe(1);
    await products.remove(product['id'] as string);
    await brands.remove(brand['id'] as string);
    await settle();
  });

  it('[14.5.4] override is for the defaults, and a model has one answering hook', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    expect(
      testTool.codeOf(() => {
        entities.hook({}, { models: [Product], override: true });
      }),
    ).toBe('leyyo.entity.invalid-hook');
    entities.hook(searchIndexHook(engine, { index: 'a' }), { models: [Product] });
    expect(
      testTool.codeOf(() => {
        entities.hook(searchIndexHook(engine, { index: 'b' }), { models: [Product] });
      }),
    ).toBe('leyyo.entity.search-answered-twice');
    expect(
      testTool.codeOf(() => {
        entities.hook(searchIndexHook(engine, { index: 'c' }));
      }),
    ).toBeUndefined();
  });
});

describe('[14.6] without a broker', () => {
  it('[14.6.1] the relay hands the events to a feeder of the process', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    entities.hook(searchIndexHook(engine, { index: 'entity_search_local' }));
    const local = new OutboxRelay({ handlers: [new EntitySearchFeeder()] });
    const product = await products.insert({ name: 'Local lamp' });
    await drainOutbox(local);
    expect(await found('lamp')).toEqual([product['id']]);
    await products.remove(product['id'] as string);
    await drainOutbox(local);
    expect(await found('lamp')).toEqual([]);
  });
});

describe('[14.7] relations of a search document', () => {
  it('[14.7.1] are read once per target over every field, all targets at the same time', async () => {
    const kits = repo(Kit, 'products');
    const [a, b, c] = await Promise.all(
      ['A', 'B', 'C'].map((name) => brands.insert({ name: `Brand ${name}` })),
    );
    const [red, blue] = await Promise.all(['Red', 'Blue'].map((name) => tags.insert({ name })));
    const kit = await kits.insert({
      name: 'Kit',
      maker: { id: a?.['id'] },
      partners: [{ id: b?.['id'] }, { id: c?.['id'] }, { id: a?.['id'] }],
      tags: [{ id: red?.['id'] }, { id: blue?.['id'] }],
    });
    const conn = cache.get('main');
    const many = vi.spyOn(conn, 'getMany');
    const one = vi.spyOn(conn, 'get');
    const doc = await kits.searchDocument(kit);
    expect(many.mock.calls.map((call) => call[0].length).sort()).toEqual([2, 3]);
    expect(one).not.toHaveBeenCalled();
    many.mockRestore();
    one.mockRestore();
    expect(doc.data).toMatchObject({
      maker: { id: a?.['id'], name: 'Brand A' },
      partners: [
        { id: b?.['id'], name: 'Brand B' },
        { id: c?.['id'], name: 'Brand C' },
        { id: a?.['id'], name: 'Brand A' },
      ],
      tags: [
        { id: red?.['id'], name: 'Red' },
        { id: blue?.['id'], name: 'Blue' },
      ],
    });
    const gone = await kits.searchDocument({ ...kit, maker: { id: 'gone' } });
    expect(gone.data['maker']).toEqual({ id: 'gone' });
  });
});

describe('[14.8] late events', () => {
  it('[14.8.1] a record-trashed that comes again after the recover leaves the live record in search', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    entities.hook(searchIndexHook(engine, { index: 'entity_search_late' }));
    const product = await products.insert({ name: 'Late anvil' });
    const id = product['id'] as string;
    await settle();
    const trashId = await products.trash(id);
    await settle();
    expect(await found('anvil')).toEqual([]);
    await products.recover(trashId);
    await settle();
    expect(await found('anvil')).toEqual([id]);
    // The trash event once more, late (a redelivery): the record is live, so it stays.
    await feeder.handle('test.search.product.record-trashed', {
      entity: 'test.search.Product',
      id,
      revision: 2,
      isolation: { tenant: 't1' },
      trashId,
    });
    expect(await found('anvil')).toEqual([id]);
    await products.remove(id);
    await settle();
    expect(await found('anvil')).toEqual([]);
  });

  it('[14.8.2] a cache that missed the retire of a write never feeds the older copy', async () => {
    const got: EntitySearchDocument[] = [];
    entities.hook({
      documentUpserted: (d) => {
        got.push(d);
        return Promise.resolve();
      },
      documentDeleted: () => Promise.resolve(),
    });
    const product = await products.insert({ name: 'Old hammer' });
    const id = product['id'] as string;
    await settle();
    await products.get(id);
    // A blip of the cache: the update's retire is lost, the cache keeps revision 1.
    vi.spyOn(cache.get('main'), 'retire').mockRejectedValueOnce(new CacheUnavailableError());
    await products.update(id, { name: 'New hammer' });
    got.length = 0;
    await feeder.handle('entity.record-written', {
      entity: 'test.search.Product',
      id,
      revision: 2,
      isolation: { tenant: 't1' },
    });
    expect(got.map((d) => [d.revision, d.data['name']])).toEqual([[2, 'New hammer']]);
    await products.remove(id);
    await settle();
  });

  it('[14.8.3] an insert whose "not found" stayed in the cache is fed; a store behind the event is tried again', async () => {
    const got: EntitySearchDocument[] = [];
    entities.hook({
      documentUpserted: (d) => {
        got.push(d);
        return Promise.resolve();
      },
      documentDeleted: () => Promise.resolve(),
    });
    const product = await products.insert({ name: 'Ghost chisel' });
    const id = product['id'] as string;
    await settle();
    // The cache says "not found" for a record the store has (a lost retire of its insert).
    const conn = cache.get('main');
    const getMany = conn.getMany.bind(conn);
    const get = conn.get.bind(conn);
    const mark = `:@:{${encodeURIComponent(id)}}`;
    vi.spyOn(conn, 'get').mockImplementation(async (key: string) =>
      key.endsWith(mark) ? '!' : get(key),
    );
    vi.spyOn(conn, 'getMany').mockImplementation(async (keys: readonly string[]) => {
      const values = await getMany(keys);
      return keys.map((k, at) => (k.endsWith(mark) ? '!' : values[at]));
    });
    got.length = 0;
    const event = { entity: 'test.search.Product', id, isolation: { tenant: 't1' } };
    await feeder.handle('entity.record-written', { ...event, revision: 1 });
    expect(got.map((d) => d.id)).toEqual([id]);
    // An event newer than what the store gives: rejected, so it is delivered again.
    await expect(
      feeder.handle('entity.record-written', { ...event, revision: 5 }),
    ).rejects.toBeInstanceOf(RecordBehindError);
    vi.restoreAllMocks();
    await products.remove(id);
    await settle();
  });
});
