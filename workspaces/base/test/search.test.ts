import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  asl,
  Field,
  fieldGuard,
  Fqn,
  getFqn,
  hub,
  logger,
  Pii,
  Secret,
  type DeveloperError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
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
  FilterFieldError,
  InLookup,
  RecordBehindError,
  Relation,
  repositories,
  Search,
  searchIndexHook,
  Sortable,
  type EntityHook,
  type EntitySearchDocument,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { SearchMemory, searches, type SearchBase } from '@leyyo/search';
import { SearchMeili } from '@leyyo/search-meili';
import { openStores } from './stores.ts';
import { repoOf, drainOutbox } from '@leyyo/entity/testing';
import { EntityOutbox } from '@leyyo/entity/outbox';
import type { Outbox } from '@leyyo/outbox';
import { vitestKit } from '@leyyo/test/vitest';

@Entity('test.search.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  name!: string;
}

@Entity('test.search.Product', { isolation: ['tenant'], mode: 'current' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  @Sortable()
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Search('middle')
  code?: string;
  @Field('leyyo.core.PlainText | undefined')
  note?: string;
  @Field('object | undefined')
  @Relation(() => Brand)
  @Search('middle')
  brand?: { id: string };
}

@Entity('test.search.Tag', { isolation: ['tenant'] })
class Tag {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

/** Relations of every kind to two targets, for one read per target. */
@Entity('test.search.Kit', { isolation: ['tenant'], mode: 'historical' })
class Kit {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  name!: string;
  @Field('object | undefined')
  @Relation(() => Brand)
  maker?: { id: string };
  @Field('object[] | undefined')
  @Relation(() => Brand, { isMany: true })
  partners?: unknown;
  @Field('object[] | undefined')
  @Relation(() => Tag, { isMany: true })
  tags?: unknown;
}

@Entity('test.search.Member', { isolation: ['tenant'], mode: 'historical' })
class Member {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  name!: string;
  @Field('leyyo.core.PlainText')
  @Pii()
  email!: string;
  @Field('leyyo.core.PlainText')
  @Pii()
  @Search('middle')
  nickname!: string;
}

@Fqn('test.search.Contact')
class Contact {
  @Field('leyyo.core.PlainText')
  label!: string;
  @Field('leyyo.core.PlainText')
  @Pii()
  phone!: string;
  @Field('leyyo.core.PlainText')
  @Secret()
  code!: string;
}

/** A record with a secret and DTOs inside its fields, private fields at any depth. */
@Entity('test.search.Courier', { isolation: ['tenant'], mode: 'historical' })
class Courier {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  name!: string;
  @Field('leyyo.core.PlainText')
  @Secret()
  apiKey!: string;
  @Field('leyyo.core.PlainText')
  @Secret()
  @Search('middle')
  token!: string;
  @Field('test.search.Contact')
  main!: Contact;
  @Field('List<test.search.Contact>')
  others!: Contact[];
  @Field('Record<string, test.search.Contact>')
  byCity!: Record<string, Contact>;
}

/** The entity of a record another service owns; no repository here. */
@Entity('test.search.RemoteClient')
class RemoteClient {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText')
  @Pii()
  email!: string;
  @Field('leyyo.core.PlainText')
  @Secret()
  pin!: string;
}

@Entity('test.search.Delivery', { isolation: ['tenant'], mode: 'historical' })
class Delivery {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  name!: string;
  @Field('object | undefined')
  @Relation(() => RemoteClient)
  client?: unknown;
  @Field('object[] | undefined')
  @Relation(() => RemoteClient, { isMany: true })
  cc?: unknown;
}

/** A target whose lookup name is personal data it does not search itself. */
@Entity('test.search.Patient', { isolation: ['tenant'], mode: 'historical' })
class Patient {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Pii()
  @InLookup('name')
  name!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  ward!: string;
}

@Entity('test.search.Visit', { isolation: ['tenant'], mode: 'historical' })
class Visit {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  title!: string;
  @Field('object | undefined')
  @Relation(() => Patient)
  patient?: { id: string };
}

/** A record with a field some callers may not see. */
@Entity('test.search.Employee', { isolation: ['tenant'], mode: 'historical' })
class Employee {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  name!: string;
  @Field('leyyo.core.PlainText')
  @Search('middle')
  salaryBand!: string;
  @Field('leyyo.core.PlainText | undefined')
  note?: string;
  @Field('object | undefined')
  @Relation(() => Brand)
  @Search('middle')
  employer?: { id: string };
}

const PII_PHONE = '+90 532 765 43 21';
const SECRET_CODE = 'sec-code-77731';

const repo = (cls: new () => object, collection: string): Repo =>
  repoOf(cls, { collection, cache: 'main' });

let tenant = 't1';
let brands: Repo;
let products: Repo;
let tags: Repo;
let broker: BrokerMemory;
let relay: Outbox;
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
  closeStores = await openStores(
    ['brands', 'products', 'tags', 'trashes', 'outbox', 'members'],
    'search',
  );
  broker = BrokerMemory.create().configure({}).attach();
  await broker.connect();
  entityContext.use({ user: () => 'u-1', isolation: { tenant: () => tenant } });
  brands = repo(Brand, 'brands');
  products = repo(Product, 'products');
  tags = repo(Tag, 'tags');
  relay = EntityOutbox.create('relay-1').configure({ broker }).attach();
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
  recordStores.$testReset();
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

describe('model', () => {
  test('[entity-t367] the levels of the fields become the paths of the search document', () => {
    testMatch.same(entityMeta.of(Product).search, {
      high: ['name'],
      middle: ['code', 'brand.name'],
    });
    testMatch.same(entityMeta.of(Tag).search, { high: [], middle: [] });
  });

  test('[entity-t368] a search text needs @Search fields and a hook that answers', async () => {
    await assert.rejects(tags.list({ query: 'x' }), FilterFieldError);
    await assert.rejects(
      products.list({ query: 'x' }),
      testMatch.error({
        code: 'leyyo.entity.no-search',
      }),
    );
  });

  test('[entity-t369] only one attached hook answers searches', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    entities.hook(searchIndexHook(engine));
    entities.hook({ announced: () => undefined });
    let error: DeveloperError | undefined;
    try {
      entities.hook(searchIndexHook(engine, { index: 'other' }));
    } catch (e) {
      error = e as DeveloperError;
    }
    assert.equal(error?.code, 'leyyo.entity.search-answered-twice');
  });
});

/** The flow of a search index: writes, searches, isolation, trash, recover, remove, reindex. */
function searchFlow(prefix: string, makeEngine: () => SearchBase): void {
  test(`[entity-t370] writes reach the index through the outbox and are found by their texts`, async () => {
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
    assert.equal((await found('phone')).length, 2);
    testMatch.same(await found('acme'), testMatch.someOf([phone['id'], case_['id']]));
    testMatch.same(await found('leather'), [case_['id']]);
    // The lookup search looks at high and middle only.
    testMatch.same(await found('leather', 'suggest'), []);
    testMatch.same(await found('SP-1', 'suggest'), [phone['id']]);

    tenant = 't2';
    testMatch.same(await found('phone'), []);
    tenant = 't1';

    await products.update(phone['id'] as string, { name: 'Smart watch' });
    await settle();
    testMatch.same(await found('watch'), [phone['id']]);
    testMatch.same(await found('phone'), [case_['id']]);

    const trashId = await products.trash(case_['id'] as string);
    await settle();
    testMatch.same(await found('leather'), []);
    await products.recover(trashId);
    await settle();
    testMatch.same(await found('leather'), [case_['id']]);
    await products.remove(case_['id'] as string);
    await settle();
    testMatch.same(await found('leather'), []);

    assert.equal(await products.reindex(), 1);
    const page = await products.list({
      query: 'watch',
      orderBy: [{ name: 'name', direction: 'asc' }],
    });
    assert.equal(page.pagination.total, 1);
    await products.remove(phone['id'] as string);
    await brands.remove(acme['id'] as string);
    await settle();
  });
}

describe('memory index', () => {
  searchFlow('14.2', () => SearchMemory.create().configure({}).attach());
});

describe('documents', () => {
  test('[entity-t371] carry the relations as search lookups and a hook gets them awaited', async () => {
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
    testMatch.like(doc, {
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

  test('[entity-t372] a failing hook rejects, so the broker retries the event', async () => {
    entities.hook({ documentUpserted: () => Promise.reject(new Error('down')) });
    const product = await products.insert({ name: 'Saw' });
    await assert.rejects(
      feeder.handle('entity.record-written', {
        entity: 'test.search.Product',
        id: product['id'] as string,
        revision: 1,
        isolation: { tenant: 't1' },
      }),
      { message: /down/ },
    );
    entities.$testReset();
    await products.remove(product['id'] as string);
    await settle();
  });

  test('[entity-t373] an older revision never replaces a newer one in the index', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    const hook = searchIndexHook(engine, { index: 'entity_search_revisions' });
    const base = {
      entity: 'test.search.Product',
      id: 'p1',
      isolation: { tenant: 't1' },
      high: ['name'],
      middle: [],
    };
    await hook.documentUpserted({ ...base, revision: 2, data: { name: 'New' } });
    await hook.documentUpserted({ ...base, revision: 1, data: { name: 'Old' } });
    const result = await hook.searchIds({
      entity: base.entity,
      isolation: base.isolation,
      query: 'new',
      scope: 'all',
      limit: 10,
    });
    testMatch.same(result, { ids: ['p1'], more: false });
  });

  test('[entity-t374] a record that left search keeps a tombstone: a late document does not bring it back, a newer revision or a new insert does', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    const hook = searchIndexHook(engine, { index: 'entity_search_tombstones' });
    const key = { entity: 'test.search.Product', id: 'p2', isolation: { tenant: 't1' } };
    const document = (revision: number, name: string, updatedAt: string) => ({
      ...key,
      revision,
      high: ['name'],
      middle: [],
      data: { name, updatedAt },
    });
    const ids = async (query: string) =>
      (
        await hook.searchIds({
          entity: key.entity,
          isolation: key.isolation,
          query,
          scope: 'all',
          limit: 10,
        })
      ).ids;
    const before = new Date(Date.now() - 60_000).toISOString();
    await hook.documentUpserted(document(2, 'Buried', before));
    await hook.documentDeleted({ ...key, revision: 3 });
    testMatch.same(await ids('buried'), []);
    // A document read before the record left comes late (a redelivery, another feeder).
    await hook.documentUpserted(document(2, 'Buried', before));
    await hook.documentUpserted(document(3, 'Buried', before));
    testMatch.same(await ids('buried'), []);
    // Recovered: a newer revision.
    await hook.documentUpserted(document(4, 'Risen', new Date().toISOString()));
    testMatch.same(await ids('risen'), ['p2']);
    // Removed, then inserted again with its id: revision 1, written after it left.
    await hook.documentDeleted({ ...key, revision: 5 });
    testMatch.same(await ids('risen'), []);
    await hook.documentUpserted(document(1, 'Reborn', new Date(Date.now() + 1000).toISOString()));
    testMatch.same(await ids('reborn'), ['p2']);
  });

  test('[entity-t375] two documents of a record in flight are written one after another, so the older never lands last', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    const hook = searchIndexHook(engine, { index: 'entity_search_in_turn' });
    const base = {
      entity: 'test.search.Product',
      id: 'p3',
      isolation: { tenant: 't1' },
      high: ['name'],
      middle: [],
    };
    // The first read of the index is slow: without the order, the older document would land last.
    const get = engine.get.bind(engine);
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = vi.spyOn(engine, 'get').mockImplementationOnce(async (index, ids) => {
      await slow;
      return get(index, ids);
    });
    const older = hook.documentUpserted({ ...base, revision: 1, data: { name: 'Older' } });
    const newer = hook.documentUpserted({ ...base, revision: 2, data: { name: 'Newer' } });
    setTimeout(release, 50);
    await Promise.all([older, newer]);
    spy.mockRestore();
    const result = await hook.searchIds({
      entity: base.entity,
      isolation: base.isolation,
      query: 'newer',
      scope: 'all',
      limit: 10,
    });
    testMatch.same(result, { ids: ['p3'], more: false });
  });

  test('[entity-t975] the tombstones older than a time are purged by their own age, of every entity; the newer ones stay', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    const hook = searchIndexHook(engine, { index: 'entity_search_purge' });
    const key = (entity: string, id: string) => ({ entity, id, isolation: { tenant: 't1' } });
    await hook.documentDeleted({ ...key('test.search.Product', 'p7'), revision: 3 });
    await hook.documentDeleted({ ...key('test.search.Tag', 'g1'), revision: 1 });
    const left = Date.now();
    const count = async (): Promise<number> =>
      (await engine.search('entity_search_purge_tombstone', { limit: 1 })).total;
    assert.equal(await count(), 2);
    // Younger than the time: both stay.
    assert.equal(await hook.purgeTombstones(new Date(left - 60_000)), 0);
    assert.equal(await count(), 2);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await hook.documentDeleted({ ...key('test.search.Product', 'p8'), revision: 2 });
    // The two that left before the time go, whatever their entity; the third stays.
    assert.equal(await hook.purgeTombstones(new Date(left + 15)), 2);
    assert.equal(await count(), 1);
    // An aborted purge deletes nothing more.
    const stopper = new AbortController();
    stopper.abort();
    const later = new Date(Date.now() + 60_000);
    assert.equal(await hook.purgeTombstones(later, { signal: stopper.signal }), 0);
    assert.equal(await hook.purgeTombstones(later), 1);
    assert.equal(await hook.purgeTombstones(later), 0);
  });

  test('[entity-t976] writeTurn runs every write of a record in its turn, by a key of the index and the record; a turn refused fails the write', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    const turns: string[] = [];
    let isRefused = false;
    const hook = searchIndexHook(engine, {
      index: 'entity_search_turns',
      writeTurn: async (turn, write) => {
        if (isRefused) {
          throw new RecordBehindError({ entity: 'test.search.Product', id: 'p9' });
        }
        turns.push(`in ${turn}`);
        await write();
        turns.push(`out ${turn}`);
      },
    });
    const key = { entity: 'test.search.Product', id: 'p9', isolation: { tenant: 't1' } };
    const document = { ...key, revision: 1, high: ['name'], middle: [], data: { name: 'Turn' } };
    await Promise.all([
      hook.documentUpserted(document),
      hook.documentUpserted({ ...document, revision: 2 }),
      hook.documentDeleted({ ...key, revision: 3 }),
    ]);
    // One key for the three writes, each inside its turn, never two at once.
    const [first] = turns;
    assert.match(first ?? '', /^in entity_search_turns:[0-9a-f]{40}$/);
    const turn = (first ?? '').slice(3);
    testMatch.same(
      turns,
      [1, 2, 3].flatMap(() => [`in ${turn}`, `out ${turn}`]),
    );
    isRefused = true;
    const error = await testTool.rejectionOf(hook.documentUpserted(document));
    assert.ok(error instanceof RecordBehindError);
  });
});

// Runs against Meilisearch when SEARCH_MEILI_URL is set (with SEARCH_MEILI_API_KEY); skipped
// otherwise.
const meili = testTool.envOf('SEARCH_MEILI');

describe.skipIf(meili['url'] === undefined)('Meilisearch', () => {
  vitestKit.useRealRun({
    package: '@leyyo/entity',
    target: 'Meilisearch (getmeili/meilisearch:latest)',
    kind: 'container',
  });
  searchFlow('14.4', () =>
    SearchMeili.create()
      .configure({ url: meili['url'] ?? '', apiKey: meili['apiKey'] })
      .attach(),
  );
});

describe('hook levels', () => {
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

  test('[entity-t376] a model with hooks of its own sends only to them, the others to the defaults', async () => {
    const all = recorder();
    const mine = recorder();
    entities.hook(all.hook);
    entities.hook(mine.hook, { models: [Product] });
    const brand = await brands.insert({ name: 'Bosch' });
    const product = await products.insert({ name: 'Grinder', brand: { id: brand['id'] } });
    await settle();
    testMatch.same(mine.ids, [product['id']]);
    testMatch.same(all.ids, [brand['id']]);
    await products.remove(product['id'] as string);
    await brands.remove(brand['id'] as string);
    await settle();
  });

  test('[entity-t377] a default with override takes every model and skips their own hooks', async () => {
    const all = recorder();
    const mine = recorder();
    const over = recorder();
    entities.hook(all.hook);
    entities.hook(mine.hook, { models: [Product] });
    entities.hook(over.hook, { override: true });
    const brand = await brands.insert({ name: 'Makita' });
    const product = await products.insert({ name: 'Sander', brand: { id: brand['id'] } });
    await settle();
    testMatch.same(mine.ids, []);
    testMatch.same(over.ids, testMatch.someOf([brand['id'], product['id']]));
    testMatch.same(all.ids, [brand['id']]);
    await products.remove(product['id'] as string);
    await brands.remove(brand['id'] as string);
    await settle();
  });

  test('[entity-t378] each model is searched in the index of its own hooks, else of the defaults', async () => {
    const shared = await openEngine(SearchMemory.create('shared').configure({}).attach());
    const own = await openEngine(SearchMemory.create('own').configure({}).attach());
    entities.hook(searchIndexHook(shared, { index: 'entity_search_shared' }));
    entities.hook(searchIndexHook(own, { index: 'entity_search_own' }), { models: [Product] });
    const brand = await brands.insert({ name: 'Hilti' });
    const product = await products.insert({ name: 'Hammer drill', brand: { id: brand['id'] } });
    await settle();
    testMatch.same(await found('hammer'), [product['id']]);
    testMatch.same(
      (await brands.list({ query: 'hilti' })).items.map((b) => (b as { id: string }).id),
      [brand['id']],
    );
    assert.equal(await own.count('entity_search_own'), 1);
    assert.equal(await shared.count('entity_search_shared'), 1);
    await products.remove(product['id'] as string);
    await brands.remove(brand['id'] as string);
    await settle();
  });

  test('[entity-t379] override is for the defaults, and a model has one answering hook', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    assert.equal(
      testTool.codeOf(() => {
        entities.hook({}, { models: [Product], override: true });
      }),
      'leyyo.entity.invalid-hook',
    );
    entities.hook(searchIndexHook(engine, { index: 'a' }), { models: [Product] });
    assert.equal(
      testTool.codeOf(() => {
        entities.hook(searchIndexHook(engine, { index: 'b' }), { models: [Product] });
      }),
      'leyyo.entity.search-answered-twice',
    );
    assert.equal(
      testTool.codeOf(() => {
        entities.hook(searchIndexHook(engine, { index: 'c' }));
      }),
      undefined,
    );
  });
});

describe('without a broker', () => {
  test('[entity-t380] the relay hands the events to a feeder of the process', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    entities.hook(searchIndexHook(engine, { index: 'entity_search_local' }));
    const local = EntityOutbox.create('relay-2')
      .configure({ handlers: [new EntitySearchFeeder()] })
      .attach();
    const product = await products.insert({ name: 'Local lamp' });
    await drainOutbox(local);
    testMatch.same(await found('lamp'), [product['id']]);
    await products.remove(product['id'] as string);
    await drainOutbox(local);
    testMatch.same(await found('lamp'), []);
  });
});

describe('field rules of the caller', () => {
  /** Whether the caller is one who sees neither the band and the note nor the name of a brand. */
  let isRestricted = false;

  beforeAll(() => {
    fieldGuard.use({
      viewerOf: (cls) => (field) =>
        !isRestricted ||
        !(
          (cls === Employee && (field === 'salaryBand' || field === 'note')) ||
          (cls === Brand && field === 'name')
        ),
      mayHide: () => true,
    });
  });

  afterAll(() => {
    fieldGuard.$testReset();
  });

  test('[entity-t723] a search text finds a record only by the fields the caller may see', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    entities.hook(searchIndexHook(engine, { index: 'entity_search_rules' }));
    const local = EntityOutbox.create('relay-3')
      .configure({ handlers: [new EntitySearchFeeder()] })
      .attach();
    const employees = repositories.find(Employee) ?? repo(Employee, 'products');
    const zenith = await brands.insert({ name: 'Zenith' });
    const ada = await employees.insert({
      name: 'Ada',
      salaryBand: 'platinum',
      note: 'falcon',
      employer: { id: zenith['id'] },
    });
    const bob = await employees.insert({ name: 'Bob Platinum', salaryBand: 'bronze' });
    await drainOutbox(local);
    const asCaller = (
      restricted: boolean,
      query: string,
      scope?: 'suggest',
    ): Promise<unknown[]> => {
      isRestricted = restricted;
      return asl.run('http', async () => {
        const page = await employees.list({ query }, scope === undefined ? {} : { scope });
        return page.items.map((e) => e['id']).sort();
      });
    };
    const both = [ada['id'], bob['id']].sort();
    // A caller who sees the band finds the record by it; so does the system.
    testMatch.same(await asCaller(false, 'platinum'), both);
    testMatch.same(await asCaller(false, 'falcon'), [ada['id']]);
    testMatch.same(await asCaller(false, 'zenith'), [ada['id']]);
    isRestricted = true;
    testMatch.same((await employees.list({ query: 'platinum' })).items.length, 2);
    // A caller who does not: no match from the band, the note or the name of the brand.
    testMatch.same(await asCaller(true, 'platinum'), [bob['id']]);
    testMatch.same(await asCaller(true, 'platinum', 'suggest'), [bob['id']]);
    testMatch.same(await asCaller(true, 'bronze'), []);
    testMatch.same(await asCaller(true, 'falcon'), []);
    testMatch.same(await asCaller(true, 'zenith'), []);
    testMatch.same(await asCaller(true, 'ada'), [ada['id']]);
    // A change of the hidden field does not show either; a removed record leaves the fields too.
    await employees.update(ada['id'] as string, { salaryBand: 'ada-band', name: 'Lovelace' });
    await drainOutbox(local);
    testMatch.same(await asCaller(true, 'ada'), []);
    testMatch.same(await asCaller(false, 'ada'), [ada['id']]);
    testMatch.same(await asCaller(true, 'lovelace'), [ada['id']]);
    await employees.remove(ada['id'] as string);
    await drainOutbox(local);
    testMatch.same(await asCaller(true, 'lovelace'), []);
    await employees.remove(bob['id'] as string);
    await brands.remove(zenith['id'] as string);
    await drainOutbox(local);
  });

  test('[entity-t724] a record indexed before the field rules is found by such a caller after a reindex', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    entities.hook(searchIndexHook(engine, { index: 'entity_search_before' }));
    const local = EntityOutbox.create('relay-4')
      .configure({ handlers: [new EntitySearchFeeder()] })
      .attach();
    const employees = repositories.find(Employee) ?? repo(Employee, 'products');
    const viewer = { viewerOf: () => () => true, mayHide: () => true };
    fieldGuard.$testReset();
    const cem = await employees.insert({ name: 'Cem', salaryBand: 'silver' });
    await drainOutbox(local);
    fieldGuard.use({
      ...viewer,
      viewerOf: (cls) => (field) => !(cls === Employee && field === 'salaryBand'),
    });
    const search = (query: string): Promise<unknown[]> =>
      asl.run('http', async () => (await employees.list({ query })).items.map((e) => e['id']));
    // Narrower, never wider: without the texts by field such a caller finds nothing.
    testMatch.same(await search('cem'), []);
    assert.equal(await employees.reindex(), 1);
    await drainOutbox(local);
    testMatch.same(await search('cem'), [cem['id']]);
    testMatch.same(await search('silver'), []);
    await employees.remove(cem['id'] as string);
    await drainOutbox(local);
  });

  test('[entity-t988] a narrowed search that meets records without texts by field warns once per entity, naming repo.reindex()', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    entities.hook(searchIndexHook(engine, { index: 'entity_search_unparted' }));
    const local = EntityOutbox.create('relay-unparted')
      .configure({ handlers: [new EntitySearchFeeder()] })
      .attach();
    const employees = repositories.find(Employee) ?? repo(Employee, 'products');
    fieldGuard.$testReset();
    const nur = await employees.insert({ name: 'Nur', salaryBand: 'gold' });
    await drainOutbox(local);
    fieldGuard.use({
      viewerOf: (cls) => (field) => !(cls === Employee && field === 'salaryBand'),
      mayHide: () => true,
    });
    const lines = logger.$testCapture();
    const search = (query: string): Promise<unknown[]> =>
      asl.run('http', async () => (await employees.list({ query })).items.map((e) => e['id']));
    const warned = (): typeof lines =>
      lines.filter((l) => l.message.startsWith('records of an entity have no texts by field'));
    // A search of a caller who sees every field warns nothing.
    await employees.list({ query: 'nur' });
    assert.equal(warned().length, 0);
    testMatch.same(await search('nur'), []);
    testMatch.same(await search('nur'), []);
    assert.equal(warned().length, 1, 'once per entity, not per search');
    testMatch.like(warned()[0]?.fields, {
      entity: getFqn(Employee),
      index: 'entity_search_unparted',
    });
    assert.ok(String(warned()[0]?.fields?.['fix']).includes('repo.reindex()'));
    assert.equal(await employees.reindex(), 1);
    await drainOutbox(local);
    testMatch.same(await search('nur'), [nur['id']]);
    await employees.remove(nur['id'] as string);
    await drainOutbox(local);
  });

  test('[entity-t968] the answer of a hook that does not say it kept out the hidden fields is refused for such a caller', async () => {
    const asked: (readonly string[] | undefined)[] = [];
    entities.hook({
      searchIds: (request) => {
        asked.push(request.hidden);
        return Promise.resolve({ ids: ['e-1'], more: false });
      },
    });
    const employees = repositories.find(Employee) ?? repo(Employee, 'products');
    fieldGuard.$testReset();
    fieldGuard.use({
      viewerOf: (cls) => (field) => !isRestricted || !(cls === Employee && field === 'salaryBand'),
      mayHide: () => true,
    });
    isRestricted = true;
    const error = await testTool.rejectionOf(
      asl.run('http', () => employees.list({ query: 'platinum' })),
    );
    testMatch.like(error, { name: 'FilterFieldError', params: { field: 'query', use: 'search' } });
    assert.equal(asked.length, 1);
    assert.ok(asked[0]?.includes('salaryBand'));
    // A caller who sees every field, and the system, take its answer.
    isRestricted = false;
    const page = await asl.run('http', () => employees.list({ query: 'platinum' }));
    testMatch.same(page.items, []);
    testMatch.same(asked.at(-1), undefined);
  });

  test('[entity-t974] the words of a text may stand in different fields the caller sees, never in a hidden one', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    entities.hook(searchIndexHook(engine, { index: 'entity_search_words' }));
    const local = EntityOutbox.create('relay-5')
      .configure({ handlers: [new EntitySearchFeeder()] })
      .attach();
    const employees = repositories.find(Employee) ?? repo(Employee, 'products');
    fieldGuard.$testReset();
    fieldGuard.use({
      viewerOf: (cls) => (field) => !isRestricted || !(cls === Employee && field === 'note'),
      mayHide: () => true,
    });
    const zenith = await brands.insert({ name: 'Zenith' });
    const ela = await employees.insert({
      name: 'Ela Demir',
      salaryBand: 'gold',
      note: 'falcon',
      employer: { id: zenith['id'] },
    });
    const can = await employees.insert({ name: 'Can Gold', salaryBand: 'silver', note: 'demir' });
    await drainOutbox(local);
    const asCaller = (
      restricted: boolean,
      query: string,
      scope?: 'suggest',
    ): Promise<unknown[]> => {
      isRestricted = restricted;
      return asl.run('http', async () => {
        const page = await employees.list({ query }, scope === undefined ? {} : { scope });
        return page.items.map((e) => e['id']).sort();
      });
    };
    // The name and the band, the band and the name of the employer: two fields of one record.
    testMatch.same(await asCaller(true, 'ela gold'), [ela['id']]);
    testMatch.same(await asCaller(true, 'gold  zenith'), [ela['id']]);
    testMatch.same(await asCaller(true, 'ela gold', 'suggest'), [ela['id']]);
    testMatch.same(await asCaller(true, 'demir gold zenith ela'), [ela['id']]);
    // One word of the text only in the hidden note: nothing, though the other caller finds it.
    testMatch.same(await asCaller(true, 'ela falcon'), []);
    testMatch.same(await asCaller(false, 'ela falcon'), [ela['id']]);
    testMatch.same(await asCaller(true, 'can demir'), []);
    testMatch.same(await asCaller(false, 'can demir'), [can['id']]);
    // A word no visible field has, and words of two records.
    testMatch.same(await asCaller(true, 'ela platinum'), []);
    testMatch.same(await asCaller(true, 'ela silver'), []);
    testMatch.same(await asCaller(true, 'gold'), [can['id'], ela['id']].sort());
    isRestricted = false;
    await employees.remove(ela['id'] as string);
    await employees.remove(can['id'] as string);
    await brands.remove(zenith['id'] as string);
    await drainOutbox(local);
  });
});

describe('relations of a search document', () => {
  test('[entity-t381] are read once per target over every field, all targets at the same time', async () => {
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
    testMatch.same(many.mock.calls.map((call) => call[0].length).sort(), [2, 3]);
    assert.equal(one.mock.calls.length, 0);
    many.mockRestore();
    one.mockRestore();
    testMatch.like(doc.data, {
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
    testMatch.same(gone.data['maker'], { id: 'gone' });
  });
});

describe('late events', () => {
  test('[entity-t382] a record-trashed that comes again after the recover leaves the live record in search', async () => {
    const engine = await openEngine(SearchMemory.create().configure({}).attach());
    entities.hook(searchIndexHook(engine, { index: 'entity_search_late' }));
    const product = await products.insert({ name: 'Late anvil' });
    const id = product['id'] as string;
    await settle();
    const trashId = await products.trash(id);
    await settle();
    testMatch.same(await found('anvil'), []);
    await products.recover(trashId);
    await settle();
    testMatch.same(await found('anvil'), [id]);
    // The trash event once more, late (a redelivery): the record is live, so it stays.
    await feeder.handle('test.search.product.record-trashed', {
      entity: 'test.search.Product',
      id,
      revision: 2,
      isolation: { tenant: 't1' },
      trashId,
    });
    testMatch.same(await found('anvil'), [id]);
    await products.remove(id);
    await settle();
    testMatch.same(await found('anvil'), []);
  });

  test('[entity-t590] a @Pii field leaves the search document unless it is a @Search field', async () => {
    const members = repo(Member, 'members');
    const member = await members.insert({ name: 'Ada', email: 'ada@example.com', nickname: 'ace' });
    const doc = await members.searchDocument(member);
    assert.equal('email' in doc.data, false);
    testMatch.like(doc.data, { name: 'Ada', nickname: 'ace' });
  });

  test('[entity-t383] a cache that missed the retire of a write never feeds the older copy', async () => {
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
    testMatch.same(
      got.map((d) => [d.revision, d.data['name']]),
      [[2, 'New hammer']],
    );
    await products.remove(id);
    await settle();
  });

  test('[entity-t384] an insert whose "not found" stayed in the cache is fed; a store behind the event is tried again', async () => {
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
    testMatch.same(
      got.map((d) => d.id),
      [id],
    );
    // An event newer than what the store gives: rejected, so it is delivered again.
    await assert.rejects(
      feeder.handle('entity.record-written', { ...event, revision: 5 }),
      RecordBehindError,
    );
    vi.restoreAllMocks();
    await products.remove(id);
    await settle();
  });
});

describe('private values never reach the search document', () => {
  /** A contact as a store gives it back: a plain object, not an instance of its class. */
  const contact = (label: string): Record<keyof Contact, string> => ({
    label,
    phone: PII_PHONE,
    code: SECRET_CODE,
  });

  test('[entity-t672] @Secret fields, and the @Pii and @Secret fields of the DTOs inside a field', async () => {
    const couriers = repo(Courier, 'products');
    const doc = await couriers.searchDocument({
      id: 'c1',
      tenant: 't1',
      _revision: 1,
      name: 'Rapid',
      apiKey: 'sk-courier-9931',
      token: 'tk-courier-1182',
      main: contact('main'),
      others: [contact('a'), contact('b')],
      byCity: { izmir: contact('izmir') },
    });
    const written = JSON.stringify(doc);
    for (const value of ['sk-courier-9931', 'tk-courier-1182', PII_PHONE, SECRET_CODE]) {
      assert.equal(written.includes(value), false, `${value} in ${written}`);
    }
    testMatch.same(doc.data['main'], { label: 'main' });
    testMatch.same(doc.data['others'], [{ label: 'a' }, { label: 'b' }]);
    testMatch.same(doc.data['byCity'], { izmir: { label: 'izmir' } });
  });

  test('[entity-t673] the embedded ref of a remote relation keeps no private field of its class', async () => {
    const deliveries = repo(Delivery, 'products');
    const client = { id: 'r1', name: 'Ada', email: 'ada.remote@mail.example', pin: SECRET_CODE };
    const doc = await deliveries.searchDocument({
      id: 'd1',
      tenant: 't1',
      _revision: 1,
      name: 'Box',
      client,
      cc: [client],
    });
    const written = JSON.stringify(doc);
    assert.equal(written.includes('ada.remote@mail.example'), false, written);
    assert.equal(written.includes(SECRET_CODE), false, written);
    testMatch.same(doc.data['client'], { id: 'r1', name: 'Ada' });
    testMatch.same(doc.data['cc'], [{ id: 'r1', name: 'Ada' }]);
  });

  test('[entity-t674] a lookup name read from a private field of the target is left out', async () => {
    const patients = repo(Patient, 'products');
    const visits = repo(Visit, 'products');
    const patient = await patients.insert({ name: 'Ada Corvelli', ward: 'B' });
    const visit = await visits.insert({ title: 'Check', patient: { id: patient['id'] } });
    const doc = await visits.searchDocument(visit);
    assert.equal(JSON.stringify(doc).includes('Ada Corvelli'), false, JSON.stringify(doc));
    testMatch.same(doc.data['patient'], { id: patient['id'], name: patient['id'] });
  });
});
