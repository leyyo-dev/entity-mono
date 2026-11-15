import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  asl,
  connections,
  definePipe,
  DeveloperError,
  Field,
  fieldGuard,
  ForbiddenError,
  GatewayTimeoutError,
  permissionCheck,
  ServiceUnavailableError,
  settings,
  ValidationError,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { cache, CacheUnavailableError } from '@leyyo/cache';
import {
  Derived,
  Entity,
  entityContext,
  Enum,
  Filterable,
  FieldNotWritableError,
  FilterFieldError,
  I18n,
  InvalidFilterError,
  Immutable,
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
  entityStores,
  StoreCollection,
  entityCacheClearer,
  EntityCacheSettings,
  pairSources,
} from '@leyyo/entity';
import { applySchema, openStores } from './stores.ts';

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

@Entity('test.repo.Account', { mode: 'current' })
class Account {
  @Field('text') id!: string;
  @Field('text') @Immutable() number!: string;
  @Field('text') holder!: string;
}

const Trim = definePipe({
  fqn: 'test.repo.Trim',
  mode: 'beforeValidate',
  transform: (value) => (typeof value === 'string' ? value.trim() : value),
});

@Entity('test.repo.Ledger', { mode: 'current' })
class Ledger {
  @Field('text') id!: string;
  @Field('text') @Trim() @Immutable() number!: string;
  @Field('text | undefined') holder?: string;
}

class LedgerRepo extends Repo {
  constructor() {
    super(Ledger, { collection: 'ledgers', cache: 'main', ids: 'given' });
  }
}

// Two deploys of one entity during a rolling deploy: the same name, store and cache.
@Entity('test.repo.ShapeOld', { mode: 'current', schema: 1 })
class ShapeOld {
  @Field('text') id!: string;
  @Field('text | undefined') title?: string;
}

@Entity('test.repo.ShapeNew', {
  mode: 'current',
  schema: 2,
  upgrades: {
    2: (d) => {
      d['label'] = d['title'];
      delete d['title'];
    },
  },
})
class ShapeNew {
  @Field('text') id!: string;
  @Field('text | undefined') label?: string;
}

class ShapeOldRepo extends Repo {
  constructor() {
    super(ShapeOld, { name: 'shape', collection: 'shapes', cache: 'main', ids: 'given' });
  }
}

class ShapeNewRepo extends Repo {
  constructor() {
    super(ShapeNew, { name: 'shape', collection: 'shapes', cache: 'main', ids: 'given' });
  }
}

class AccountRepo extends Repo {
  constructor() {
    super(Account, { collection: 'accounts', cache: 'main', ids: 'given' });
  }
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
let closeStores: () => Promise<void>;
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

beforeAll(async () => {
  closeStores = await openStores(
    [
      'countries',
      'brands',
      'products',
      'notes',
      'trashes',
      'outbox',
      'accounts',
      'orders',
      'snippets',
      'ledgers',
      'shapes',
    ],
    'test',
  );
  entityContext.use({
    user: () => 'u1',
    language: () => 'tr',
    isolation: { tenant: () => tenant },
  });
  countries = new CountryRepo();
  brands = new BrandRepo();
  products = new ProductRepo();
  // A deploy step: the unique indexes exist before the first write.
  await applySchema();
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
  await closeStores();
  entityStores.$testReset();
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
      createdBy: [null, 'u1'],
      updatedBy: [null, 'u1'],
      _revision: 1,
      _schema: 2,
    });
    expect(bike['createdAt']).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it('[2.1.2] reads through the cache: the store once, then the cache', async () => {
    const reads = vi.spyOn(StoreCollection.prototype, 'get');
    expect(await products.find(bike['id'] as string)).toEqual(bike);
    expect(await products.find(bike['id'] as string)).toEqual(bike);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('[2.1.3] remembers a missing record and get throws for it', async () => {
    const reads = vi.spyOn(StoreCollection.prototype, 'get');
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

  it('[2.3.3] a link holds the full key of the record, has no entry of not found, and is read in one command', async () => {
    await inTenant('t3', async () => {
      expect(await products.findBy('code', 'NEW1')).toBeUndefined();
      const added = await products.insert({ name: 'New One', code: 'NEW1' });
      expect((await products.findBy('code', 'NEW1'))?.['id']).toBe(added['id']);
      const follow = vi.spyOn(cache.get('main'), 'follow');
      const reads = vi.spyOn(StoreCollection.prototype, 'get');
      expect((await products.findBy('code', 'NEW1'))?.['id']).toBe(added['id']);
      expect(follow).toHaveBeenCalledTimes(1);
      expect(reads).not.toHaveBeenCalled();
      follow.mockRestore();
      reads.mockRestore();
    });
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
      createdBy: [null, 'u1'],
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

  it('[2.4.3] refuses another value of repository fields, takes the same, and rejects unknown ones', async () => {
    await expect(
      products.update(bike['id'] as string, { createdBy: ['x'], _revision: 99 }),
    ).rejects.toThrow(FieldNotWritableError);
    const next = await products.update(bike['id'] as string, {
      createdBy: [null, 'u1'],
      _revision: 3,
    });
    expect(next['createdBy']).toEqual([null, 'u1']);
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
      createdAt: country['createdAt'],
      createdBy: [null, 'u1'],
      updatedAt: country['updatedAt'],
      updatedBy: [null, 'u1'],
    });
    expect(countries.pair(country)).toEqual({ id: 'TR', name: 'Türkiye' });
    expect(await countries.pairs(['TR', 'XX'])).toEqual([{ id: 'TR', name: 'Türkiye' }]);
    expect(brands.portion(acme)).toEqual({ id: acme['id'], country: { id: 'TR' } });
    const view = products.view(bike);
    expect(Object.keys(view).some((k) => k.startsWith('_'))).toBe(false);
    // The URN is a derived key for events and logs; a record is named by its ref.
    expect(view['urn']).toBeUndefined();
    expect(products.urn(bike)).toBe(`product:t1:${String(bike['id'])}`);
    expect(products.ref(bike)).toEqual({
      entity: 'test.repo.Product',
      id: bike['id'],
      isolation: { tenant: 't1' },
    });
    expect(countries.ref(country)).toEqual({ entity: 'test.repo.Country', id: 'TR' });
  });
});

describe('[2.9] schema versions and failures', () => {
  it('[2.9.1] upgrades an old document when it is read', async () => {
    await entityStores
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
    const reads = vi.spyOn(
      Repo.prototype as unknown as { _getMany(ids: readonly unknown[]): Promise<unknown[]> },
      '_getMany',
    );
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

describe('[2.12] fields a write may not change', () => {
  let permissions: string[] = [];
  let accounts: AccountRepo;

  beforeAll(() => {
    // What a security package would answer, from the permissions of the call.
    permissionCheck.use(
      (action, resource) =>
        permissions.includes(`glo:${action}`) ||
        permissions.includes(`${resource ?? ''}:${action}`),
    );
    accounts = new AccountRepo();
  });

  afterAll(() => {
    permissionCheck.$testReset();
  });

  it('[2.12.1] update refuses another value of a system or immutable field, and takes the same', async () => {
    const a = await accounts.insert({ id: 'A1', number: 'N-1', holder: 'Ada' });
    expect(a['number']).toBe('N-1');
    await expect(accounts.update('A1', { number: 'N-2' })).rejects.toThrow(FieldNotWritableError);
    await expect(accounts.update('A1', { createdAt: '2000-01-01T00:00:00.000Z' })).rejects.toThrow(
      FieldNotWritableError,
    );
    await expect(accounts.update('A1', {}, { unset: ['number'] })).rejects.toThrow(
      FieldNotWritableError,
    );
    const same = await accounts.update('A1', { ...a, holder: 'Ada L.' });
    expect(same).toMatchObject({ number: 'N-1', holder: 'Ada L.' });
    const error = await testTool.rejectionOf(accounts.update('A1', { number: 'N-3', id: 'A9' }));
    expect([...((error as FieldNotWritableError).params['fields'] as string[])].sort()).toEqual([
      'id',
      'number',
    ]);
  });

  it('[2.12.2] replace keeps an immutable field left out, and the permission set-immutable opens it', async () => {
    await accounts.insert({ id: 'A2', number: 'N-1', holder: 'Bob' });
    expect(await accounts.replace('A2', { holder: 'Bob B.' })).toMatchObject({ number: 'N-1' });
    permissions = ['test.repo.Account:set-immutable'];
    expect((await accounts.update('A2', { number: 'N-7' }))['number']).toBe('N-7');
    permissions = ['glo:set-immutable'];
    expect((await accounts.update('A2', { number: 'N-8' }))['number']).toBe('N-8');
    await expect(accounts.update('A2', { createdAt: '2000-01-01T00:00:00.000Z' })).rejects.toThrow(
      FieldNotWritableError,
    );
    permissions = [];
  });

  it('[2.12.3] upsert inserts a missing record with its immutable fields and updates an existing one without them', async () => {
    expect(await accounts.upsert('A3', { number: 'N-1', holder: 'Cem' })).toMatchObject({
      id: 'A3',
      number: 'N-1',
    });
    expect((await accounts.upsert('A3', { holder: 'Cem C.' }))['holder']).toBe('Cem C.');
    await expect(accounts.upsert('A3', { number: 'N-2' })).rejects.toThrow(FieldNotWritableError);
    await expect(products.upsert('x', { name: 'X' })).rejects.toThrow(DeveloperError);
  });

  it('[2.12.4] an immutable value a pipe changes is refused, also when it was sent as stored', async () => {
    const ledgers = new LedgerRepo();
    await ledgers.insert({ id: 'L1', number: 'N-1' });
    // Stored before the trimming pipe existed.
    const col = entityStores.get().collection('ledgers');
    const [stored] = await col.find({
      where: [{ path: 'id', op: 'eq', values: ['L1'] }],
      isConsistent: true,
    });
    await col.patch(stored?.key ?? '', { set: { number: ' N-1 ' } });
    // The client sends the record back as it read it: the pipe would trim the stored value.
    await expect(ledgers.update('L1', { number: ' N-1 ' })).rejects.toThrow(FieldNotWritableError);
    expect((await ledgers.get('L1'))['number']).toBe(' N-1 ');
    // A value the pipe makes equal to the stored one is no change.
    await col.patch(stored?.key ?? '', { set: { number: 'N-1' } });
    await ledgers.clearCache({ ids: ['L1'] });
    expect((await ledgers.update('L1', { number: ' N-1 ', holder: 'Eda' }))['holder']).toBe('Eda');
  });
});

describe('[2.13] clearing the cache', () => {
  /** How many times a read of the record reaches the store. */
  async function storeReads(work: () => Promise<unknown>): Promise<number> {
    const reads = vi.spyOn(StoreCollection.prototype, 'get');
    reads.mockClear();
    await work();
    const count = reads.mock.calls.length;
    reads.mockRestore();
    return count;
  }
  const id = (): string => bike['id'] as string;

  it('[2.13.1] the ids of an isolation go: the next read takes the record from the store', async () => {
    await products.find(id());
    expect(await storeReads(() => products.find(id()))).toBe(0);
    await products.clearCache({ isolation: { tenant: 't1' }, ids: [id()] });
    expect(await storeReads(() => products.find(id()))).toBe(1);
    expect(await storeReads(() => products.find(id()))).toBe(0);
  });

  it('[2.13.2] without ids every record of the entity goes, of one isolation when given', async () => {
    await products.find(id());
    await products.clearCache({ isolation: { tenant: 't2' } });
    expect(await storeReads(() => products.find(id()))).toBe(0);
    await products.clearCache({ isolation: { tenant: 't1' } });
    expect(await storeReads(() => products.find(id()))).toBe(1);
    await products.clearCache();
    expect(await storeReads(() => products.find(id()))).toBe(1);
  });

  it('[2.13.3] ids need every isolation value, and a given isolation needs all of its values', async () => {
    await expect(products.clearCache({ ids: [id()] })).rejects.toThrow(IsolationMissingError);
    await expect(products.clearCache({ isolation: {} })).rejects.toThrow(IsolationMissingError);
    await expect(products.clearCache({ isolation: {}, ids: [] })).rejects.toThrow(
      IsolationMissingError,
    );
  });

  it('[2.13.4] the hub clears the records of the entity; another service or a wrong shape changes nothing', async () => {
    await products.find(id());
    await entityCacheClearer.$testApply(
      { service: 'another-service', entity: 'test.repo.Product', ids: [id()] },
      true,
    );
    await entityCacheClearer.$testApply(
      { entity: 'test.repo.Product', ids: [1] } as unknown as Parameters<
        typeof entityCacheClearer.$testApply
      >[0],
      true,
    );
    expect(await storeReads(() => products.find(id()))).toBe(0);
    await entityCacheClearer.$testApply(
      { entity: 'test.repo.Product', isolation: { tenant: 't1' }, ids: [id()], by: 'ops' },
      true,
    );
    expect(await storeReads(() => products.find(id()))).toBe(1);
    // The local caches of the pod only: the shared cache keeps the record.
    await entityCacheClearer.$testApply({ entity: 'test.repo.Product' }, false);
    expect(await storeReads(() => products.find(id()))).toBe(0);
  });
});

@Entity('test.repo.Memo', { mode: 'current' })
class Memo {
  @Field('text') id!: string;
  @Field('text') text!: string;
}

class MemoRepo extends Repo {
  constructor() {
    super(Memo, { collection: 'notes', cache: 'main', ids: 'given' });
  }
}

describe('[2.14] users of the connections', () => {
  it('[2.14.1] a repository is a user of its store and its cache', async () => {
    const unavailable = (): Error => new ServiceUnavailableError();
    const open = (): Promise<void> => Promise.resolve();
    const store = await connections.open({ area: 'entity-store', name: 'main', open, unavailable });
    const shared = await connections.open({ area: 'cache', name: 'main', open, unavailable });
    try {
      expect(await new MemoRepo().find('m1')).toBeUndefined();
      expect(store.users).toEqual(['MemoRepo']);
      expect(shared.users).toEqual(['MemoRepo']);
    } finally {
      connections.$testReset();
    }
  });
});

describe('[2.15] FQNs that give topics', () => {
  const errorOf = (call: () => unknown): DeveloperError | undefined => {
    try {
      call();
    } catch (e) {
      return e instanceof DeveloperError ? e : undefined;
    }
    return undefined;
  };
  const remote = {
    pairsOf: () => Promise.resolve({ items: [] }),
    portionsOf: () => Promise.resolve({ items: [] }),
  };

  it('[2.15.1] an FQN with signs a topic does not take is refused when its repository is made', () => {
    @Entity('test.repo.order_line')
    class OddLine {
      @Field('text') id!: string;
    }
    class OddLineRepo extends Repo {
      constructor() {
        super(OddLine, { collection: 'odd_lines' });
      }
    }
    const error = errorOf(() => new OddLineRepo());
    expect(error?.code).toBe('leyyo.entity.invalid-topic-fqn');
    expect(error?.params['topic']).toBe('test.repo.order_line.pair-changed');
    expect(repositories.list().some((r) => r.definition.fqn === 'test.repo.order_line')).toBe(
      false,
    );
  });

  it('[2.15.2] an FQN starting with leyyo. is refused, for a repository and a remote', () => {
    @Entity('leyyo.repo.Own')
    class Own {
      @Field('text') id!: string;
    }
    class OwnRepo extends Repo {
      constructor() {
        super(Own, { collection: 'owns' });
      }
    }
    expect(errorOf(() => new OwnRepo())?.code).toBe('leyyo.entity.invalid-topic-fqn');
    expect(
      errorOf(() => {
        pairSources.remote('leyyo.repo.Remote', remote);
      })?.code,
    ).toBe('leyyo.entity.invalid-topic-fqn');
    expect(
      errorOf(() => {
        pairSources.remote('test.repo.$Remote', remote);
      })?.code,
    ).toBe('leyyo.entity.invalid-topic-fqn');
    expect(pairSources.entities()).not.toContain('leyyo.repo.Remote');
  });
});

describe('[2.16] values checked by their @Field', () => {
  it('[2.16.1] insert and update refuse a value of the wrong type, as the HTTP layer does', async () => {
    const memos = repositories.find(Memo) ?? new MemoRepo();
    await expect(memos.insert({ id: 'v1', text: { a: 1 } })).rejects.toThrow(ValidationError);
    expect(await memos.find('v1')).toBeUndefined();
    await memos.insert({ id: 'v1', text: 'fine' });
    await expect(memos.update('v1', { text: { a: 1 } })).rejects.toThrow(ValidationError);
    expect((await memos.get('v1'))['text']).toBe('fine');
  });

  it('[2.16.2] the error names the field; values are cast as in HTTP; null still clears', async () => {
    const memos = repositories.find(Memo) ?? new MemoRepo();
    await memos.insert({ id: 'v2', text: 42 });
    expect((await memos.get('v2'))['text']).toBe('42');
    const error = await testTool.rejectionOf(memos.update('v2', { text: { a: 1 } }));
    expect(error).toBeInstanceOf(ValidationError);
    expect(JSON.stringify(error)).toContain('$.text');
    const cleared = await memos.update('v2', { text: null });
    expect(cleared['text']).toBeNull();
  });
});

@Entity('test.repo.Order', { mode: 'current' })
class Order {
  @Field('text') id!: string;
  @Field('object[] | undefined') @Filterable() lines?: { sku: string; qty: number }[];
  @Field('object[] | undefined') notes?: { text: string }[];
}

class OrderRepo extends Repo {
  constructor() {
    super(Order, { collection: 'orders', ids: 'given' });
  }
}

describe('[2.17] filters on the elements of lists', () => {
  it('[2.17.1] lines[].sku matches a record with one such element', async () => {
    const orders = repositories.find(Order) ?? new OrderRepo();
    await orders.insert({
      id: 'o1',
      lines: [
        { sku: 'a', qty: 2 },
        { sku: 'b', qty: 1 },
      ],
    });
    await orders.insert({ id: 'o2', lines: [{ sku: 'c', qty: 5 }] });
    await orders.insert({ id: 'o3' });
    const ids = async (
      where: { name: string; op: 'eq' | 'in' | 'gt'; values: (string | number)[] }[],
    ) => (await orders.list({ where }, { isConsistent: true })).items.map((d) => d['id']).sort();
    expect(await ids([{ name: 'lines[].sku', op: 'eq', values: ['a'] }])).toEqual(['o1']);
    expect(await ids([{ name: 'lines[].sku', op: 'in', values: ['b', 'c'] }])).toEqual([
      'o1',
      'o2',
    ]);
    expect(await ids([{ name: 'lines[].qty', op: 'gt', values: [3] }])).toEqual(['o2']);
  });

  it('[2.17.2] only filters go through lists, by a filterable field, never ending in []', async () => {
    const orders = repositories.find(Order) ?? new OrderRepo();
    await expect(
      orders.list({ orderBy: [{ name: 'lines[].sku', direction: 'asc' }] }),
    ).rejects.toThrow(FilterFieldError);
    await expect(
      orders.list({ where: [{ name: 'lines[]', op: 'eq', values: ['a'] }] }),
    ).rejects.toThrow(FilterFieldError);
    await expect(
      orders.list({ where: [{ name: 'notes[].text', op: 'eq', values: ['x'] }] }),
    ).rejects.toThrow(FilterFieldError);
    await expect(
      orders.list({ where: [{ name: 'lines[]x.sku', op: 'eq', values: ['a'] }] }),
    ).rejects.toThrow(FilterFieldError);
  });
});

describe('[2.18] projected reads', () => {
  it('[2.18.1] select reads only the paths asked for, with the id', async () => {
    const page = await products.list(
      { where: [{ name: 'name', op: 'eq', values: ['Lamp'] }] },
      { isConsistent: true, select: ['name', 'brand.id', 'code'] },
    );
    expect(page.items).toEqual([{ id: page.items[0]?.['id'], name: 'Lamp', code: 'L1' }]);
    expect(page.pagination.total).toBe(1);
  });

  it('[2.18.2] a record of an older schema is read whole, upgraded, then cut', async () => {
    await entityStores
      .get()
      .collection('products')
      .insert('t1::old2', {
        id: 'old2',
        tenant: { id: 't1' },
        name: 'Older',
        title: 'From v1 too',
        _revision: 1,
      });
    const page = await products.list(
      { where: [{ name: 'name', op: 'eq', values: ['Older'] }] },
      { isConsistent: true, select: ['label'] },
    );
    expect(page.items).toEqual([{ id: 'old2', label: 'From v1 too' }]);
  });

  it('[2.18.3] pairSelect names the fields of a pair; a computed pair key reads all', () => {
    expect(brands.pairSelect()).toEqual(['id', 'name']);
    @Entity('test.repo.Person', {
      pair: { name: (d) => `${String(d['first'])} ${String(d['last'])}` },
    })
    class Person {
      @Field('text') id!: string;
      @Field('text') first!: string;
      @Field('text') last!: string;
    }
    class PersonRepo extends Repo {
      constructor() {
        super(Person, { collection: 'notes' });
      }
    }
    expect((repositories.find(Person) ?? new PersonRepo()).pairSelect()).toBeUndefined();
  });
});

describe('[2.19] internal fields', () => {
  it('[2.19.1] setInternal writes a field callers never set; updates keep it, views hide it', async () => {
    const lamp = await products.insert({
      name: 'Desk Lamp',
      code: 'DL1',
      brand: { id: acme['id'] },
      status: { id: 'active' },
    });
    const id = String(lamp['id']);
    const acl = { owner: 'us.ada', allowTokens: ['ro.editor~gr.billing'] };
    const written = await products.setInternal(id, '_auth', acl);
    expect(written['_auth']).toEqual(acl);
    expect(written['_revision']).toBe(Number(lamp['_revision']) + 1);
    expect(written['updatedAt']).toBe(lamp['updatedAt']);
    expect((await products.get(id))['_auth']).toEqual(acl);
    // Callers cannot set it; updates and replaces keep it.
    await expect(products.update(id, { _auth: { owner: 'us.eve' } })).rejects.toMatchObject({
      params: expect.objectContaining({ fields: ['_auth'] }) as Record<string, unknown>,
    });
    await products.update(id, { name: 'Desk Lamp 2' });
    await products.replace(id, {
      name: 'Desk Lamp 3',
      code: 'DL1',
      brand: { id: acme['id'] },
      status: { id: 'active' },
    });
    const read = await products.get(id);
    expect(read['_auth']).toEqual(acl);
    expect(products.view(read)['_auth']).toBeUndefined();
    await products.setInternal(id, '_auth', undefined);
    expect((await products.get(id))['_auth']).toBeUndefined();
  });

  it('[2.19.2] only internal fields of other packages, on live records', async () => {
    for (const name of ['_revision', '_trashId', 'name', '_Auth']) {
      await expect(products.setInternal(String(bike['id']), name, 1)).rejects.toMatchObject({
        code: 'leyyo.entity.invalid-internal-field',
      });
    }
    await expect(products.setInternal('missing', '_auth', {})).rejects.toBeInstanceOf(
      RecordNotFoundError,
    );
  });
});

@Entity('test.repo.Snippet', { mode: 'current' })
class Snippet {
  @Field('text') id!: string;
  @Field('text') @Filterable() @Sortable() title!: string;
  @Field('text') @Filterable({ isRegex: true }) body!: string;
}

class SnippetRepo extends Repo {
  constructor() {
    super(Snippet, { collection: 'snippets', ids: 'given' });
  }
}

describe('[2.20] filters from callers', () => {
  const snippets = (): Repo => repositories.find(Snippet) ?? new SnippetRepo();
  const ids = async (where: unknown): Promise<unknown[]> =>
    (await snippets().list({ where } as never, { isConsistent: true })).items
      .map((d) => d['id'])
      .sort();

  beforeAll(async () => {
    await snippets().insert({ id: 's1', title: 'a%b', body: 'alpha' });
    await snippets().insert({ id: 's2', title: 'axxb', body: 'beta' });
    await snippets().insert({ id: 's3', title: 'a_b', body: 'gamma' });
  });

  it('[2.20.1] a filter of the wrong shape, operator, values, name or direction is InvalidFilterError', async () => {
    const refused = async (request: unknown): Promise<void> => {
      await expect(snippets().list(request as never), JSON.stringify(request)).rejects.toThrow(
        InvalidFilterError,
      );
    };
    await refused({ where: 'title' });
    await refused({ where: [null] });
    await refused({ where: [{ name: 'title', op: 'like', values: ['a'] }] });
    await refused({ where: [{ name: 'title', op: 'eq' }] });
    await refused({ where: [{ name: 'title', op: 'eq', values: ['a', 'b'] }] });
    await refused({ where: [{ name: 'title', op: 'in', values: [] }] });
    await refused({ where: [{ name: 'title', op: 'eq', values: [{ a: 1 }] }] });
    await refused({ where: [{ name: 'title', op: 'gt', values: [Number.NaN] }] });
    await refused({ where: [{ name: 'title', op: 'gt', values: [1, 'x'] }] });
    await refused({ where: [{ name: 'title', op: 'starts', values: [1] }] });
    await refused({ where: [{ name: 42, op: 'null' }] });
    await refused({ where: [{ name: 'title.__proto__', op: 'null' }] });
    await refused({ where: [{ name: 'a b', op: 'null' }] });
    await refused({ where: Array.from({ length: 51 }, () => ({ name: 'title', op: 'null' })) });
    await refused({ where: [{ name: 'title', op: 'in', values: Array(1001).fill('x') }] });
    await refused({ orderBy: [{ name: 'title', direction: 'sideways' }] });
    await refused({ orderBy: [{ direction: 'asc' }] });
    await refused({ query: 7 });
    await refused('title');
  });

  it('[2.20.2] matches takes a short * ? pattern; a regular expression only on a field that allows it', async () => {
    // The wildcards of LIKE in a pattern match only themselves.
    expect(await ids([{ name: 'title', op: 'matches', values: ['a%b'] }])).toEqual(['s1']);
    expect(await ids([{ name: 'title', op: 'matches', values: ['a_b'] }])).toEqual(['s3']);
    expect(await ids([{ name: 'title', op: 'matches', values: ['a?b'] }])).toEqual(['s1', 's3']);
    expect(await ids([{ name: 'title', op: 'matches', values: ['a*b'] }])).toEqual([
      's1',
      's2',
      's3',
    ]);
    expect(await ids([{ name: 'body', op: 'matches', values: ['/^(al|ga)/'] }])).toEqual([
      's1',
      's3',
    ]);
    await expect(ids([{ name: 'title', op: 'matches', values: ['/^a/'] }])).rejects.toThrow(
      InvalidFilterError,
    );
    await expect(ids([{ name: 'body', op: 'matches', values: ['/(/'] }])).rejects.toThrow(
      InvalidFilterError,
    );
    await expect(
      ids([{ name: 'title', op: 'matches', values: [`${'*a'.repeat(50)}b`] }]),
    ).rejects.toThrow(InvalidFilterError);
  });

  it('[2.20.3] the window is corrected into range, never refused', async () => {
    const page = async (limit: number, offset: number): Promise<unknown> =>
      (await snippets().list({}, { limit, offset })).pagination;
    expect(await page(0, -5)).toMatchObject({ limit: 1, offset: 0 });
    expect(await page(1000, 1e9)).toMatchObject({ limit: 100, offset: 10_000 });
    expect(await page(Number.NaN, Number.NaN)).toMatchObject({ limit: 20, offset: 0 });
  });

  it('[2.20.4] an id no record can have is a missing record, not a developer error', async () => {
    for (const id of ['a::b', '']) {
      expect(await snippets().find(id)).toBeUndefined();
      await expect(snippets().get(id)).rejects.toThrow(RecordNotFoundError);
      await expect(snippets().update(id, { title: 'x' })).rejects.toThrow(RecordNotFoundError);
      await expect(snippets().remove(id)).rejects.toThrow(RecordNotFoundError);
    }
    expect(await snippets().getMany(['a::b', 's1', ''])).toEqual([
      undefined,
      expect.objectContaining({ id: 's1' }),
      undefined,
    ]);
  });

  it('[2.20.5] a regular expression that repeats a repeated or alternated group is refused', async () => {
    for (const pattern of ['/(a+)+$/', '/(a*)*b/', '/(a|aa)+/', '/((ab)+)*/', '/(?:x+){2,}/']) {
      await expect(
        ids([{ name: 'body', op: 'matches', values: [pattern] }]),
        pattern,
      ).rejects.toThrow(InvalidFilterError);
    }
    // Repeats side by side, in a class or escaped, and a group repeated once at most, pass.
    for (const pattern of ['/^a+b*$/', '/([a+]+)/', '/\\(a+\\)+/', '/(al|ga)?ph/', '/(a+)?/']) {
      await expect(
        ids([{ name: 'body', op: 'matches', values: [pattern] }]),
        pattern,
      ).resolves.toBeDefined();
    }
  });
});

describe('[2.21] reads that race', () => {
  it('[2.21.1] a read that fails while it waits for another read leaves no rejection unhandled', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown): void => {
      unhandled.push(e);
    };
    process.on('unhandledRejection', onUnhandled);
    let failSlow: (e: unknown) => void = () => undefined;
    const gets = vi.spyOn(StoreCollection.prototype, 'get').mockImplementation((key: string) =>
      key.endsWith('race-slow')
        ? new Promise((_resolve, reject) => {
            failSlow = reject;
          })
        : Promise.reject(new ServiceUnavailableError()),
    );
    try {
      // The first call reads race-slow; the second joins that read and reads race-fast itself,
      // which fails first.
      const first = testTool.rejectionOf(products.find('race-slow'));
      await vi.waitFor(() => {
        expect(gets).toHaveBeenCalledTimes(1);
      });
      const second = testTool.rejectionOf(products.getMany(['race-slow', 'race-fast']));
      await vi.waitFor(() => {
        expect(gets).toHaveBeenCalledTimes(2);
      });
      // The own read of race-fast has failed; the joined one fails after it.
      await testTool.settle(10);
      failSlow(new ServiceUnavailableError());
      expect(await second).toBeInstanceOf(ServiceUnavailableError);
      expect(await first).toBeInstanceOf(ServiceUnavailableError);
      await testTool.settle(20);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('[2.21.2] a "not found" read before an insert never hides the inserted record', async () => {
    // The read finds nothing; another pod inserts the record before the read caches that.
    vi.spyOn(StoreCollection.prototype, 'get').mockImplementationOnce(async () => {
      await countries.insert({ id: 'QQ', name: { en: 'Late' } });
      return undefined;
    });
    expect(await countries.find('QQ')).toBeUndefined();
    expect(await countries.find('QQ')).toMatchObject({ id: 'QQ' });
  });

  /** Makes the cache answer `text` for the record keys of `id`, in a single and a batched read. */
  const corruptCache = (id: string, text: string): void => {
    const conn = cache.get('main');
    const mark = `:@:{${encodeURIComponent(id)}}`;
    const get = conn.get.bind(conn);
    const getMany = conn.getMany.bind(conn);
    vi.spyOn(conn, 'get').mockImplementation(async (key: string) =>
      key.endsWith(mark) ? text : get(key),
    );
    vi.spyOn(conn, 'getMany').mockImplementation(async (keys: readonly string[]) => {
      const found = await getMany(keys);
      return keys.map((k, at) => (k.endsWith(mark) ? text : found[at]));
    });
  };

  /** The lines the logger writes while the test runs. */
  const linesOf = (): (() => string) => {
    // Without a writer the logger of leyyo/core writes to the console: a warning to console.warn.
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    return () => warned.mock.calls.map((c) => String(c[0])).join('');
  };

  it('[2.21.3] a cached record or link target that cannot be read is a miss, with a warning', async () => {
    const lines = linesOf();
    const id = bike['id'] as string;
    // Earlier tests change the record; it is taken as it is now.
    const current = await products.get(id);
    corruptCache(id, '{not json');
    const reads = vi.spyOn(StoreCollection.prototype, 'get');
    expect(await products.find(id)).toEqual(current);
    expect(reads).toHaveBeenCalledTimes(1);
    vi.spyOn(cache.get('main'), 'follow').mockResolvedValueOnce('[1, 2]');
    expect((await products.findBy('code', current['code']))?.['id']).toBe(id);
    expect(lines().split('a cached record cannot be read').length).toBe(4);
  });

  it('[2.21.4] a record that cannot be read next to a joined read that fails leaves no rejection unhandled', async () => {
    linesOf();
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown): void => {
      unhandled.push(e);
    };
    process.on('unhandledRejection', onUnhandled);
    corruptCache('race-bad', '{not json');
    let failSlow: (e: unknown) => void = () => undefined;
    // race-slow2 waits until it fails; race-bad is not in the store.
    const gets = vi.spyOn(StoreCollection.prototype, 'get').mockImplementation((key: string) =>
      key.endsWith('race-slow2')
        ? new Promise((_resolve, reject) => {
            failSlow = reject;
          })
        : Promise.resolve(undefined),
    );
    try {
      const first = testTool.rejectionOf(products.find('race-slow2'));
      await vi.waitFor(() => {
        expect(gets).toHaveBeenCalledTimes(1);
      });
      // The second call joins the read of race-slow2; the cached race-bad cannot be read.
      const second = testTool.rejectionOf(products.getMany(['race-slow2', 'race-bad']));
      await testTool.settle(10);
      failSlow(new ServiceUnavailableError());
      expect(await second).toBeInstanceOf(ServiceUnavailableError);
      expect(await first).toBeInstanceOf(ServiceUnavailableError);
      await testTool.settle(20);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('[2.21.5] a read after a write never joins a store read that started before it', async () => {
    const made = await products.insert({
      name: 'Flight',
      code: 'FL1',
      brand: { id: acme['id'] },
      status: { id: 'active' },
    });
    const id = made['id'] as string;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { get } = Object.getOwnPropertyDescriptors(StoreCollection.prototype);
    const read = get.value as (
      this: StoreCollection,
      key: string,
    ) => ReturnType<StoreCollection['get']>;
    const gets = vi.spyOn(StoreCollection.prototype, 'get').mockImplementationOnce(async function (
      this: StoreCollection,
      key: string,
    ) {
      const found = await read.call(this, key);
      await gate;
      return found;
    });
    const before = products.find(id);
    await vi.waitFor(() => {
      expect(gets).toHaveBeenCalledTimes(1);
    });
    await products.update(id, { name: 'Flight 2' });
    const after = products.find(id);
    await testTool.settle(10);
    release();
    expect((await after)?.['name']).toBe('Flight 2');
    expect((await before)?.['name']).toBe('Flight');
    expect((await products.get(id))['name']).toBe('Flight 2');
  });
});

describe('[2.22] field rules of the caller', () => {
  const snippets = (): Repo => repositories.find(Snippet) ?? new SnippetRepo();
  const asked: { previous: unknown; input: unknown }[] = [];

  beforeAll(() => {
    fieldGuard.use({
      viewerOf: () => () => true,
      mayHide: () => false,
      authorize: (_cls, previous, input) => {
        asked.push({ previous, input: { ...input } });
        if (Object.hasOwn(input, 'body') && previous !== undefined) {
          throw new ForbiddenError({ fields: ['body'] });
        }
      },
    });
  });

  afterAll(() => {
    fieldGuard.$testReset();
  });

  it('[2.22.1] a write of a caller asks the rules with the record as it was', async () => {
    await asl.run('http', async () => {
      await snippets().insert({ id: 'rule-1', title: 'one', body: 'first' });
      await snippets().update('rule-1', { title: 'uno' });
      await expect(snippets().update('rule-1', { body: 'second' })).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await expect(snippets().replace('rule-1', { title: 'uno' })).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    });
    expect(asked[0]).toEqual({
      previous: undefined,
      input: { title: 'one', body: 'first' },
    });
    expect(asked[1]?.input).toEqual({ title: 'uno' });
    expect(asked[1]?.previous).toMatchObject({ title: 'one', body: 'first' });
    // A replace that leaves a field out clears it.
    expect(asked[3]?.input).toEqual({ title: 'uno', body: undefined });
    expect((await snippets().get('rule-1'))['body']).toBe('first');
  });

  it('[2.22.2] work of the system writes without the rules', async () => {
    asked.length = 0;
    await snippets().update('rule-1', { body: 'by the system' });
    expect(asked).toEqual([]);
    expect((await snippets().get('rule-1'))['body']).toBe('by the system');
  });
});

describe('[2.23] schema versions in a rolling deploy', () => {
  let olds: ShapeOldRepo;
  let news: ShapeNewRepo;

  beforeAll(() => {
    olds = new ShapeOldRepo();
    news = new ShapeNewRepo();
  });

  it('[2.23.1] a write of a pod on the old schema clears the copy a pod on the new schema reads', async () => {
    await olds.insert({ id: 'S1', title: 'A' });
    expect(await news.get('S1')).toMatchObject({ label: 'A' });
    expect(await olds.get('S1')).toMatchObject({ title: 'A' });
    await olds.update('S1', { title: 'B' });
    expect(await news.get('S1')).toMatchObject({ label: 'B' });
  });

  it('[2.23.2] an older cached shape is upgraded; a newer one is a miss, read from the store', async () => {
    await olds.insert({ id: 'S2', title: 'C' });
    expect(await olds.get('S2')).toMatchObject({ title: 'C' });
    const reads = vi.spyOn(StoreCollection.prototype, 'get');
    expect(await news.get('S2')).toMatchObject({ label: 'C', _schema: 2 });
    expect(reads).not.toHaveBeenCalled();
    await news.clearCache({ ids: ['S2'] });
    expect(await news.get('S2')).toMatchObject({ label: 'C' });
    reads.mockClear();
    const old = await olds.get('S2');
    expect(old).toMatchObject({ title: 'C' });
    expect(old['label']).toBeUndefined();
    expect(reads).toHaveBeenCalledTimes(1);
  });
});

describe('[2.24] invalidations lost while the cache is down', () => {
  afterAll(() => {
    settings.$testReset();
  });

  /** A product read once, so the cache holds it. */
  const cached = async (code: string): Promise<string> => {
    const made = await products.insert({
      name: code,
      code,
      brand: { id: acme['id'] },
      status: { id: 'active' },
    });
    const id = made['id'] as string;
    await products.get(id);
    return id;
  };

  it('[2.24.1] a write whose retire failed is retired again once the cache answers', async () => {
    settings.$testSet(EntityCacheSettings, { replayIntervalMs: 0 });
    const id = await cached('LI1');
    vi.spyOn(cache.get('main'), 'retire').mockRejectedValueOnce(new CacheUnavailableError());
    await products.update(id, { name: 'LI1 changed' });
    await vi.waitFor(async () => {
      expect((await products.get(id))['name']).toBe('LI1 changed');
    });
  });

  it('[2.24.2] at most lostMax keys wait; the oldest are dropped and counted', async () => {
    settings.$testSet(EntityCacheSettings, { replayIntervalMs: 0, lostMax: 1 });
    const first = await cached('LI2');
    const second = await cached('LI3');
    const conn = cache.get('main');
    const retire = vi.spyOn(conn, 'retire').mockRejectedValue(new CacheUnavailableError());
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await products.update(first, { name: 'LI2 changed' });
    await products.update(second, { name: 'LI3 changed' });
    retire.mockRestore();
    await vi.waitFor(async () => {
      expect((await products.get(second))['name']).toBe('LI3 changed');
    });
    // The first one was dropped: its old copy stays until its TTL.
    expect((await products.get(first))['name']).toBe('LI2');
    await vi.waitFor(() => {
      expect(warned.mock.calls.map((c) => String(c[0])).join('')).toContain('dropped');
    });
  });

  it('[2.24.3] a cache that times out (504) is skipped like one that is down; the write goes on', async () => {
    settings.$testSet(EntityCacheSettings, { replayIntervalMs: 0 });
    const id = await cached('LI4');
    // A timeout of a command (CacheTimeoutError of newer @leyyo/cache) is a GatewayTimeoutError.
    class TimedOut extends GatewayTimeoutError {}
    const conn = cache.get('main');
    vi.spyOn(conn, 'retire').mockRejectedValueOnce(new TimedOut());
    await products.update(id, { name: 'LI4 changed' });
    vi.spyOn(conn, 'get').mockRejectedValueOnce(new TimedOut());
    await vi.waitFor(async () => {
      expect((await products.get(id))['name']).toBe('LI4 changed');
    });
  });
});
