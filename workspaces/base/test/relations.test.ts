import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asl, DeveloperError, Field, hub, settings } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { brokerHubTopics, brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache, type CacheBase } from '@leyyo/cache';
import type { Pair } from '@leyyo/entity-types';
import {
  Entity,
  entityContext,
  entityNames,
  EntityPairListener,
  entityMeta,
  entityStores,
  Enum,
  Filterable,
  InvalidCodeError,
  InvalidPortionError,
  OutboxRelay,
  pairSources,
  Polymorphic,
  Relation,
  RelationNotFoundError,
  RelationSettings,
  Repo,
  repositories,
  StoreCollection,
  Unique,
  type EntityDocument,
  type EntityEventData,
  type OutboxEvent,
  type RemotePairSource,
} from '@leyyo/entity';
import { openCache, openStores } from './stores.ts';
import { repoOf, drainOutbox } from '@leyyo/entity/testing';

/** The key of a developer error thrown by the call, or `undefined`. */
// The read of records without the query filter, which every read of targets goes through.
interface Unfiltered {
  _getMany(ids: readonly (string | number)[]): Promise<unknown[]>;
}

@Entity('test.relations.Country')
class Country {
  @Field('text') id!: string;
  @Field('text') name!: string;
}

@Entity('test.relations.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('text') id!: string;
  @Field('text') name!: string;
  @Field('text | undefined') @Unique({ isCode: true }) code?: string;
  @Field('object | undefined') @Relation(() => Country, { inPortion: true }) country?: unknown;
}

@Entity('test.relations.Tag', { isolation: ['tenant'] })
class Tag {
  @Field('integer') id!: number;
  @Field('text') name!: string;
  @Field('text | undefined') @Unique({ isCode: true }) code?: string;
}

/** An entity of another service: read through its remote only. */
@Entity('test.relations.Supplier', { isolation: ['tenant'], mode: 'historical' })
class Supplier {
  @Field('text') id!: string;
  @Field('text | undefined') @Unique({ isCode: true }) code?: string;
  @Field('object | undefined') @Relation(() => Country, { inPortion: true }) country?: unknown;
}

/** An entity with neither a repository nor a remote. */
@Entity('test.relations.Maker', { isolation: ['tenant'] })
class Maker {
  @Field('text') id!: string;
}

@Entity('test.relations.Zone', { isolation: ['region'] })
class Zone {
  @Field('text') id!: string;
}

@Entity('test.relations.Product', { isolation: ['tenant'], mode: 'historical' })
class Product {
  @Field('text') id!: string;
  @Field('text') name!: string;
  @Field('object | undefined') @Relation(() => Brand) brand?: unknown;
  @Field('object[] | undefined') @Relation(() => Tag, { isMany: true }) tags?: unknown;
  @Field('object[] | undefined') @Enum(['new', 'sale'], { isMany: true }) labels?: unknown;
  @Field('object | undefined') @Relation(() => Supplier) supplier?: unknown;
  @Field('object | undefined') @Relation(() => Maker) maker?: unknown;
}

@Entity('test.relations.Note', { isolation: ['tenant'] })
class Note {
  @Field('text') id!: string;
  @Field('text') text!: string;
  @Field('object | undefined') @Polymorphic() @Filterable() about?: unknown;
  @Field('object[] | undefined') @Polymorphic({ isMany: true }) links?: unknown;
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
const supplierRemote: RemotePairSource = {
  pairsOf: ({ ids }) => {
    remoteCalls.push({ route: 'pairsOf', ids });
    if (isRemoteDown) {
      return Promise.reject(new Error('the supplier service is down'));
    }
    const items: Pair[] = ids.flatMap((id) => {
      const name = SUPPLIERS[id];
      return name === undefined ? [] : [{ id, name }];
    });
    return Promise.resolve({ items });
  },
  portionsOf: ({ ids }) => {
    remoteCalls.push({ route: 'portionsOf', ids });
    const items: EntityDocument[] = ids.flatMap((id) =>
      SUPPLIERS[id] === undefined ? [] : [{ id, country: { id: 'TR' }, name: 'not stored' }],
    );
    return Promise.resolve({ items });
  },
  portionsByCode: ({ codes }) => {
    remoteCalls.push({ route: 'portionsByCode', ids: codes });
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

beforeAll(async () => {
  closeStores = await openStores(
    ['countries', 'brands', 'tags', 'products', 'notes', 'zones', 'trashes', 'outbox'],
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
  pairSources.remote(Supplier, supplierRemote);
  await countries.insert({ id: 'TR', name: 'Türkiye' });
  acme = await brands.insert({ name: 'Acme', code: 'ACME', country: { id: 'TR' } });
  globex = await brands.insert({ name: 'Globex', code: 'GLX' });
  red = await tags.insert({ name: 'Red', code: 'red' });
  blue = await tags.insert({ name: 'Blue', code: 'blue' });
}, 60_000);

afterAll(async () => {
  await closeStores();
  entityStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  pairSources.$testReset();
  entityContext.$testReset();
  settings.$testReset();
});

describe('[15.1] identity', () => {
  it('[15.1.1] a record is named by its entity and id, the isolation only when it has one', async () => {
    const country = await countries.get('TR');
    expect(countries.ref(country)).toEqual({ entity: 'test.relations.Country', id: 'TR' });
    expect(brands.ref(acme)).toEqual({
      entity: 'test.relations.Brand',
      id: acme['id'],
      isolation: { tenant: 't1' },
    });
    expect(brands.view(acme)).not.toHaveProperty('urn');
  });

  it('[15.1.2] a polymorphic relation stores { entity, id } only, filtered by both', async () => {
    const note = await notes.insert({
      text: 'Check the brand',
      about: { entity: 'test.relations.Brand', id: acme['id'], name: 'dropped' },
      links: [
        { entity: 'test.relations.Country', id: 'TR' },
        { entity: 'test.relations.Brand', id: 'GLX' },
        { entity: 'test.relations.Country', id: 'TR' },
      ],
    });
    expect(note['about']).toEqual({ entity: 'test.relations.Brand', id: acme['id'] });
    expect(note['links']).toEqual([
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
    expect(found.items.map((n) => n['id'])).toEqual([note['id']]);
  });

  it('[15.1.3] a polymorphic relation names a known entity of its isolation or a global one', async () => {
    await expect(
      notes.insert({ text: 'x', about: { entity: 'test.relations.Nope', id: '1' } }),
    ).rejects.toThrow(InvalidPortionError);
    await expect(
      notes.insert({ text: 'x', about: { entity: 'test.relations.Zone', id: 'z1' } }),
    ).rejects.toThrow(InvalidPortionError);
    await expect(
      notes.insert({ text: 'x', about: { entity: 'test.relations.Brand', id: 'NOPE' } }),
    ).rejects.toThrow(RelationNotFoundError);
    await expect(notes.insert({ text: 'x', about: { id: acme['id'] } })).rejects.toThrow(
      InvalidPortionError,
    );
  });

  it('[15.1.4] views fill a polymorphic relation with the pair of its record', async () => {
    const note = await notes.insert({
      text: 'Two links',
      links: [
        { entity: 'test.relations.Brand', id: acme['id'] },
        { entity: 'test.relations.Country', id: 'TR' },
      ],
    });
    const [view] = await notes.views([note]);
    expect(view?.['links']).toEqual([
      { entity: 'test.relations.Brand', id: acme['id'], name: 'Acme' },
      { entity: 'test.relations.Country', id: 'TR', name: 'Türkiye' },
    ]);
  });
});

describe('[15.2] related values going in', () => {
  it('[15.2.1] a single value is one object and a list an array; empty ones are removed or []', async () => {
    await expect(products.insert({ name: 'A', brand: [{ id: acme['id'] }] })).rejects.toThrow(
      InvalidPortionError,
    );
    await expect(products.insert({ name: 'A', tags: { id: red['id'] } })).rejects.toThrow(
      InvalidPortionError,
    );
    await expect(products.insert({ name: 'A', labels: { id: 'new' } })).rejects.toThrow(
      InvalidPortionError,
    );
    const product = await products.insert({ name: 'Empty', brand: null, tags: null, labels: null });
    expect(product).not.toHaveProperty('brand');
    expect(product['tags']).toEqual([]);
    expect(product['labels']).toEqual([]);
  });

  it('[15.2.2] a list keeps its order and drops repeated ids; a name sent along is dropped', async () => {
    const product = await products.insert({
      name: 'Kettle',
      brand: { id: acme['id'], name: 'Not Acme' },
      tags: [{ id: blue['id'] }, { id: red['id'] }, { id: String(blue['id']) }],
      labels: [{ id: 'sale' }, { id: 'new' }, { id: 'sale' }],
    });
    expect(product['brand']).toEqual({ id: acme['id'], country: { id: 'TR' } });
    expect(product['tags']).toEqual([{ id: blue['id'] }, { id: red['id'] }]);
    expect(product['labels']).toEqual([{ id: 'sale' }, { id: 'new' }]);
  });

  it('[15.2.3] a value without the form of the target id is a code; what is stored is the id', async () => {
    const product = await products.insert({
      name: 'Lamp',
      brand: { id: 'GLX' },
      tags: [{ id: 'red' }, { id: red['id'] }, { id: 'blue' }],
    });
    expect(product['brand']).toEqual({ id: globex['id'] });
    expect(product['tags']).toEqual([{ id: red['id'] }, { id: blue['id'] }]);
    await expect(products.insert({ name: 'X', brand: { id: 'NONE' } })).rejects.toThrow(
      RelationNotFoundError,
    );
  });

  it('[15.2.4] a code in the form of the id is refused when written', async () => {
    await expect(
      brands.insert({ name: 'Bad', code: '9b2f6f3e-8f0e-4c3b-9a55-0c7f2a1d4e11' }),
    ).rejects.toThrow(InvalidCodeError);
    await expect(tags.insert({ name: 'Bad', code: '12' })).rejects.toThrow(InvalidCodeError);
    await expect(tags.update(red['id'] as number, { code: '7' })).rejects.toThrow(InvalidCodeError);
  });

  it('[15.2.5] a code is a text unique on its own, one per entity, of an entity whose ids have a form', () => {
    expect(
      testTool.codeOf(() => {
        @Entity('test.relations.BadWith')
        class BadWith {
          @Field('text') a!: string;
          @Field('text') @Unique({ with: ['a'], isCode: true }) code!: string;
        }
        return BadWith;
      }),
    ).toBe('leyyo.entity.invalid-code');
    @Entity('test.relations.TwoCodes')
    class TwoCodes {
      @Field('text') @Unique({ isCode: true }) a!: string;
      @Field('text') @Unique({ isCode: true }) b!: string;
    }
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([TwoCodes]);
      }),
    ).toBe('leyyo.entity.invalid-code');
    @Entity('test.relations.NumberCode')
    class NumberCode {
      @Field('integer') @Unique({ isCode: true }) code!: number;
    }
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([NumberCode]);
      }),
    ).toBe('leyyo.entity.invalid-code');
    @Entity('test.relations.GivenCode')
    class GivenCode {
      @Field('text') @Unique({ isCode: true }) code!: string;
    }
    expect(testTool.codeOf(() => repo(GivenCode, 'given_codes', 'given'))).toBe(
      'leyyo.entity.code-needs-id-form',
    );
  });

  it('[15.2.6] a relation to an entity without a repository or a remote is a developer error', async () => {
    await expect(products.insert({ name: 'X', maker: { id: 'm1' } })).rejects.toThrow(
      DeveloperError,
    );
  });
});

describe('[15.3] related values going out', () => {
  it('[15.3.1] a missing source is named ?{id} and deleted; an unreadable one only named', async () => {
    const product = await products.insert({ name: 'Drill', supplier: { id: 's1' } });
    const ghost = { ...product, brand: { id: 'gone' }, supplier: { id: 's9' } };
    const [view] = await products.views([ghost]);
    expect(view?.['brand']).toEqual({ id: 'gone', name: '?gone', isDeleted: true });
    expect(view?.['supplier']).toEqual({ id: 's9', name: '?s9', isDeleted: true });
    isRemoteDown = true;
    try {
      const [other] = await products.views([{ ...product, supplier: { id: 's2' } }]);
      expect(other?.['supplier']).toEqual({ id: 's2', name: '?s2' });
    } finally {
      isRemoteDown = false;
    }
  });
});

describe('[15.4] one read per target', () => {
  it('[15.4.1] reads of the same tick are joined into one store read', async () => {
    const one = await brands.insert({ name: 'One' });
    const two = await brands.insert({ name: 'Two' });
    const reads = vi.spyOn(StoreCollection.prototype, 'getMany');
    const singles = vi.spyOn(StoreCollection.prototype, 'get');
    const [a, b, many] = await Promise.all([
      brands.find('x-1'),
      brands.find('x-2'),
      brands.getMany(['x-3', 'x-1']),
    ]);
    expect([a, b, many]).toEqual([undefined, undefined, [undefined, undefined]]);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(reads.mock.calls[0]?.[0]).toHaveLength(3);
    expect(singles).not.toHaveBeenCalled();
    reads.mockRestore();
    singles.mockRestore();
    expect((await brands.getMany([one['id'] as string, two['id'] as string])).length).toBe(2);
  });

  it('[15.4.2] a target is read in parts of RelationSettings.partSize', async () => {
    settings.$testSet(RelationSettings, { partSize: 2 });
    try {
      const reads = vi.spyOn(StoreCollection.prototype, 'getMany');
      await brands.getMany(['p-1', 'p-2', 'p-3', 'p-4', 'p-5']);
      expect(reads.mock.calls.map((c) => c[0].length)).toEqual([2, 2, 1]);
      reads.mockRestore();
    } finally {
      settings.$testSet(RelationSettings, { partSize: 500 });
    }
  });

  it('[15.4.3] a write reads each target once, ids and codes, every target at the same time', async () => {
    const reads = vi.spyOn(Repo.prototype as unknown as Unfiltered, '_getMany');
    const product = await products.insert({
      name: 'Toaster',
      brand: { id: acme['id'] },
      tags: [{ id: red['id'] }, { id: 'blue' }, { id: String(red['id']) }],
      supplier: { id: 's2' },
    });
    expect(reads.mock.calls.map((c) => c[0].length).sort()).toEqual([1, 1]);
    reads.mockRestore();
    expect(product['supplier']).toEqual({ id: 's2', country: { id: 'TR' } });
    expect(remoteCalls.at(-1)).toEqual({ route: 'portionsOf', ids: ['s2'] });
  });

  it('[15.4.4] views read each target once for all the records, through the local pair cache', async () => {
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
    const reads = vi.spyOn(Repo.prototype as unknown as Unfiltered, '_getMany');
    remoteCalls.length = 0;
    const [first, second] = await products.views([a, b]);
    expect(first?.['brand']).toEqual({
      id: acme['id'],
      name: 'Acme',
      country: { id: 'TR', name: 'Türkiye' },
    });
    expect(second?.['tags']).toEqual([
      { id: red['id'], name: 'Red' },
      { id: blue['id'], name: 'Blue' },
    ]);
    expect(second?.['supplier']).toEqual({
      id: 's1',
      name: 'Supplies Inc',
      country: { id: 'TR', name: 'Türkiye' },
    });
    const sizes = reads.mock.calls.map((c) => c[0].length);
    // Brands, tags and the country, at most once each; the pair cache may hold some already.
    expect(sizes.length).toBeLessThanOrEqual(3);
    expect(remoteCalls.filter((c) => c.route === 'pairsOf').length).toBeLessThanOrEqual(1);
    reads.mockClear();
    remoteCalls.length = 0;
    await products.views([a, b]);
    expect(reads).not.toHaveBeenCalled();
    expect(remoteCalls).toEqual([]);
    // A write of this process clears its record from the pair cache.
    await brands.update(acme['id'] as string, { name: 'Acme Corp' });
    const [renamed] = await products.views([a]);
    expect((renamed?.['brand'] as EntityDocument)['name']).toBe('Acme Corp');
    reads.mockRestore();
  });

  it('[15.4.5] the call memo keeps what was read for the rest of the call; a write forgets it', async () => {
    const conn = cache.get('main');
    const gets = vi.spyOn(conn, 'get');
    await asl.$test({}, async () => {
      await brands.find(globex['id'] as string);
      await brands.find(globex['id'] as string);
      expect(gets).toHaveBeenCalledTimes(1);
      await brands.update(globex['id'] as string, { name: 'Globex Inc' });
      expect((await brands.get(globex['id'] as string))['name']).toBe('Globex Inc');
      expect(gets).toHaveBeenCalledTimes(2);
    });
    gets.mockClear();
    await brands.find(globex['id'] as string);
    await brands.find(globex['id'] as string);
    expect(gets).toHaveBeenCalledTimes(2);
    gets.mockRestore();
  });
});

describe('[15.5] who wrote', () => {
  it('[15.5.1] createdBy is [client, user, actor], trailing empty slots and an actor equal to the user left out', async () => {
    const written = async (): Promise<unknown> =>
      (await countries.insert({ id: `C${String(Date.now())}${String(Math.random())}`, name: 'x' }))[
        'createdBy'
      ];
    client = undefined;
    user = undefined;
    actor = undefined;
    expect(await written()).toEqual([null]);
    client = 'billing-service';
    expect(await written()).toEqual(['billing-service']);
    client = 'web';
    user = 'u1';
    expect(await written()).toEqual(['web', 'u1']);
    actor = 'u1';
    expect(await written()).toEqual(['web', 'u1']);
    actor = 'admin';
    expect(await written()).toEqual(['web', 'u1', 'admin']);
    user = undefined;
    expect(await written()).toEqual(['web', null, 'admin']);
    client = undefined;
    actor = undefined;
  });
});

describe('[15.6] another tenant', () => {
  it('[15.6.1] the pair cache keeps the pairs of each isolation apart', async () => {
    tenant = 't2';
    try {
      const brand = await brands.insert({ name: 'Other Acme', code: 'ACME' });
      const product = await products.insert({ name: 'P', brand: { id: 'ACME' } });
      expect(product['brand']).toEqual({ id: brand['id'] });
      const [view] = await products.views([{ ...product, tags: [{ id: red['id'] }] }]);
      expect((view?.['brand'] as EntityDocument)['name']).toBe('Other Acme');
      // The tag of t1 is not a record of t2.
      expect(view?.['tags']).toEqual([
        { id: red['id'], name: `?${String(red['id'])}`, isDeleted: true },
      ]);
    } finally {
      tenant = 't1';
    }
  });
});

describe('[15.7] the shared pair cache and pair events', () => {
  const listener = new EntityPairListener();
  /** What another pod has: an empty local pair cache for the record (the shared one is kept). */
  const forgetLocal = async (entity: string, id: string, isolation?: Record<string, string>) => {
    const { sharedPairCache } = settings.get(RelationSettings);
    settings.$testSet(RelationSettings, { sharedPairCache: '' });
    await listener.handle(entityNames.pairTopic(entity), {
      entity,
      id,
      revision: 0,
      ...(isolation === undefined ? {} : { isolation }),
    });
    settings.$testSet(RelationSettings, { sharedPairCache });
  };
  let pairs: CacheBase;
  let brand: EntityDocument;
  let product: EntityDocument;
  let key: string;

  beforeAll(async () => {
    pairs = await openCache('pairs', 'pairs', `run_${String(process.pid)}_${String(Date.now())}`);
    settings.$testSet(RelationSettings, { sharedPairCache: 'pairs' });
    brand = await brands.insert({ name: 'Shared' });
    product = await products.insert({
      name: 'S',
      brand: { id: brand['id'] },
      supplier: { id: 's1' },
    });
    key = `test.relations.brand:t1:pair:${String(brand['id'])}`;
  });

  afterAll(async () => {
    settings.$testSet(RelationSettings, { sharedPairCache: '', pairEvents: false });
    await pairs.close();
  });

  it('[15.7.1] views read the local pair cache, then the shared one, then the source; remotes too', async () => {
    // Earlier tests left the supplier and its country in the local pair cache.
    await forgetLocal('test.relations.Supplier', 's1', { tenant: 't1' });
    await forgetLocal('test.relations.Country', 'TR');
    await products.views([product]);
    expect(JSON.parse((await pairs.get(key)) ?? '{}')).toEqual({
      en: { id: brand['id'], name: 'Shared' },
    });
    expect(await pairs.get('test.relations.supplier:t1:pair:s1')).toBeDefined();
    await forgetLocal('test.relations.Brand', brand['id'] as string, { tenant: 't1' });
    await forgetLocal('test.relations.Supplier', 's1', { tenant: 't1' });
    await forgetLocal('test.relations.Country', 'TR');
    const reads = vi.spyOn(Repo.prototype as unknown as Unfiltered, '_getMany');
    remoteCalls.length = 0;
    const [view] = await products.views([product]);
    expect((view?.['brand'] as EntityDocument)['name']).toBe('Shared');
    expect((view?.['supplier'] as EntityDocument)['name']).toBe('Supplies Inc');
    expect(reads).not.toHaveBeenCalled();
    expect(remoteCalls).toEqual([]);
    reads.mockRestore();
  });

  it('[15.7.2] a write retires the shared key; a read right after it does not put it back', async () => {
    await brands.update(brand['id'] as string, { name: 'Shared 2' });
    expect(await pairs.get(key)).toBeUndefined();
    const [view] = await products.views([product]);
    expect((view?.['brand'] as EntityDocument)['name']).toBe('Shared 2');
    expect(await pairs.get(key)).toBeUndefined();
  });

  it('[15.7.3] with pairEvents, a change of a pair field, a trash and a remove leave {entity}.pair-changed', async () => {
    const handled: [string, OutboxEvent['data']][] = [];
    const relay = new OutboxRelay({
      handlers: [
        {
          handle: (topic, data) => {
            handled.push([topic, data]);
            return Promise.resolve();
          },
        },
        listener,
      ],
    });
    await drainOutbox(relay);
    handled.length = 0;
    settings.$testSet(RelationSettings, { sharedPairCache: 'pairs', pairEvents: true });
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
      .filter(([topic]) => topic === 'test.relations.brand.pair-changed')
      .map(([, data]) => data as EntityEventData);
    // Events of different records written in the same millisecond go by revision.
    expect(events.map((e) => e.id).sort()).toEqual([id, gone['id'], other['id']].sort());
    expect(events.find((e) => e.id === id)).toMatchObject({
      entity: 'test.relations.Brand',
      isolation: { tenant: 't1' },
    });
  });

  it('[15.7.4] the listener is a broadcast consumer; an event clears the local pair cache of the pod', async () => {
    settings.$testSet(RelationSettings, { sharedPairCache: '', pairEvents: true });
    const broker = BrokerMemory.create('pairs').configure({}).attach();
    await broker.connect();
    const subscribe = vi.spyOn(broker, 'subscribe');
    hub.useTopics(brokerHubTopics(broker));
    await hub.start();
    const onBroker = new EntityPairListener();
    try {
      await onBroker.start();
      expect(subscribe.mock.calls[0]?.[0]).toMatchObject({
        purpose: 'hub-topics',
        isBroadcast: true,
      });
      expect(subscribe.mock.calls[0]?.[0].topics).toContain('test.relations.brand.pair-changed');
      await products.views([product]);
      const reads = vi.spyOn(Repo.prototype as unknown as Unfiltered, '_getMany');
      await products.views([product]);
      expect(reads).not.toHaveBeenCalled();
      await broker.publish('test.relations.brand.pair-changed', {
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
      expect(reads.mock.calls.map((c) => c[0])).toEqual([[brand['id']]]);
      reads.mockRestore();
    } finally {
      await onBroker.stop();
      await hub.stop();
      hub.$testReset();
      await broker.close();
      brokers.$testReset();
    }
  });

  it('[15.7.5] the pair topic is the FQN with each part in lowercase kebab-case, then pair-changed', () => {
    expect(entityNames.pairTopic('com.acme.catalog.Brand')).toBe(
      'com.acme.catalog.brand.pair-changed',
    );
    expect(entityNames.pairTopic('com.acme.shop.OrderLine')).toBe(
      'com.acme.shop.order-line.pair-changed',
    );
    expect(entityNames.pairTopic('com.acme.web.HTMLPage')).toBe(
      'com.acme.web.html-page.pair-changed',
    );
    // The shared pair cache keys use the same form.
    expect(entityNames.key('com.acme.shop.OrderLine')).toBe('com.acme.shop.order-line');
  });

  it('[15.7.6] with pairEvents: no event on an insert or an update outside the pair; one on a pair update, a trash and a remove', async () => {
    expect(new RelationSettings().pairEvents).toBe(false);
    settings.$testSet(RelationSettings, { sharedPairCache: '', pairEvents: true });
    const handled: OutboxEvent[] = [];
    const relay = new OutboxRelay({ handlers: [{ handle: () => Promise.resolve() }] });
    await drainOutbox(relay);
    const outbox = entityStores.get('main').collection('outbox');
    const pairEvents = async (): Promise<OutboxEvent[]> => {
      const records = await outbox.find({ isConsistent: true });
      const events = records
        .map((r) => r.value as unknown as OutboxEvent)
        .filter((e) => e.topic === 'test.relations.brand.pair-changed');
      handled.push(...events);
      await drainOutbox(relay);
      return events;
    };
    const one = await brands.insert({ name: 'Evented', code: 'EVT' });
    const id = one['id'] as string;
    expect(await pairEvents()).toEqual([]);
    await brands.update(id, { code: 'EVT2' });
    expect(await pairEvents()).toEqual([]);
    await brands.update(id, { name: 'Evented 2' });
    const [updated] = await pairEvents();
    expect(updated).toMatchObject({
      topic: 'test.relations.brand.pair-changed',
      key: brands.urn(one),
      data: { entity: 'test.relations.Brand', id, isolation: { tenant: 't1' } },
    });
    await brands.trash(id);
    expect((await pairEvents()).map((e) => e.data)).toMatchObject([{ id }]);
    await brands.remove(id);
    // A record in the trash has no pair any more: its remove writes none.
    expect(await pairEvents()).toEqual([]);
    const live = await brands.insert({ name: 'Removed' });
    await pairEvents();
    await brands.remove(live['id'] as string);
    expect((await pairEvents()).map((e) => e.data)).toMatchObject([{ id: live['id'] }]);
  });

  it('[15.7.7] the listener subscribes to the pair topics of the local and remote sources, also of one added after start', async () => {
    const broker = BrokerMemory.create('pair-topics').configure({}).attach();
    await broker.connect();
    const subscribe = vi.spyOn(broker, 'subscribe');
    hub.useTopics(brokerHubTopics(broker));
    await hub.start();
    const onBroker = new EntityPairListener();
    try {
      // Off (the default): it needs nothing.
      settings.$testSet(RelationSettings, { pairEvents: false });
      await onBroker.start();
      expect(onBroker.topics).toEqual([]);
      expect(subscribe).not.toHaveBeenCalled();
      await onBroker.stop();
      settings.$testSet(RelationSettings, { pairEvents: true });
      await onBroker.start();
      expect(onBroker.topics).toEqual(
        expect.arrayContaining([
          'test.relations.brand.pair-changed',
          'test.relations.country.pair-changed',
          'test.relations.supplier.pair-changed',
        ]),
      );
      expect(onBroker.topics).not.toContain('test.relations.late.pair-changed');
      pairSources.remote('test.relations.Late', {
        pairsOf: () => Promise.resolve({ items: [] }),
        portionsOf: () => Promise.resolve({ items: [] }),
      });
      await vi.waitFor(() => {
        expect(onBroker.topics).toContain('test.relations.late.pair-changed');
      });
      await hub.whenSynced();
      expect(hub.topics).toContain('test.relations.late.pair-changed');
      expect(subscribe).toHaveBeenCalledTimes(2);
      expect(subscribe.mock.calls[1]?.[0]).toMatchObject({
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
    expect(onBroker.topics).toEqual([]);
  });

  it('[15.7.8] an event clears the local entry and the key of this service in its shared pair cache', async () => {
    settings.$testSet(RelationSettings, { sharedPairCache: 'pairs', pairEvents: true });
    const fresh = await brands.insert({ name: 'Fresh' });
    const owner = await products.insert({ name: 'F', brand: { id: fresh['id'] } });
    const freshKey = `test.relations.brand:t1:pair:${String(fresh['id'])}`;
    const broker = BrokerMemory.create('pair-clear').configure({}).attach();
    await broker.connect();
    hub.useTopics(brokerHubTopics(broker));
    await hub.start();
    const onBroker = new EntityPairListener();
    try {
      await onBroker.start();
      await products.views([owner]);
      expect(JSON.parse((await pairs.get(freshKey)) ?? '{}')).toEqual({
        en: { id: fresh['id'], name: 'Fresh' },
      });
      // Another service wrote it: this service's keys are cleared only by the event.
      await broker.publish('test.relations.brand.pair-changed', {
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
      expect(await pairs.get(freshKey)).toBeUndefined();
      const reads = vi.spyOn(Repo.prototype as unknown as Unfiltered, '_getMany');
      await products.views([owner]);
      expect(reads.mock.calls.map((c) => c[0])).toEqual([[fresh['id']]]);
      reads.mockRestore();
    } finally {
      await onBroker.stop();
      await hub.stop();
      hub.$testReset();
      await broker.close();
      brokers.$testReset();
    }
  });

  it('[15.7.9] an event retires the shared key before it clears the local one, so a read between them brings nothing old back', async () => {
    settings.$testSet(RelationSettings, { sharedPairCache: 'pairs' });
    const late = await brands.insert({ name: 'Late' });
    const owner = await products.insert({ name: 'L', brand: { id: late['id'] } });
    const lateKey = `test.relations.brand:t1:pair:${String(late['id'])}`;
    await brands.update(late['id'] as string, { name: 'Late 2' });
    // Another service has not heard of the rename yet: its shared key holds the old pair.
    await pairs.set(lateKey, JSON.stringify({ en: { id: late['id'], name: 'Late' } }), 60);
    const name = async (): Promise<unknown> =>
      ((await products.views([owner]))[0]?.['brand'] as EntityDocument)['name'];
    expect(await name()).toBe('Late');
    // A read of this pod runs while the event is handled.
    const retire = pairs.retire.bind(pairs);
    vi.spyOn(pairs, 'retire').mockImplementationOnce(async (...args) => {
      await name();
      return retire(...args);
    });
    await listener.handle(entityNames.pairTopic('test.relations.Brand'), {
      entity: 'test.relations.Brand',
      id: late['id'] as string,
      revision: 2,
      isolation: { tenant: 't1' },
    });
    expect(await name()).toBe('Late 2');
  });
});

describe('[15.8] codes of a remote target', () => {
  it('[15.8.1] a value the remote does not find as an id is sent as a code; what is stored is the id', async () => {
    remoteCalls.length = 0;
    const product = await products.insert({ name: 'Coded', supplier: { id: 'SUP' } });
    expect(product['supplier']).toEqual({ id: 's1', country: { id: 'TR' } });
    expect(remoteCalls).toEqual([
      { route: 'portionsOf', ids: ['SUP'] },
      { route: 'portionsByCode', ids: ['SUP'] },
    ]);
  });

  it('[15.8.2] an id found as an id asks for no codes; a value with :: is only a code', async () => {
    remoteCalls.length = 0;
    await products.insert({ name: 'By id', supplier: { id: 's2' } });
    expect(remoteCalls).toEqual([{ route: 'portionsOf', ids: ['s2'] }]);
    remoteCalls.length = 0;
    const product = await products.insert({ name: 'Colons', supplier: { id: 'PA::RTS' } });
    expect(product['supplier']).toEqual({ id: 's2', country: { id: 'TR' } });
    expect(remoteCalls).toEqual([{ route: 'portionsByCode', ids: ['PA::RTS'] }]);
  });

  it('[15.8.3] a value found neither way fails the write; a remote without the route takes ids only', async () => {
    await expect(products.insert({ name: 'X', supplier: { id: 'NOPE' } })).rejects.toThrow(
      RelationNotFoundError,
    );
    @Entity('test.relations.Vendor', { isolation: ['tenant'] })
    class Vendor {
      @Field('text') id!: string;
      @Field('text | undefined') @Unique({ isCode: true }) code?: string;
    }
    @Entity('test.relations.Order', { isolation: ['tenant'], mode: 'historical' })
    class Order {
      @Field('text') id!: string;
      @Field('object | undefined') @Relation(() => Vendor) vendor?: unknown;
    }
    const calls: string[] = [];
    pairSources.remote(Vendor, {
      pairsOf: () => Promise.resolve({ items: [] }),
      portionsOf: ({ ids }) => {
        calls.push(...ids);
        return Promise.resolve({ items: ids.filter((i) => i === 'v1').map((id) => ({ id })) });
      },
    });
    const orders = repo(Order, 'notes');
    expect((await orders.insert({ vendor: { id: 'v1' } }))['vendor']).toEqual({ id: 'v1' });
    await expect(orders.insert({ vendor: { id: 'VEN' } })).rejects.toThrow(RelationNotFoundError);
    expect(calls).toEqual(['v1', 'VEN']);
  });
});
