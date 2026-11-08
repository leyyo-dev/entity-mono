import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asl, DeveloperError, Field, settings } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import type { Pair } from '@leyyo/entity-types';
import {
  Entity,
  entityContext,
  entityMeta,
  entityStores,
  Enum,
  Filterable,
  InvalidCodeError,
  InvalidPortionError,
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
  type RemotePairSource,
} from '@leyyo/entity';
import { openStores } from './stores.ts';

/** The key of a developer error thrown by the call, or `undefined`. */
function codeOf(call: () => unknown): string | undefined {
  try {
    call();
  } catch (e) {
    return e instanceof DeveloperError ? e.code : undefined;
  }
  return undefined;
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
): Repo =>
  new (class extends Repo {
    constructor() {
      super(cls, { collection, cache: 'main', ...(ids === undefined ? {} : { ids }) });
    }
  })();

/** The suppliers the remote service has, by id. */
const SUPPLIERS: Record<string, string> = { s1: 'Supplies Inc', s2: 'Parts Ltd' };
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
      codeOf(() => {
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
      codeOf(() => {
        entityMeta.verify([TwoCodes]);
      }),
    ).toBe('leyyo.entity.invalid-code');
    @Entity('test.relations.NumberCode')
    class NumberCode {
      @Field('integer') @Unique({ isCode: true }) code!: number;
    }
    expect(
      codeOf(() => {
        entityMeta.verify([NumberCode]);
      }),
    ).toBe('leyyo.entity.invalid-code');
    @Entity('test.relations.GivenCode')
    class GivenCode {
      @Field('text') @Unique({ isCode: true }) code!: string;
    }
    expect(codeOf(() => repo(GivenCode, 'given_codes', 'given'))).toBe(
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
    const reads = vi.spyOn(Repo.prototype, 'getMany');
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
    const reads = vi.spyOn(Repo.prototype, 'getMany');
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
