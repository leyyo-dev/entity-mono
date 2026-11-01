import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DeveloperError, Field } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { MemoryCache } from '@leyyo/cache/testing';
import { DocumentCollection, documents } from '@leyyo/document';
import { MemoryDocumentStore } from '@leyyo/document/testing';
import { CouchbaseStore } from '@leyyo/document-couchbase';
import { RedisCache } from '@leyyo/cache-redis';
import {
  Derived,
  Entity,
  entityContext,
  Enum,
  Filterable,
  FilterFieldError,
  I18n,
  InvalidPortionError,
  IsolationMissingError,
  RecordNotFoundError,
  Relation,
  RelationNotFoundError,
  Repo,
  repositories,
  RevisionConflictError,
  Sortable,
  Unique,
  UniqueConflictError,
  UnknownFieldError,
  type EntityDocument,
} from '@leyyo/entity';

@Entity('test.repo.Country', { mode: 'current' })
class Country {
  @Field('text') id!: string;
  @Field('unknown') @I18n() name!: unknown;
}

@Entity('test.repo.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('text') id!: string;
  @Field('text') name!: string;
  @Relation(() => Country, { inPortion: true }) country!: unknown;
}

@Entity('test.repo.Product', {
  isolation: ['tenant'],
  mode: 'historical',
  unknownFields: 'reject',
  schema: 2,
  upgrades: {
    2: (d) => {
      d['label'] = d['title'];
      delete d['title'];
    },
  },
})
class Product {
  @Field('text') id!: string;
  @Field('text') @Filterable() @Sortable() name!: string;
  @Field('text') @Unique() code!: string;
  @Field('text')
  @Derived((d) => String(d['name']).toLowerCase().replaceAll(' ', '-'), {
    from: ['name'],
    when: 'insert',
  })
  slug!: string;
  @Relation(() => Brand, { mode: 'current' }) brand!: unknown;
  @Enum(['active', 'passive'], { inPortion: true }) @Filterable() status!: unknown;
  @Field('text | undefined') label?: string;
}

class CountryRepo extends Repo {
  constructor() {
    super(Country, { collection: 'countries', cache: 'main', ids: 'given' });
  }
}

class BrandRepo extends Repo {
  constructor() {
    super(Brand, { collection: 'brands', cache: 'main' });
  }
}

class ProductRepo extends Repo {
  constructor() {
    super(Product, { collection: 'products', cache: 'main' });
  }
}

let tenant: string | undefined = 't1';
let countries: CountryRepo;
let brands: BrandRepo;
let products: ProductRepo;
let bike: EntityDocument;
let acme: EntityDocument;

async function inTenant<R>(value: string | undefined, work: () => Promise<R>): Promise<R> {
  const before = tenant;
  tenant = value;
  try {
    return await work();
  } finally {
    tenant = before;
  }
}

// With COUCHBASE_URL and REDIS_URL set, the suite runs on real servers: a scope of its own in
// COUCHBASE_BUCKET (`leyyo_test`), dropped at the end, and a Redis key prefix of its own.
// Otherwise it runs on the memory store and cache.
const env = process.env;
const isReal = env['COUCHBASE_URL'] !== undefined && env['REDIS_URL'] !== undefined;
const run = `run_${String(process.pid)}_${String(Date.now())}`;
const COLLECTIONS = ['countries', 'brands', 'products', 'notes', 'trashes', 'outbox'];
let dropScope: (() => Promise<void>) | undefined;

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function openReal(): Promise<void> {
  const store = CouchbaseStore.create()
    .couchbase({
      url: env['COUCHBASE_URL'] ?? '',
      username: env['COUCHBASE_USERNAME'] ?? '',
      password: env['COUCHBASE_PASSWORD'] ?? '',
      bucket: env['COUCHBASE_BUCKET'] ?? 'leyyo_test',
      scope: run,
    })
    .attach();
  await store.connect();
  const manager = store.connected.bucket.collections();
  await manager.createScope(run);
  for (const name of COLLECTIONS) {
    await manager.createCollection(name, run);
  }
  for (const name of COLLECTIONS) {
    const collection = store.collection(name);
    // A new collection takes a moment before it accepts writes.
    for (let attempt = 0; ; attempt++) {
      try {
        await collection.native.upsert('probe', {});
        await collection.native.remove('probe');
        break;
      } catch (e) {
        if (attempt > 40) {
          throw e;
        }
        await wait(250);
      }
    }
    await store.native.query(`CREATE PRIMARY INDEX ON ${collection.keyspace}`);
  }
  dropScope = async () => {
    await manager.dropScope(run);
    await store.close();
  };
  await RedisCache.create('main')
    .redis({ url: env['REDIS_URL'] ?? '' })
    .cache({ prefix: `test-${run}` })
    .attach()
    .connect();
}

beforeAll(async () => {
  if (isReal) {
    await openReal();
  } else {
    await MemoryDocumentStore.create().attach().connect();
    await MemoryCache.create('main').cache({ prefix: 'test' }).attach().connect();
  }
  entityContext.use({
    user: () => 'u1',
    language: () => 'tr',
    isolation: { tenant: () => tenant },
  });
  countries = new CountryRepo();
  brands = new BrandRepo();
  products = new ProductRepo();
  await countries.insert({ id: 'TR', name: { tr: 'Türkiye', en: 'Turkey' } });
  acme = await brands.insert({ name: 'Acme', country: { id: 'TR' } });
  bike = await products.insert({
    name: 'Red Bike',
    code: 'RB1',
    brand: { id: acme['id'] },
    status: { id: 'active' },
  });
}, 60_000);

afterAll(async () => {
  await dropScope?.();
  await cache.get('main').close();
  documents.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[2.1] insert and read', () => {
  it('[2.1.1] fills the id, isolation, derived fields, portions and system fields', () => {
    expect(typeof bike['id']).toBe('string');
    expect(bike).toMatchObject({
      tenant: { id: 't1' },
      slug: 'red-bike',
      brand: { id: acme['id'], country: { id: 'TR' } },
      status: { id: 'active' },
      createdBy: ['u1'],
      updatedBy: ['u1'],
      _revision: 1,
      _schema: 2,
    });
    expect(bike['createdAt']).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it('[2.1.2] reads through the cache: the store once, then the cache', async () => {
    const reads = vi.spyOn(DocumentCollection.prototype, 'get');
    expect(await products.find(bike['id'] as string)).toEqual(bike);
    expect(await products.find(bike['id'] as string)).toEqual(bike);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('[2.1.3] remembers a missing record and get throws for it', async () => {
    const reads = vi.spyOn(DocumentCollection.prototype, 'get');
    expect(await products.find('nope')).toBeUndefined();
    expect(await products.exists('nope')).toBe(false);
    expect(reads).toHaveBeenCalledTimes(1);
    await expect(products.get('nope')).rejects.toThrow(RecordNotFoundError);
  });

  it('[2.1.4] reads many records in their order', async () => {
    const found = await products.getMany(['nope', bike['id'] as string]);
    expect(found.map((d) => d?.['code'])).toEqual([undefined, 'RB1']);
  });
});

describe('[2.2] isolation', () => {
  it('[2.2.1] another tenant does not see the record', async () => {
    expect(await inTenant('t2', () => products.find(bike['id'] as string))).toBeUndefined();
  });

  it('[2.2.2] a call without a tenant fails closed', async () => {
    await expect(inTenant(undefined, () => products.find(bike['id'] as string))).rejects.toThrow(
      IsolationMissingError,
    );
  });
});

describe('[2.3] unique fields', () => {
  it('[2.3.1] refuses a taken value and finds by it', async () => {
    await expect(products.insert({ name: 'Other', code: 'RB1' })).rejects.toThrow(
      UniqueConflictError,
    );
    expect((await products.findBy('code', 'RB1'))?.['id']).toBe(bike['id']);
    expect((await products.getBy('code', 'RB1'))['id']).toBe(bike['id']);
    expect(await products.findBy('code', 'none')).toBeUndefined();
    await expect(products.findBy('name', 'Red Bike')).rejects.toThrow(DeveloperError);
  });

  it('[2.3.2] the same value is free in another tenant', async () => {
    const other = await inTenant('t2', async () => {
      const brand = await brands.insert({ name: 'Acme', country: { id: 'TR' } });
      return products.insert({ name: 'Red Bike', code: 'RB1', brand: { id: brand['id'] } });
    });
    expect(other['tenant']).toEqual({ id: 't2' });
  });
});

describe('[2.4] updates', () => {
  it('[2.4.1] keeps insert-only derived fields, raises the revision and refuses a stale one', async () => {
    const next = await products.update(
      bike['id'] as string,
      { name: 'Blue Bike' },
      { revision: 1 },
    );
    expect(next).toMatchObject({
      name: 'Blue Bike',
      slug: 'red-bike',
      _revision: 2,
      createdBy: ['u1'],
    });
    await expect(
      products.update(bike['id'] as string, { name: 'X' }, { revision: 1 }),
    ).rejects.toThrow(RevisionConflictError);
    expect((await products.get(bike['id'] as string))['name']).toBe('Blue Bike');
  });

  it('[2.4.2] moves a unique value to its new key', async () => {
    await products.update(bike['id'] as string, { code: 'RB2' });
    expect(await products.findBy('code', 'RB1')).toBeUndefined();
    expect((await products.findBy('code', 'RB2'))?.['id']).toBe(bike['id']);
    const reuse = await products.insert({ name: 'Old code', code: 'RB1' });
    await products.remove(reuse['id'] as string);
  });

  it('[2.4.3] ignores repository fields and rejects unknown ones', async () => {
    const next = await products.update(bike['id'] as string, { createdBy: ['x'], _revision: 99 });
    expect(next['createdBy']).toEqual(['u1']);
    expect(next['_revision']).toBe(4);
    await expect(products.update(bike['id'] as string, { color: 'red' })).rejects.toThrow(
      UnknownFieldError,
    );
  });

  it('[2.4.4] replace removes the declared fields it leaves out', async () => {
    const next = await products.replace(bike['id'] as string, {
      name: 'Bike',
      code: 'RB2',
      label: 'x',
    });
    expect(next['status']).toBeUndefined();
    expect(next['brand']).toBeUndefined();
    expect(next['label']).toBe('x');
    expect(next['tenant']).toEqual({ id: 't1' });
  });

  it('[2.4.5] a missing record cannot be updated', async () => {
    await expect(products.update('nope', { name: 'x' })).rejects.toThrow(RecordNotFoundError);
  });
});

describe('[2.5] portions', () => {
  it('[2.5.1] refuses missing relations, unknown enum keys and plain values', async () => {
    await expect(products.insert({ name: 'A', code: 'A1', brand: { id: 'nope' } })).rejects.toThrow(
      RelationNotFoundError,
    );
    await expect(
      products.insert({ name: 'A', code: 'A1', status: { id: 'gone' } }),
    ).rejects.toThrow(InvalidPortionError);
    await expect(products.insert({ name: 'A', code: 'A1', brand: acme['id'] })).rejects.toThrow(
      InvalidPortionError,
    );
  });
});

describe('[2.6] trash', () => {
  it('[2.6.1] trashes, frees the unique value and recovers when it is free again', async () => {
    const item = await products.insert({ name: 'Lamp', code: 'L1' });
    const trashId = await products.trash(item['id'] as string);
    expect(await products.find(item['id'] as string)).toBeUndefined();
    const taker = await products.insert({ name: 'Other lamp', code: 'L1' });
    await expect(products.recover(trashId)).rejects.toThrow(UniqueConflictError);
    expect(await products.find(item['id'] as string)).toBeUndefined();
    await products.remove(taker['id'] as string);
    expect(await products.recover(trashId)).toBe(1);
    expect((await products.findBy('code', 'L1'))?.['id']).toBe(item['id']);
    await expect(products.recover(trashId)).rejects.toThrow(RecordNotFoundError);
  });
});

describe('[2.7] lists', () => {
  it('[2.7.1] filters by filterable fields within the tenant, without trashed records', async () => {
    const found = await products.list(
      { where: [{ name: 'name', op: 'eq', values: ['Lamp'] }] },
      { isConsistent: true },
    );
    expect(found.items.map((d) => d['code'])).toEqual(['L1']);
    expect(found.pagination).toEqual({ limit: 20, offset: 0, total: 1 });
  });

  it('[2.7.2] corrects the window and refuses other fields', async () => {
    const page = await products.list(
      { orderBy: [{ name: 'name', direction: 'asc' }] },
      { limit: 1000, offset: -5, isConsistent: true },
    );
    expect(page.pagination).toMatchObject({ limit: 100, offset: 0, total: 2 });
    expect(page.items.map((d) => d['name'])).toEqual(['Bike', 'Lamp']);
    await expect(
      products.list({ where: [{ name: 'code', op: 'eq', values: ['L1'] }] }),
    ).rejects.toThrow(FilterFieldError);
    await expect(products.list({ query: 'lamp' })).rejects.toThrow(FilterFieldError);
  });
});

describe('[2.8] projections', () => {
  it('[2.8.1] views, pairs and portions', async () => {
    const country = await countries.get('TR');
    expect(countries.view(country)).toEqual({
      id: 'TR',
      name: 'Türkiye',
      urn: 'country:TR',
      createdAt: country['createdAt'],
      createdBy: ['u1'],
      updatedAt: country['updatedAt'],
      updatedBy: ['u1'],
    });
    expect(countries.pair(country)).toEqual({ id: 'TR', name: 'Türkiye' });
    expect(await countries.pairs(['TR', 'XX'])).toEqual([{ id: 'TR', name: 'Türkiye' }]);
    expect(brands.portion(acme)).toEqual({ id: acme['id'], country: { id: 'TR' } });
    const view = products.view(bike);
    expect(Object.keys(view).some((k) => k.startsWith('_'))).toBe(false);
    expect(view['urn']).toBe(`product:t1:${String(bike['id'])}`);
  });
});

describe('[2.9] schema versions and failures', () => {
  it('[2.9.1] upgrades an old document when it is read', async () => {
    await documents
      .get()
      .collection('products')
      .insert('t1::old', {
        id: 'old',
        tenant: { id: 't1' },
        name: 'Old',
        title: 'From v1',
        _revision: 1,
      });
    expect(await products.get('old')).toMatchObject({ label: 'From v1', _schema: 2 });
  });

  it('[2.9.2] reads the store when the cache is down', async () => {
    const conn = cache.get('main');
    await conn.close();
    expect((await products.get(bike['id'] as string))['code']).toBe('RB2');
    await conn.connect();
  });
});

describe('[2.10] hooks', () => {
  it('[2.10.1] before hooks change the record, after hooks see the stored one', async () => {
    @Entity('test.repo.Note')
    class Note {
      @Field('text') id!: string;
      @Field('text') text!: string;
    }
    const seen: unknown[] = [];
    class NoteRepo extends Repo {
      constructor() {
        super(Note, { collection: 'notes' });
      }
      protected override beforeInsert(doc: EntityDocument): Promise<void> {
        doc['text'] = String(doc['text']).trim();
        return Promise.resolve();
      }
      protected override afterUpdate(next: EntityDocument): Promise<void> {
        seen.push(next['_revision']);
        return Promise.resolve();
      }
    }
    const notes = new NoteRepo();
    const note = await notes.insert({ text: '  hello  ' });
    expect(note['text']).toBe('hello');
    await notes.update(note['id'] as string, { text: 'bye' });
    expect(seen).toEqual([2]);
  });
});

describe('[2.11] filled views', () => {
  it("[2.11.1] fills nested portions with their sources' pairs, one read per target", async () => {
    const brand = await brands.insert({ name: 'Globex', country: { id: 'TR' } });
    const a = await products.insert({ name: 'Kettle', code: 'K1', brand: { id: brand['id'] } });
    const b = await products.insert({ name: 'Toaster', code: 'T1', brand: { id: brand['id'] } });
    const reads = vi.spyOn(Repo.prototype, 'getMany');
    const [first, second] = await products.views([a, b]);
    expect(first?.['brand']).toEqual({
      id: brand['id'],
      name: 'Globex',
      country: { id: 'TR', name: 'Türkiye' },
    });
    expect(second?.['brand']).toEqual(first?.['brand']);
    expect(reads.mock.calls.map((c) => (c[0] as unknown[]).length)).toEqual([1, 1]);
    expect(Object.keys(first ?? {}).some((k) => k.startsWith('_'))).toBe(false);
  });

  it('[2.11.2] a deleted source is reported, and the record keeps its portion', async () => {
    const brand = await brands.insert({ name: 'Initech', country: { id: 'TR' } });
    const item = await products.insert({ name: 'Stapler', code: 'S1', brand: { id: brand['id'] } });
    await brands.trash(brand['id'] as string);
    const view = await products.viewOf(item);
    expect(view['brand']).toMatchObject({
      id: brand['id'],
      isDeleted: true,
      country: { id: 'TR', name: 'Türkiye' },
    });
    expect((await products.get(item['id'] as string))['brand']).toEqual({
      id: brand['id'],
      country: { id: 'TR' },
    });
  });
});
