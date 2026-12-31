import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  asl,
  callHandler,
  DeveloperError,
  Field,
  hub,
  messaging,
  packageAssets,
  settings,
  typeRecords,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { brokerHubTopics, brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache, type CacheBase } from '@leyyo/cache';
import type { DisplayLookup, FilterRequest } from '@leyyo/entity-types';
import {
  Entity,
  entityContext,
  entityNames,
  EntityLookupListener,
  entityMeta,
  Enum,
  Filterable,
  FilterFieldError,
  InvalidCodeError,
  InvalidFilterError,
  InvalidRefError,
  lookupSources,
  Polymorphic,
  Relation,
  RelationNotFoundError,
  RelationSettings,
  Repo,
  repositories,
  Unique,
  type EntityDocument,
  type EntityEventData,
  type OutboxEvent,
  type RemoteLookupSource,
  clients,
  users,
} from '@leyyo/entity';
import { recordStores, StoreCollection } from '@leyyo/record';
import { openCache, openStores, useStoreRun, SETUP_TIMEOUT_MS } from './stores.ts';
import { repoOf, drainOutbox } from '@leyyo/entity/testing';
import { EntityOutbox } from '@leyyo/entity/outbox';

/** The key of a developer error thrown by the call, or `undefined`. */
// The read of records without the query filter, which every read of targets goes through.
interface Unfiltered {
  _getMany(ids: readonly (string | number)[]): Promise<unknown[]>;
}

@Entity('test.relations.Country')
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.relations.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Unique({ isCode: true })
  code?: string;
  @Field('object | undefined')
  @Relation(() => Country, { inRef: true })
  country?: unknown;
}

@Entity('test.relations.Tag', { isolation: ['tenant'] })
class Tag {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Unique({ isCode: true })
  code?: string;
}

/** An entity of another service: read through its remote only. */
@Entity('test.relations.Supplier', { isolation: ['tenant'], mode: 'historical' })
class Supplier {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Unique({ isCode: true })
  code?: string;
  @Field('object | undefined')
  @Relation(() => Country, { inRef: true })
  country?: unknown;
}

/** An entity with neither a repository nor a remote. */
@Entity('test.relations.Maker', { isolation: ['tenant'] })
class Maker {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.relations.Zone', { isolation: ['region'] })
class Zone {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.relations.Product', { isolation: ['tenant'], mode: 'historical' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('object | undefined')
  @Relation(() => Brand)
  brand?: unknown;
  @Field('object[] | undefined')
  @Relation(() => Tag, { isMany: true })
  tags?: unknown;
  @Field('object[] | undefined')
  @Enum(['new', 'sale'], { isMany: true })
  labels?: unknown;
  @Field('object | undefined')
  @Relation(() => Supplier)
  supplier?: unknown;
  @Field('object | undefined')
  @Relation(() => Maker)
  maker?: unknown;
}

@Entity('test.relations.Note', { isolation: ['tenant'] })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  text!: string;
  @Field('object | undefined')
  @Polymorphic()
  @Filterable()
  about?: unknown;
  @Field('object[] | undefined')
  @Polymorphic({ isMany: true })
  links?: unknown;
}

const repo = (
  cls: abstract new () => unknown,
  collection: string,
  ids?: 'given' | 'counter',
): Repo => repoOf(cls, { collection, cache: 'main', ...(ids === undefined ? {} : { ids }) });

/** The suppliers the remote service has, by id. */
const SUPPLIERS: Record<string, string> = { s1: 'Supplies Inc', s2: 'Parts Ltd' };
/** The codes of the suppliers, by code. */
const SUPPLIER_CODES: Record<string, string> = { SUP: 's1', 'PA::RTS': 's2' };
const remoteCalls: { route: string; ids: string[] }[] = [];
let isRemoteDown = false;
const supplierRemote: RemoteLookupSource = {
  lookupsOf: ({ ids }) => {
    remoteCalls.push({ route: 'lookupsOf', ids });
    if (isRemoteDown) {
      return Promise.reject(new Error('the supplier service is down'));
    }
    const items: DisplayLookup[] = ids.flatMap((id) => {
      const name = SUPPLIERS[id];
      return name === undefined ? [] : [{ id, name }];
    });
    return Promise.resolve({ items });
  },
  refsOf: ({ ids }) => {
    remoteCalls.push({ route: 'refsOf', ids });
    const items: EntityDocument[] = ids.flatMap((id) =>
      SUPPLIERS[id] === undefined ? [] : [{ id, country: { id: 'TR' }, name: 'not stored' }],
    );
    return Promise.resolve({ items });
  },
  refsByCode: ({ codes }) => {
    remoteCalls.push({ route: 'refsByCode', ids: codes });
    const items: EntityDocument[] = codes.flatMap((code) => {
      const id = SUPPLIER_CODES[code];
      return id === undefined ? [] : [{ id, code, country: { id: 'TR' } }];
    });
    return Promise.resolve({ items });
  },
};

let tenant = 't1';
let client: string | undefined;
let user: string | undefined;
let actor: string | undefined;
let closeStores: () => Promise<void>;
let countries: Repo;
let brands: Repo;
let tags: Repo;
let products: Repo;
let notes: Repo;
let acme: EntityDocument;
let globex: EntityDocument;
let red: EntityDocument;
let blue: EntityDocument;

useStoreRun();

beforeAll(async () => {
  closeStores = await openStores(
    ['countries', 'brands', 'tags', 'products', 'notes', 'zones', 'leyyo_broker_outbox'],
    'relations',
  );
  entityContext.use({
    client: () => client,
    user: () => user,
    actor: () => actor,
    language: () => 'en',
    isolation: { tenant: () => tenant, region: () => 'eu' },
  });
  countries = repo(Country, 'countries', 'given');
  brands = repo(Brand, 'brands');
  tags = repo(Tag, 'tags', 'counter');
  products = repo(Product, 'products');
  notes = repo(Note, 'notes');
  repo(Zone, 'zones', 'given');
  lookupSources.remote(Supplier, supplierRemote);
  await countries.insert({ id: 'TR', name: 'Türkiye' });
  acme = await brands.insert({ name: 'Acme', code: 'ACME', country: { id: 'TR' } });
  globex = await brands.insert({ name: 'Globex', code: 'GLX' });
  red = await tags.insert({ name: 'Red', code: 'red' });
  blue = await tags.insert({ name: 'Blue', code: 'blue' });
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  await closeStores();
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  lookupSources.$testReset();
  entityContext.$testReset();
  settings.$testReset();
});

describe('identity', () => {
  test('[entity-t259] a record is named by its entity and id, the isolation only when it has one', async () => {
    const country = await countries.get('TR');
    testMatch.same(countries.identity(country), { entity: 'test.relations.Country', id: 'TR' });
    testMatch.same(brands.identity(acme), {
      entity: 'test.relations.Brand',
      id: acme['id'],
      isolation: { tenant: 't1' },
    });
    assert.ok(!('urn' in brands.view(acme)));
  });

  test('[entity-t260] a polymorphic relation stores { entity, id } only, filtered by both', async () => {
    const note = await notes.insert({
      text: 'Check the brand',
      about: { entity: 'test.relations.Brand', id: acme['id'], name: 'dropped' },
      links: [
        { entity: 'test.relations.Country', id: 'TR' },
        { entity: 'test.relations.Brand', id: 'GLX' },
        { entity: 'test.relations.Country', id: 'TR' },
      ],
    });
    testMatch.same(note['about'], { entity: 'test.relations.Brand', id: acme['id'] });
    testMatch.same(note['links'], [
      { entity: 'test.relations.Country', id: 'TR' },
      { entity: 'test.relations.Brand', id: globex['id'] },
    ]);
    const found = await notes.list(
      {
        where: [
          { name: 'about.entity', op: 'eq', values: ['test.relations.Brand'] },
          { name: 'about.id', op: 'eq', values: [acme['id'] as string] },
        ],
      },
      { isConsistent: true },
    );
    testMatch.same(
      found.items.map((n) => n['id']),
      [note['id']],
    );
  });

  test('[entity-t261] a polymorphic relation names a known entity of its isolation or a global one', async () => {
    await assert.rejects(
      notes.insert({ text: 'x', about: { entity: 'test.relations.Nope', id: '1' } }),
      InvalidRefError,
    );
    await assert.rejects(
      notes.insert({ text: 'x', about: { entity: 'test.relations.Zone', id: 'z1' } }),
      InvalidRefError,
    );
    await assert.rejects(
      notes.insert({ text: 'x', about: { entity: 'test.relations.Brand', id: 'NOPE' } }),
      RelationNotFoundError,
    );
    await assert.rejects(notes.insert({ text: 'x', about: { id: acme['id'] } }), InvalidRefError);
  });

  test('[entity-t262] views fill a polymorphic relation with the lookup of its record', async () => {
    const note = await notes.insert({
      text: 'Two links',
      links: [
        { entity: 'test.relations.Brand', id: acme['id'] },
        { entity: 'test.relations.Country', id: 'TR' },
      ],
    });
    const [view] = await notes.views([note]);
    testMatch.same(view?.['links'], [
      { entity: 'test.relations.Brand', id: acme['id'], name: 'Acme' },
      { entity: 'test.relations.Country', id: 'TR', name: 'Türkiye' },
    ]);
  });
});

describe('related values going in', () => {
  test('[entity-t263] a single value is one object and a list an array; empty ones are removed or []', async () => {
    await assert.rejects(
      products.insert({ name: 'A', brand: [{ id: acme['id'] }] }),
      InvalidRefError,
    );
    await assert.rejects(products.insert({ name: 'A', tags: { id: red['id'] } }), InvalidRefError);
    await assert.rejects(products.insert({ name: 'A', labels: { id: 'new' } }), InvalidRefError);
    const product = await products.insert({ name: 'Empty', brand: null, tags: null, labels: null });
    assert.ok(!('brand' in product));
    testMatch.same(product['tags'], []);
    testMatch.same(product['labels'], []);
  });

  test('[entity-t264] a list keeps its order and drops repeated ids; a name sent along is dropped', async () => {
    const product = await products.insert({
      name: 'Kettle',
      brand: { id: acme['id'], name: 'Not Acme' },
      tags: [{ id: blue['id'] }, { id: red['id'] }, { id: String(blue['id']) }],
      labels: [{ id: 'sale' }, { id: 'new' }, { id: 'sale' }],
    });
    testMatch.same(product['brand'], { id: acme['id'], country: { id: 'TR' } });
    testMatch.same(product['tags'], [{ id: blue['id'] }, { id: red['id'] }]);
    testMatch.same(product['labels'], [{ id: 'sale' }, { id: 'new' }]);
  });

  test('[entity-t265] a value without the form of the target id is a code; what is stored is the id', async () => {
    const product = await products.insert({
      name: 'Lamp',
      brand: { id: 'GLX' },
      tags: [{ id: 'red' }, { id: red['id'] }, { id: 'blue' }],
    });
    testMatch.same(product['brand'], { id: globex['id'] });
    testMatch.same(product['tags'], [{ id: red['id'] }, { id: blue['id'] }]);
    await assert.rejects(
      products.insert({ name: 'X', brand: { id: 'NONE' } }),
      RelationNotFoundError,
    );
  });

  test('[entity-t266] a code in the form of the id is refused when written', async () => {
    await assert.rejects(
      brands.insert({ name: 'Bad', code: '9b2f6f3e-8f0e-4c3b-9a55-0c7f2a1d4e11' }),
      InvalidCodeError,
    );
    await assert.rejects(tags.insert({ name: 'Bad', code: '12' }), InvalidCodeError);
    await assert.rejects(tags.update(red['id'] as number, { code: '7' }), InvalidCodeError);
  });

  test('[entity-t267] a code is a text unique on its own, one per entity, of an entity whose ids have a form', () => {
    assert.equal(
      testTool.codeOf(() => {
        @Entity('test.relations.BadWith')
        class BadWith {
          @Field('leyyo.core.PlainText')
          a!: string;
          @Field('leyyo.core.PlainText')
          @Unique({ with: ['a'], isCode: true })
          code!: string;
        }
        return BadWith;
      }),
      'leyyo.entity.invalid-code',
    );
    @Entity('test.relations.TwoCodes')
    class TwoCodes {
      @Field('leyyo.core.PlainText')
      @Unique({ isCode: true })
      a!: string;
      @Field('leyyo.core.PlainText')
      @Unique({ isCode: true })
      b!: string;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([TwoCodes]);
      }),
      'leyyo.entity.invalid-code',
    );
    @Entity('test.relations.NumberCode')
    class NumberCode {
      @Field('leyyo.core.Integer')
      @Unique({ isCode: true })
      code!: number;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([NumberCode]);
      }),
      'leyyo.entity.invalid-code',
    );
    @Entity('test.relations.GivenCode')
    class GivenCode {
      @Field('leyyo.core.PlainText')
      @Unique({ isCode: true })
      code!: string;
    }
    assert.equal(
      testTool.codeOf(() => repo(GivenCode, 'given_codes', 'given')),
      'leyyo.entity.code-needs-id-form',
    );
  });

  test('[entity-t268] a relation to an entity without a repository or a remote is a developer error', async () => {
    await assert.rejects(products.insert({ name: 'X', maker: { id: 'm1' } }), DeveloperError);
  });
});

describe('related values going out', () => {
  test('[entity-t269] a missing source and an unreadable one are both named ?{id}, nothing more', async () => {
    const product = await products.insert({ name: 'Drill', supplier: { id: 's1' } });
    const ghost = { ...product, brand: { id: 'gone' }, supplier: { id: 's9' } };
    const [view] = await products.views([ghost]);
    testMatch.same(view?.['brand'], { id: 'gone', name: '?gone' });
    testMatch.same(view?.['supplier'], { id: 's9', name: '?s9' });
    isRemoteDown = true;
    try {
      const [other] = await products.views([{ ...product, supplier: { id: 's2' } }]);
      testMatch.same(other?.['supplier'], { id: 's2', name: '?s2' });
    } finally {
      isRemoteDown = false;
    }
  });
});

describe('one read per target', () => {
  test('[entity-t270] reads of the same tick are joined into one store read', async () => {
    const one = await brands.insert({ name: 'One' });
    const two = await brands.insert({ name: 'Two' });
    const reads = vi.spyOn(StoreCollection.prototype, 'getMany');
    const singles = vi.spyOn(StoreCollection.prototype, 'get');
    const [a, b, many] = await Promise.all([
      brands.find('x-1'),
      brands.find('x-2'),
      brands.getMany(['x-3', 'x-1']),
    ]);
    testMatch.same([a, b, many], [undefined, undefined, [undefined, undefined]]);
    assert.equal(reads.mock.calls.length, 1);
    assert.equal(reads.mock.calls[0]?.[0].length, 3);
    assert.equal(singles.mock.calls.length, 0);
    reads.mockRestore();
    singles.mockRestore();
    assert.equal((await brands.getMany([one['id'] as string, two['id'] as string])).length, 2);
  });

  test('[entity-t271] a target is read in parts of RelationSettings.partSize', async () => {
    settings.$testSet(RelationSettings, { partSize: 2 });
    try {
      const reads = vi.spyOn(StoreCollection.prototype, 'getMany');
      await brands.getMany(['p-1', 'p-2', 'p-3', 'p-4', 'p-5']);
      testMatch.same(
        reads.mock.calls.map((c) => c[0].length),
        [2, 2, 1],
      );
      reads.mockRestore();
    } finally {
      settings.$testSet(RelationSettings, { partSize: 500 });
    }
  });

  test('[entity-t272] a write reads each target once, ids and codes, every target at the same time', async () => {
    const reads = vi.spyOn(Repo.prototype as unknown as Unfiltered, '_getMany');
    const product = await products.insert({
      name: 'Toaster',
      brand: { id: acme['id'] },
      tags: [{ id: red['id'] }, { id: 'blue' }, { id: String(red['id']) }],
      supplier: { id: 's2' },
    });
    testMatch.same(reads.mock.calls.map((c) => c[0].length).sort(), [1, 1]);
    reads.mockRestore();
    testMatch.same(product['supplier'], { id: 's2', country: { id: 'TR' } });
    testMatch.same(remoteCalls.at(-1), { route: 'refsOf', ids: ['s2'] });
  });

  test('[entity-t273] views read each target once for all the records, through the local lookup cache', async () => {
    const a = await products.insert({
      name: 'A',
      brand: { id: acme['id'] },
      tags: [{ id: 'red' }],
    });
    const b = await products.insert({
      name: 'B',
      brand: { id: globex['id'] },
      tags: [{ id: 'red' }, { id: 'blue' }],
      supplier: { id: 's1' },
    });
    const reads = vi.spyOn(Repo.prototype, 'lookups');
    remoteCalls.length = 0;
    const [first, second] = await products.views([a, b]);
    testMatch.same(first?.['brand'], {
      id: acme['id'],
      name: 'Acme',
      country: { id: 'TR', name: 'Türkiye' },
    });
    testMatch.same(second?.['tags'], [
      { id: red['id'], name: 'Red' },
      { id: blue['id'], name: 'Blue' },
    ]);
    testMatch.same(second?.['supplier'], {
      id: 's1',
      name: 'Supplies Inc',
      country: { id: 'TR', name: 'Türkiye' },
    });
    const sizes = reads.mock.calls.map((c) => c[0].length);
    // Brands, tags and the country, at most once each; the lookup cache may hold some already.
    assert.ok(sizes.length <= 3);
    assert.ok(remoteCalls.filter((c) => c.route === 'lookupsOf').length <= 1);
    reads.mockClear();
    remoteCalls.length = 0;
    await products.views([a, b]);
    assert.equal(reads.mock.calls.length, 0);
    testMatch.same(remoteCalls, []);
    // A write of this process clears its record from the lookup cache.
    await brands.update(acme['id'] as string, { name: 'Acme Corp' });
    const [renamed] = await products.views([a]);
    assert.equal((renamed?.['brand'] as EntityDocument)['name'], 'Acme Corp');
    reads.mockRestore();
  });

  test('[entity-t274] the call memo keeps what was read for the rest of the call; a write forgets it', async () => {
    const conn = cache.get('main');
    const gets = vi.spyOn(conn, 'get');
    await asl.$test({}, async () => {
      await brands.find(globex['id'] as string);
      await brands.find(globex['id'] as string);
      assert.equal(gets.mock.calls.length, 1);
      await brands.update(globex['id'] as string, { name: 'Globex Inc' });
      assert.equal((await brands.get(globex['id'] as string))['name'], 'Globex Inc');
      assert.equal(gets.mock.calls.length, 2);
    });
    gets.mockClear();
    await brands.find(globex['id'] as string);
    await brands.find(globex['id'] as string);
    assert.equal(gets.mock.calls.length, 2);
    gets.mockRestore();
  });
});

describe('who wrote', () => {
  test('[entity-t275] createdBy names user, client and actor; empty parts and an actor equal to the user are left out', async () => {
    const written = async (): Promise<unknown> =>
      (await countries.insert({ id: `C${String(Date.now())}${String(Math.random())}`, name: 'x' }))
        .createdBy;
    client = undefined;
    user = undefined;
    actor = undefined;
    testMatch.same(await written(), {});
    client = 'billing-service';
    testMatch.same(await written(), { client: 'billing-service' });
    client = 'web';
    user = 'u1';
    testMatch.same(await written(), { user: 'u1', client: 'web' });
    actor = 'u1';
    testMatch.same(await written(), { user: 'u1', client: 'web' });
    actor = 'admin';
    testMatch.same(await written(), { user: 'u1', client: 'web', actor: 'admin' });
    user = undefined;
    testMatch.same(await written(), { client: 'web', actor: 'admin' });
    client = undefined;
    actor = undefined;
  });

  test('[entity-t539] createdBy carries the kind of the context and the topic of an event', async () => {
    const id = (): string => `K${String(Date.now())}${String(Math.random())}`;
    const cron = await asl.run('cron', () => countries.insert({ id: id(), name: 'x' }));
    testMatch.same(cron.createdBy, { kind: 'cron' });
    const event = await asl.run('event', async () => {
      messaging.set('destination', 'orders.order-created');
      return countries.insert({ id: id(), name: 'x' });
    });
    testMatch.same(event.createdBy, { kind: 'event', source: 'orders.order-created' });
    // A transport writes the source of its call.
    const job = await asl.run('cron', () => {
      callHandler.set('source', 'nightly-cleanup');
      return countries.insert({ id: id(), name: 'x' });
    });
    testMatch.same(job.createdBy, { kind: 'cron', source: 'nightly-cleanup' });
    entityContext.use({ source: () => 'own-reader' });
    try {
      const own = await asl.run('cron', () => countries.insert({ id: id(), name: 'x' }));
      testMatch.same(own.createdBy, { kind: 'cron', source: 'own-reader' });
    } finally {
      entityContext.use({ source: () => undefined });
    }
  });
});

describe('who wrote, in lists', () => {
  test('[entity-t540] a list filters on the parts of createdBy and updatedBy, not sorts on them', async () => {
    client = 'web';
    user = 'filter-user';
    const id = `F${String(Date.now())}`;
    try {
      await countries.insert({ id, name: 'x' });
    } finally {
      client = undefined;
      user = undefined;
    }
    const written: FilterRequest = {
      where: [
        { name: 'createdBy.user', op: 'eq', values: ['filter-user'] },
        { name: 'updatedBy.client', op: 'in', values: ['web'] },
      ],
    };
    // A list on Couchbase does not see a write made just before unless it asks to.
    const found = await countries.list(written, { isConsistent: true });
    testMatch.same(
      found.items.map((i) => i['id']),
      [id],
    );
    await assert.rejects(
      countries.list({ orderBy: [{ name: 'createdBy.user', direction: 'asc' }] }),
      FilterFieldError,
    );
    await assert.rejects(
      countries.list({ where: [{ name: 'createdBy.user', op: 'eq', values: [1] }] }),
      InvalidFilterError,
    );
    await assert.rejects(
      countries.list({ where: [{ name: 'createdBy.other', op: 'eq', values: ['x'] }] }),
      FilterFieldError,
    );
  });
});

describe('who wrote, named in views', () => {
  const written = async (): Promise<EntityDocument> => {
    client = 'web';
    user = 'u7';
    actor = 'admin';
    try {
      return await countries.insert({
        id: `V${String(Date.now())}${String(Math.random())}`,
        name: 'x',
      });
    } finally {
      client = undefined;
      user = undefined;
      actor = undefined;
    }
  };

  afterEach(() => {
    users.$testReset();
    clients.$testReset();
  });

  test('[entity-t541] without hooks user, actor and client are lookups named by their ids', async () => {
    const [view] = await countries.views([await written()]);
    testMatch.same(view?.['createdBy'], {
      user: { id: 'u7', name: 'u7' },
      client: { id: 'web', name: 'web' },
      actor: { id: 'admin', name: 'admin' },
    });
  });

  test('[entity-t542] the users hook names user and actor, the clients hook the client, once per hook for all views', async () => {
    const asked: string[][] = [];
    users.hook({
      lookups: (ids) => {
        asked.push([...ids]);
        return Promise.resolve(ids.filter((id) => id === 'u7').map((id) => ({ id, name: 'Ada' })));
      },
    });
    clients.hook({ lookups: (ids) => Promise.resolve(ids.map((id) => ({ id, name: 'Web app' }))) });
    const doc = await written();
    const views = await countries.views([doc, doc]);
    testMatch.same(views[1]?.['updatedBy'], {
      user: { id: 'u7', name: 'Ada' },
      client: { id: 'web', name: 'Web app' },
      actor: { id: 'admin', name: '?admin' },
    });
    testMatch.same(asked, [['u7', 'admin']]);
    // Kept: a second view asks only for the id it did not get.
    await countries.views([doc]);
    testMatch.same(asked, [['u7', 'admin'], ['admin']]);
    // The stored record keeps the ids.
    testMatch.same((await countries.get(doc['id'] as string)).createdBy, {
      user: 'u7',
      client: 'web',
      actor: 'admin',
    });
  });

  test('[entity-t543] a failing hook names nobody, a second hook is refused', async () => {
    users.hook({
      lookups: () => Promise.reject(new Error('down')),
    });
    const [view] = await countries.views([await written()]);
    testMatch.like(view?.['createdBy'], { user: { id: 'u7', name: '?u7' } });
    assert.throws(() => {
      users.hook({ lookups: () => Promise.resolve([]) });
    }, DeveloperError);
  });
});

describe('another tenant', () => {
  test('[entity-t276] the lookup cache keeps the lookups of each isolation apart', async () => {
    tenant = 't2';
    try {
      const brand = await brands.insert({ name: 'Other Acme', code: 'ACME' });
      const product = await products.insert({ name: 'P', brand: { id: 'ACME' } });
      testMatch.same(product['brand'], { id: brand['id'] });
      const [view] = await products.views([{ ...product, tags: [{ id: red['id'] }] }]);
      assert.equal((view?.['brand'] as EntityDocument)['name'], 'Other Acme');
      // The tag of t1 is not a record of t2.
      testMatch.same(view?.['tags'], [{ id: red['id'], name: `?${String(red['id'])}` }]);
    } finally {
      tenant = 't1';
    }
  });
});

describe('the shared lookup cache and lookup events', () => {
  const listener = new EntityLookupListener();
  /** What another pod has: an empty local lookup cache for the record (the shared one is kept). */
  const forgetLocal = async (entity: string, id: string, isolation?: Record<string, string>) => {
    const { sharedLookupCache } = settings.get(RelationSettings);
    settings.$testSet(RelationSettings, { sharedLookupCache: '' });
    await listener.handle(entityNames.lookupTopic(entity), {
      entity,
      id,
      revision: 0,
      ...(isolation === undefined ? {} : { isolation }),
    });
    settings.$testSet(RelationSettings, { sharedLookupCache });
  };
  let lookups: CacheBase;
  let brand: EntityDocument;
  let product: EntityDocument;
  let key: string;

  beforeAll(async () => {
    lookups = await openCache(
      'lookups',
      'lookups',
      `run_${String(process.pid)}_${String(Date.now())}`,
    );
    settings.$testSet(RelationSettings, { sharedLookupCache: 'lookups' });
    brand = await brands.insert({ name: 'Shared' });
    product = await products.insert({
      name: 'S',
      brand: { id: brand['id'] },
      supplier: { id: 's1' },
    });
    key = `test.relations.brand:t1:lookup:${String(brand['id'])}`;
  });

  afterAll(async () => {
    settings.$testSet(RelationSettings, { sharedLookupCache: '', lookupEvents: false });
    await lookups.close();
  });

  test('[entity-t277] views read the local lookup cache, then the shared one, then the source; remotes too', async () => {
    // Earlier tests left the supplier and its country in the local lookup cache.
    await forgetLocal('test.relations.Supplier', 's1', { tenant: 't1' });
    await forgetLocal('test.relations.Country', 'TR');
    await products.views([product]);
    testMatch.same(JSON.parse((await lookups.get(key)) ?? '{}'), {
      en: { id: brand['id'], name: 'Shared' },
    });
    assert.notEqual(await lookups.get('test.relations.supplier:t1:lookup:s1'), undefined);
    await forgetLocal('test.relations.Brand', brand['id'] as string, { tenant: 't1' });
    await forgetLocal('test.relations.Supplier', 's1', { tenant: 't1' });
    await forgetLocal('test.relations.Country', 'TR');
    const reads = vi.spyOn(Repo.prototype, 'lookups');
    remoteCalls.length = 0;
    const [view] = await products.views([product]);
    assert.equal((view?.['brand'] as EntityDocument)['name'], 'Shared');
    assert.equal((view?.['supplier'] as EntityDocument)['name'], 'Supplies Inc');
    assert.equal(reads.mock.calls.length, 0);
    testMatch.same(remoteCalls, []);
    reads.mockRestore();
  });

  test('[entity-t278] a write retires the shared key; a read right after it does not put it back', async () => {
    await brands.update(brand['id'] as string, { name: 'Shared 2' });
    assert.equal(await lookups.get(key), undefined);
    const [view] = await products.views([product]);
    assert.equal((view?.['brand'] as EntityDocument)['name'], 'Shared 2');
    assert.equal(await lookups.get(key), undefined);
  });

  test('[entity-t279] with lookupEvents, a change of a lookup field, a trash and a remove leave {entity}.lookup-changed', async () => {
    const handled: [string, OutboxEvent['data']][] = [];
    const relay = EntityOutbox.create('relay-1')
      .configure({
        handlers: [
          {
            handle: (topic, data) => {
              handled.push([topic, data]);
              return Promise.resolve();
            },
          },
          listener,
        ],
      })
      .attach();
    await drainOutbox(relay);
    handled.length = 0;
    settings.$testSet(RelationSettings, { sharedLookupCache: 'lookups', lookupEvents: true });
    const id = brand['id'] as string;
    await brands.update(id, { code: 'SHR' });
    await brands.update(id, { name: 'Shared 3' });
    const gone = await brands.insert({ name: 'Gone' });
    await brands.trash(gone['id'] as string);
    await brands.remove(gone['id'] as string);
    const other = await brands.insert({ name: 'Other' });
    await brands.remove(other['id'] as string);
    await drainOutbox(relay);
    const events = handled
      .filter(([topic]) => topic === 'test.relations.brand.lookup-changed')
      .map(([, data]) => data as EntityEventData);
    // Events of different records written in the same millisecond go by revision.
    testMatch.same(events.map((e) => e.id).sort(), [id, gone['id'], other['id']].sort());
    testMatch.like(
      events.find((e) => e.id === id),
      {
        entity: 'test.relations.Brand',
        isolation: { tenant: 't1' },
      },
    );
  });

  test('[entity-t280] the listener is a broadcast consumer; an event clears the local lookup cache of the pod', async () => {
    settings.$testSet(RelationSettings, { sharedLookupCache: '', lookupEvents: true });
    const broker = BrokerMemory.create('lookups').configure({}).attach();
    await broker.connect();
    const subscribe = vi.spyOn(broker, 'subscribe');
    hub.useTopics(brokerHubTopics(broker));
    await hub.start();
    const onBroker = new EntityLookupListener();
    try {
      await onBroker.start();
      testMatch.like(subscribe.mock.calls[0]?.[0], {
        purpose: 'hub-topics',
        isBroadcast: true,
      });
      testMatch.like(
        subscribe.mock.calls[0]?.[0].topics,
        testMatch.someOf(['test.relations.brand.lookup-changed']),
      );
      await products.views([product]);
      const reads = vi.spyOn(Repo.prototype, 'lookups');
      await products.views([product]);
      assert.equal(reads.mock.calls.length, 0);
      await broker.publish('test.relations.brand.lookup-changed', {
        key: 'brand',
        data: {
          entity: 'test.relations.Brand',
          id: brand['id'],
          revision: 9,
          isolation: { tenant: 't1' },
        },
        dataVersion: 1,
      });
      await broker.drain();
      await products.views([product]);
      testMatch.same(
        reads.mock.calls.map((c) => c[0]),
        [[brand['id']]],
      );
      reads.mockRestore();
    } finally {
      await onBroker.stop();
      await hub.stop();
      hub.$testReset();
      await broker.close();
      brokers.$testReset();
    }
  });

  test('[entity-t281] the lookup topic is the FQN with each part in lowercase kebab-case, then lookup-changed', () => {
    assert.equal(
      entityNames.lookupTopic('velo.catalog.Brand'),
      'velo.catalog.brand.lookup-changed',
    );
    assert.equal(
      entityNames.lookupTopic('velo.shop.OrderLine'),
      'velo.shop.order-line.lookup-changed',
    );
    assert.equal(entityNames.lookupTopic('velo.web.HTMLPage'), 'velo.web.html-page.lookup-changed');
    // The shared lookup cache keys use the same form.
    assert.equal(entityNames.key('velo.shop.OrderLine'), 'velo.shop.order-line');
  });

  test('[entity-t282] with lookupEvents: no event on an insert or an update outside the lookup; one on a lookup update, a trash and a remove', async () => {
    assert.equal(new RelationSettings().lookupEvents, false);
    settings.$testSet(RelationSettings, { sharedLookupCache: '', lookupEvents: true });
    const handled: OutboxEvent[] = [];
    const relay = EntityOutbox.create('relay-2')
      .configure({ handlers: [{ handle: () => Promise.resolve() }] })
      .attach();
    await drainOutbox(relay);
    const outbox = recordStores.get('main').collection('leyyo_broker_outbox');
    const lookupEvents = async (): Promise<OutboxEvent[]> => {
      const records = await outbox.find({ isConsistent: true });
      const events = records
        .map((r) => r.value as unknown as OutboxEvent)
        .filter((e) => e.topic === 'test.relations.brand.lookup-changed');
      handled.push(...events);
      await drainOutbox(relay);
      return events;
    };
    const one = await brands.insert({ name: 'Evented', code: 'EVT' });
    const id = one['id'] as string;
    testMatch.same(await lookupEvents(), []);
    await brands.update(id, { code: 'EVT2' });
    testMatch.same(await lookupEvents(), []);
    await brands.update(id, { name: 'Evented 2' });
    const [updated] = await lookupEvents();
    testMatch.like(updated, {
      topic: 'test.relations.brand.lookup-changed',
      key: brands.urn(one),
      data: { entity: 'test.relations.Brand', id, isolation: { tenant: 't1' } },
    });
    await brands.trash(id);
    testMatch.like(
      (await lookupEvents()).map((e) => e.data),
      [{ id }],
    );
    await brands.remove(id);
    // A record in the trash has no lookup any more: its remove writes none.
    testMatch.same(await lookupEvents(), []);
    const live = await brands.insert({ name: 'Removed' });
    await lookupEvents();
    await brands.remove(live['id'] as string);
    testMatch.like(
      (await lookupEvents()).map((e) => e.data),
      [{ id: live['id'] }],
    );
  });

  test('[entity-t283] the listener subscribes to the lookup topics of the local and remote sources, also of one added after start', async () => {
    const broker = BrokerMemory.create('lookup-topics').configure({}).attach();
    await broker.connect();
    const subscribe = vi.spyOn(broker, 'subscribe');
    hub.useTopics(brokerHubTopics(broker));
    await hub.start();
    const onBroker = new EntityLookupListener();
    try {
      // Off (the default): it needs nothing.
      settings.$testSet(RelationSettings, { lookupEvents: false });
      await onBroker.start();
      testMatch.same(onBroker.topics, []);
      assert.equal(subscribe.mock.calls.length, 0);
      await onBroker.stop();
      settings.$testSet(RelationSettings, { lookupEvents: true });
      await onBroker.start();
      testMatch.same(
        onBroker.topics,
        testMatch.someOf([
          'test.relations.brand.lookup-changed',
          'test.relations.country.lookup-changed',
          'test.relations.supplier.lookup-changed',
        ]),
      );
      assert.ok(!onBroker.topics.includes('test.relations.late.lookup-changed'));
      lookupSources.remote('test.relations.Late', {
        lookupsOf: () => Promise.resolve({ items: [] }),
        refsOf: () => Promise.resolve({ items: [] }),
      });
      await vi.waitFor(() => {
        assert.ok(onBroker.topics.includes('test.relations.late.lookup-changed'));
      });
      await hub.whenSynced();
      assert.ok(hub.topics.includes('test.relations.late.lookup-changed'));
      assert.equal(subscribe.mock.calls.length, 2);
      testMatch.like(subscribe.mock.calls[1]?.[0], {
        purpose: 'hub-topics',
        isBroadcast: true,
      });
      // Every other topic is skipped.
      await onBroker.handle('test.relations.brand.record-trashed', {
        entity: 'test.relations.Brand',
        id: 'x',
        revision: 1,
      });
    } finally {
      await onBroker.stop();
      await hub.stop();
      hub.$testReset();
      await broker.close();
      brokers.$testReset();
    }
    testMatch.same(onBroker.topics, []);
  });

  test('[entity-t284] an event clears the local entry and the key of this service in its shared lookup cache', async () => {
    settings.$testSet(RelationSettings, { sharedLookupCache: 'lookups', lookupEvents: true });
    const fresh = await brands.insert({ name: 'Fresh' });
    const owner = await products.insert({ name: 'F', brand: { id: fresh['id'] } });
    const freshKey = `test.relations.brand:t1:lookup:${String(fresh['id'])}`;
    const broker = BrokerMemory.create('lookup-clear').configure({}).attach();
    await broker.connect();
    hub.useTopics(brokerHubTopics(broker));
    await hub.start();
    const onBroker = new EntityLookupListener();
    try {
      await onBroker.start();
      await products.views([owner]);
      testMatch.same(JSON.parse((await lookups.get(freshKey)) ?? '{}'), {
        en: { id: fresh['id'], name: 'Fresh' },
      });
      // Another service wrote it: this service's keys are cleared only by the event.
      await broker.publish('test.relations.brand.lookup-changed', {
        key: brands.urn(fresh),
        data: {
          entity: 'test.relations.Brand',
          id: fresh['id'],
          revision: 2,
          isolation: { tenant: 't1' },
        },
        dataVersion: 1,
      });
      await broker.drain();
      assert.equal(await lookups.get(freshKey), undefined);
      const reads = vi.spyOn(Repo.prototype, 'lookups');
      await products.views([owner]);
      testMatch.same(
        reads.mock.calls.map((c) => c[0]),
        [[fresh['id']]],
      );
      reads.mockRestore();
    } finally {
      await onBroker.stop();
      await hub.stop();
      hub.$testReset();
      await broker.close();
      brokers.$testReset();
    }
  });

  test('[entity-t285] an event retires the shared key before it clears the local one, so a read between them brings nothing old back', async () => {
    settings.$testSet(RelationSettings, { sharedLookupCache: 'lookups' });
    const late = await brands.insert({ name: 'Late' });
    const owner = await products.insert({ name: 'L', brand: { id: late['id'] } });
    const lateKey = `test.relations.brand:t1:lookup:${String(late['id'])}`;
    await brands.update(late['id'] as string, { name: 'Late 2' });
    // Another service has not heard of the rename yet: its shared key holds the old lookup.
    await lookups.set(lateKey, JSON.stringify({ en: { id: late['id'], name: 'Late' } }), 60);
    const name = async (): Promise<unknown> =>
      ((await products.views([owner]))[0]?.['brand'] as EntityDocument)['name'];
    assert.equal(await name(), 'Late');
    // A read of this pod runs while the event is handled.
    const retire = lookups.retire.bind(lookups);
    vi.spyOn(lookups, 'retire').mockImplementationOnce(async (...args) => {
      await name();
      return retire(...args);
    });
    await listener.handle(entityNames.lookupTopic('test.relations.Brand'), {
      entity: 'test.relations.Brand',
      id: late['id'] as string,
      revision: 2,
      isolation: { tenant: 't1' },
    });
    assert.equal(await name(), 'Late 2');
  });

  test('[entity-t286] a corrupt or foreign value in the shared lookup cache is a miss; the key is dropped and written again', async () => {
    settings.$testSet(RelationSettings, { sharedLookupCache: 'lookups' });
    for (const bad of ['{not json', '[1,2]', 'null']) {
      const broken = await brands.insert({ name: 'Broken' });
      const owner = await products.insert({ name: 'B', brand: { id: broken['id'] } });
      const brokenKey = `test.relations.brand:t1:lookup:${String(broken['id'])}`;
      await forgetLocal('test.relations.Brand', broken['id'] as string, { tenant: 't1' });
      await lookups.set(brokenKey, bad, 60);
      const [view] = await products.views([owner]);
      assert.equal((view?.['brand'] as EntityDocument)['name'], 'Broken', bad);
      testMatch.same(
        JSON.parse((await lookups.get(brokenKey)) ?? '{}'),
        { en: { id: broken['id'], name: 'Broken' } },
        bad,
      );
    }
  });

  test('[entity-t876] a record that is gone is kept as "not found" locally and shared, and read once', async () => {
    settings.$testSet(RelationSettings, { sharedLookupCache: 'lookups', lookupEvents: false });
    const gone = await brands.insert({ name: 'Gone' });
    const id = gone['id'] as string;
    const owner = await products.insert({ name: 'G', brand: { id } });
    const goneKey = `test.relations.brand:t1:lookup:${id}`;
    await brands.trash(id);
    // The trash retired the key, closed to readers for a while; past that time:
    await lookups.delete([goneKey]);
    const reads = vi.spyOn(Repo.prototype, 'lookups');
    try {
      const name = async (): Promise<unknown> =>
        ((await products.views([owner]))[0]?.['brand'] as EntityDocument)['name'];
      assert.equal(await name(), `?${id}`);
      testMatch.same(JSON.parse((await lookups.get(goneKey)) ?? '{}'), { '!': true });
      const sourceReads = (): number => reads.mock.calls.filter((c) => c[0].includes(id)).length;
      assert.equal(sourceReads(), 1);
      // The local cache alone (the shared key put aside), then (another pod) the shared one: the
      // source is not read again.
      await lookups.delete([goneKey]);
      assert.equal(await name(), `?${id}`);
      await lookups.set(goneKey, JSON.stringify({ '!': true }), 60);
      await forgetLocal('test.relations.Brand', id, { tenant: 't1' });
      assert.equal(await name(), `?${id}`);
      assert.equal(sourceReads(), 1);
    } finally {
      reads.mockRestore();
    }
  });

  test('[entity-t877] an insert of a given id clears "not found" everywhere: it writes lookup-changed, an insert of a uuid does not', async () => {
    settings.$testSet(RelationSettings, { sharedLookupCache: 'lookups', lookupEvents: true });
    const relay = EntityOutbox.create('relay-876')
      .configure({ handlers: [{ handle: () => Promise.resolve() }] })
      .attach();
    try {
      await drainOutbox(relay);
      const outbox = recordStores.get('main').collection('leyyo_broker_outbox');
      const changed = async (topic: string): Promise<unknown[]> => {
        const records = await outbox.find({ isConsistent: true });
        const ids = records
          .map((r) => r.value as unknown as OutboxEvent)
          .filter((e) => e.topic === topic)
          .map((e) => (e.data as { id: unknown }).id);
        await drainOutbox(relay);
        return ids;
      };
      const code = `Z${String(Date.now())}`;
      const country = await countries.insert({ id: code, name: 'Zed' });
      testMatch.same(await changed('test.relations.country.lookup-changed'), [code]);
      const brand = await brands.insert({ name: 'Zed brand', country: { id: code } });
      testMatch.same(await changed('test.relations.brand.lookup-changed'), []);
      const countryKey = `test.relations.country:-:lookup:${code}`;
      await countries.remove(code);
      await changed('test.relations.country.lookup-changed');
      // The remove retired the key, closed to readers for a while; past that time:
      await lookups.delete([countryKey]);
      const name = async (): Promise<unknown> =>
        ((await brands.views([brand]))[0]?.['country'] as EntityDocument)['name'];
      assert.equal(await name(), `?${code}`);
      testMatch.same(JSON.parse((await lookups.get(countryKey)) ?? '{}'), { '!': true });
      await countries.insert({ ...country, id: code, name: 'Zed again' });
      testMatch.same(await changed('test.relations.country.lookup-changed'), [code]);
      assert.equal(await lookups.get(countryKey), undefined);
      assert.equal(await name(), 'Zed again');
      await brands.trash(brand['id'] as string);
      testMatch.same(await changed('test.relations.brand.lookup-changed'), [brand['id']]);
    } finally {
      settings.$testSet(RelationSettings, { lookupEvents: false });
    }
  });

  test('[entity-t878] lookupMissTtlMs 0 keeps no "not found": the source is read for every view', async () => {
    settings.$testSet(RelationSettings, { sharedLookupCache: 'lookups', lookupMissTtlMs: 0 });
    const gone = await brands.insert({ name: 'Gone again' });
    const id = gone['id'] as string;
    const owner = await products.insert({ name: 'H', brand: { id } });
    await brands.trash(id);
    const reads = vi.spyOn(Repo.prototype, 'lookups');
    try {
      await products.views([owner]);
      await products.views([owner]);
      assert.equal(reads.mock.calls.filter((c) => c[0].includes(id)).length, 2);
      assert.equal(await lookups.get(`test.relations.brand:t1:lookup:${id}`), undefined);
    } finally {
      reads.mockRestore();
      settings.$testSet(RelationSettings, {
        lookupMissTtlMs: new RelationSettings().lookupMissTtlMs,
      });
    }
  });
});

describe('codes of a remote target', () => {
  test('[entity-t287] a value the remote does not find as an id is sent as a code; what is stored is the id', async () => {
    remoteCalls.length = 0;
    const product = await products.insert({ name: 'Coded', supplier: { id: 'SUP' } });
    testMatch.same(product['supplier'], { id: 's1', country: { id: 'TR' } });
    testMatch.same(remoteCalls, [
      { route: 'refsOf', ids: ['SUP'] },
      { route: 'refsByCode', ids: ['SUP'] },
    ]);
  });

  test('[entity-t288] an id found as an id asks for no codes; a value with :: is only a code', async () => {
    remoteCalls.length = 0;
    await products.insert({ name: 'By id', supplier: { id: 's2' } });
    testMatch.same(remoteCalls, [{ route: 'refsOf', ids: ['s2'] }]);
    remoteCalls.length = 0;
    const product = await products.insert({ name: 'Colons', supplier: { id: 'PA::RTS' } });
    testMatch.same(product['supplier'], { id: 's2', country: { id: 'TR' } });
    testMatch.same(remoteCalls, [{ route: 'refsByCode', ids: ['PA::RTS'] }]);
  });

  test('[entity-t289] a value found neither way fails the write; a remote without the route takes ids only', async () => {
    await assert.rejects(
      products.insert({ name: 'X', supplier: { id: 'NOPE' } }),
      RelationNotFoundError,
    );
    @Entity('test.relations.Vendor', { isolation: ['tenant'] })
    class Vendor {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText | undefined')
      @Unique({ isCode: true })
      code?: string;
    }
    @Entity('test.relations.Order', { isolation: ['tenant'], mode: 'historical' })
    class Order {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object | undefined')
      @Relation(() => Vendor)
      vendor?: unknown;
    }
    const calls: string[] = [];
    lookupSources.remote(Vendor, {
      lookupsOf: () => Promise.resolve({ items: [] }),
      refsOf: ({ ids }) => {
        calls.push(...ids);
        return Promise.resolve({ items: ids.filter((i) => i === 'v1').map((id) => ({ id })) });
      },
    });
    const orders = repo(Order, 'notes');
    testMatch.same((await orders.insert({ vendor: { id: 'v1' } }))['vendor'], { id: 'v1' });
    await assert.rejects(orders.insert({ vendor: { id: 'VEN' } }), RelationNotFoundError);
    testMatch.same(calls, ['v1', 'VEN']);
  });
});

describe('a relation to an entity named by its FQN', () => {
  test('[entity-t1209] writes the ref through the remote of the FQN; a missing record fails', async () => {
    @Entity('test.relations.Invoice', { isolation: ['tenant'], mode: 'historical' })
    class Invoice {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object | undefined')
      @Relation('test.elsewhere.TaxCode')
      taxCode?: unknown;
    }
    lookupSources.remote('test.elsewhere.TaxCode', {
      lookupsOf: ({ ids }) => Promise.resolve({ items: ids.map((id) => ({ id, name: 'VAT' })) }),
      refsOf: ({ ids }) =>
        Promise.resolve({
          items: ids.filter((i) => i === 'vat').map((id) => ({ id, rate: 20 })),
        }),
    });
    const invoices = repo(Invoice, 'notes');
    // Only the id: no class says what else the ref would hold.
    testMatch.same((await invoices.insert({ taxCode: { id: 'vat' } }))['taxCode'], { id: 'vat' });
    await assert.rejects(invoices.insert({ taxCode: { id: 'nope' } }), RelationNotFoundError);
  });

  test('[entity-t1210] has one stand-in per FQN, which is no entity of the service', () => {
    @Entity('test.relations.NamedTwice', { mode: 'current' })
    class NamedTwice {
      @Relation('test.elsewhere.Unit', { inRef: true })
      first!: unknown;
      @Relation('test.elsewhere.Unit')
      second!: unknown;
    }
    const { fields } = entityMeta.of(NamedTwice);
    const target = fields.get('first')?.relation?.target;
    assert.ok(target !== undefined);
    assert.equal(fields.get('second')?.relation?.target, target);
    assert.equal(target.name, 'Unit');
    assert.equal(entityMeta.of(target).fqn, 'test.elsewhere.Unit');
    testMatch.same(entityMeta.ref(NamedTwice)['first']?.shape, {});
    entityMeta.verify([NamedTwice]);
    const known = entityMeta.graph().edges.map((e) => entityMeta.of(e.owner).fqn);
    assert.ok(known.includes('test.relations.NamedTwice'));
    assert.ok(!known.includes('test.elsewhere.Unit'));
  });

  test('[entity-t1211] is to the class of the FQN once one is loaded', () => {
    @Entity('test.relations.Early', { mode: 'current' })
    class Early {
      @Relation('test.relations.LoadedLater', { inRef: true })
      later!: unknown;
    }
    const relation = entityMeta.of(Early).fields.get('later')?.relation;
    assert.equal(relation?.target.name, 'LoadedLater');
    @Entity('test.relations.LoadedLater', { mode: 'current' })
    class LoadedLater {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Relation(() => Country, { inRef: true })
      country!: unknown;
    }
    assert.equal(relation.target, LoadedLater);
    testMatch.same(Object.keys(entityMeta.ref(Early)['later']?.shape ?? {}), ['country']);
  });

  test('[entity-t1212] refuses a name that is no full FQN', () => {
    for (const name of ['TaxCode', '', 'velo..TaxCode', 'velo tax.TaxCode']) {
      assert.equal(
        testTool.codeOf(() => Relation(name)),
        'leyyo.entity.invalid-relation',
      );
    }
  });
});

describe('the interface of a ref of another service', () => {
  let dir = '';

  /** The records `leyyo extract` writes for `interface XRef extends BaseRef { ... }`. */
  const useRefs = (refs: Readonly<Record<string, Readonly<Record<string, string>>>>): void => {
    dir = mkdtempSync(join(tmpdir(), 'leyyo-entity-refs-'));
    mkdirSync(join(dir, 'leyyo'));
    const types = Object.fromEntries(
      Object.entries(refs).map(([fqn, fields]) => [
        fqn,
        {
          extends: ['leyyo.entity.BaseRef'],
          fields: Object.fromEntries(Object.entries(fields).map(([n, type]) => [n, { type }])),
        },
      ]),
    );
    writeFileSync(
      join(dir, 'leyyo', 'types.json'),
      JSON.stringify({ version: 1, package: { name: '@test/app' }, types, handlers: {} }),
    );
    packageAssets.useAppDir(dir);
    typeRecords.$testReset();
  };

  afterEach(() => {
    packageAssets.useAppDir(join(dir, 'none'));
    typeRecords.$testReset();
    rmSync(dir, { recursive: true, force: true });
  });

  test('[entity-t1215] says what a relation to the FQN copies besides the id', async () => {
    useRefs({
      'test.bank.CashAccountRef': {
        organization: 'test.bank.PayerRef',
        banks: 'test.bank.BankRef[] | undefined',
      },
      'test.bank.PayerRef': { country: 'test.bank.CountryRef' },
      'test.bank.CountryRef': {},
    });
    @Entity('test.relations.Statement', { isolation: ['tenant'], mode: 'current' })
    class Statement {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object | undefined')
      @Relation('test.bank.CashAccount')
      account?: unknown;
    }
    testMatch.same(
      entityMeta
        .graph([Statement])
        .indexPathsOf(Statement)
        .toSorted((a, b) => a.localeCompare(b, 'en')),
      [
        'account.banks.id',
        'account.id',
        'account.organization.country.id',
        'account.organization.id',
      ],
    );
    lookupSources.remote('test.bank.CashAccount', {
      lookupsOf: ({ ids }) => Promise.resolve({ items: ids.map((id) => ({ id, name: 'Cash' })) }),
      refsOf: ({ ids }) =>
        Promise.resolve({
          items: ids.map((id) => ({
            id,
            organization: { id: 'o1', country: { id: 'TR' }, name: 'not in the ref' },
            banks: [{ id: 'b1' }, { id: 'b2' }],
            balance: 5,
          })),
        }),
    });
    const written = await repo(Statement, 'notes').insert({ account: { id: 'a1' } });
    testMatch.same(written['account'], {
      id: 'a1',
      organization: { id: 'o1', country: { id: 'TR' } },
      banks: [{ id: 'b1' }, { id: 'b2' }],
    });
  });

  test('[entity-t1216] refuses a field that is no ref', () => {
    useRefs({ 'test.bank.TellerRef': { name: 'string' } });
    @Entity('test.relations.Desk', { mode: 'current' })
    class Desk {
      @Relation('test.bank.Teller')
      teller!: unknown;
    }
    assert.equal(
      testTool.codeOf(() => entityMeta.graph([Desk])),
      'leyyo.entity.invalid-ref-type',
    );
  });

  test('[entity-t1217] may name each other: the ref ends where the entity comes again', () => {
    useRefs({
      'test.bank.ParentRef': { child: 'test.bank.ChildRef' },
      'test.bank.ChildRef': { parent: 'test.bank.ParentRef' },
    });
    @Entity('test.relations.Loop', { mode: 'current' })
    class Loop {
      @Relation('test.bank.Parent', { inRef: true })
      top!: unknown;
    }
    testMatch.same(
      entityMeta
        .graph([Loop])
        .indexPathsOf(Loop)
        .filter((p) => p.split('.').length > 5),
      [],
    );
  });

  test('[entity-t1218] is not asked for once the class of the FQN is loaded', () => {
    useRefs({ 'test.relations.OwnRef': { organization: 'test.bank.PayerRef' } });
    @Entity('test.relations.Own', { mode: 'current' })
    class Own {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    @Entity('test.relations.OfOwn', { mode: 'current' })
    class OfOwn {
      @Relation('test.relations.Own', { inRef: true })
      own!: unknown;
    }
    assert.equal(entityMeta.of(OfOwn).fields.get('own')?.relation?.target, Own);
    testMatch.same(entityMeta.ref(OfOwn)['own']?.shape, {});
  });
});
