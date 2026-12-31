import { afterAll, beforeAll, describe, test, vi, type MockInstance } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  asl,
  ConflictError,
  connections,
  defineLiteral,
  definePipe,
  DeveloperError,
  Dto,
  config,
  Field,
  fieldGuard,
  ForbiddenError,
  Fqn,
  GatewayTimeoutError,
  Injectable,
  InternalServerError,
  permissionCheck,
  ServiceUnavailableError,
  settings,
  TooManyRequestsError,
  ValidationError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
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
  InvalidRefError,
  IsolationMissingError,
  RecordNotFoundError,
  Relation,
  RelationNotFoundError,
  Repo,
  repositories,
  RevisionConflictError,
  RevisionSettings,
  Sortable,
  Unique,
  UniqueConflictError,
  UnknownFieldError,
  type EntityDocument,
  entityCacheClearer,
  EntityCacheSettings,
  lookupSources,
} from '@leyyo/entity';
import { RecordCollection, recordStores, StoreChangedError, StoreCollection } from '@leyyo/record';
import type { Stored } from '@leyyo/entity-types';
import { applySchema, openStores, useStoreRun, SETUP_TIMEOUT_MS } from './stores.ts';

@Entity('test.repo.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('unknown')
  @I18n()
  name!: unknown;
}

@Entity('test.repo.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Relation(() => Country, { inRef: true })
  country!: unknown;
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
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  @Sortable()
  name!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  code!: string;
  @Field('leyyo.core.PlainText')
  @Derived((d) => String(d['name']).toLowerCase().replaceAll(' ', '-'), {
    from: ['name'],
    when: 'insert',
  })
  slug!: string;
  @Relation(() => Brand, { mode: 'current' })
  brand!: unknown;
  @Enum(['active', 'passive'], { inRef: true })
  @Filterable()
  status!: unknown;
  @Field('leyyo.core.PlainText | undefined')
  label?: string;
}

@Entity('test.repo.Account', { mode: 'current' })
class Account {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Immutable()
  number!: string;
  @Field('leyyo.core.PlainText')
  holder!: string;
}

const Trim = definePipe({
  fqn: 'test.repo.Trim',
  mode: 'beforeValidate',
  transform: (value) => (typeof value === 'string' ? value.trim() : value),
});

@Entity('test.repo.Ledger', { mode: 'current' })
class Ledger {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Trim()
  @Immutable()
  number!: string;
  @Field('leyyo.core.PlainText | undefined')
  holder?: string;
}

class LedgerRepo extends Repo {
  constructor() {
    super(Ledger, { collection: 'ledgers', cache: 'main', ids: 'given' });
  }
}

// Two deploys of one entity during a rolling deploy: the same name, store and cache.
@Entity('test.repo.ShapeOld', { mode: 'current', schema: 1 })
class ShapeOld {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  title?: string;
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
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  label?: string;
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

useStoreRun();

beforeAll(async () => {
  closeStores = await openStores(
    [
      'countries',
      'brands',
      'products',
      'notes',
      'leyyo_broker_outbox',
      'accounts',
      'orders',
      'snippets',
      'ledgers',
      'shapes',
      'bike_models',
      'saddles',
      'gauges',
      'cycles',
      'flashes',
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
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  await closeStores();
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('insert and read', () => {
  test('[entity-t290] fills the id, isolation, derived fields, refs and system fields', () => {
    assert.equal(typeof bike['id'], 'string');
    testMatch.like(bike, {
      tenant: { id: 't1' },
      slug: 'red-bike',
      brand: { id: acme['id'], country: { id: 'TR' } },
      status: { id: 'active' },
      createdBy: { user: 'u1' },
      updatedBy: { user: 'u1' },
      _revision: 1,
      _schema: 2,
    });
    assert.match(String(bike['createdAt']), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  test('[entity-t291] reads through the cache: the store once, then the cache', async () => {
    const reads = vi.spyOn(StoreCollection.prototype, 'get');
    testMatch.same(await products.find(bike['id'] as string), bike);
    testMatch.same(await products.find(bike['id'] as string), bike);
    assert.equal(reads.mock.calls.length, 1);
  });

  test('[entity-t292] remembers a missing record and get throws for it', async () => {
    const reads = vi.spyOn(StoreCollection.prototype, 'get');
    assert.equal(await products.find('nope'), undefined);
    assert.equal(await products.exists('nope'), false);
    assert.equal(reads.mock.calls.length, 1);
    await assert.rejects(products.get('nope'), RecordNotFoundError);
  });

  test('[entity-t293] reads many records in their order', async () => {
    const found = await products.getMany(['nope', bike['id'] as string]);
    testMatch.same(
      found.map((d) => d?.['code']),
      [undefined, 'RB1'],
    );
  });

  test('[entity-t294] a repository with a cache reads and clears it inside find and update (site card cache-aside)', async () => {
    @Entity('velo.catalog.BikeModel', { mode: 'current' })
    class BikeModel {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      name!: string;
    }
    // leyyo-sample-start: entity#7
    @Injectable()
    class BikeModelRepo extends Repo {
      constructor() {
        super(BikeModel, { collection: 'bike_models', cache: 'main' });
      }
    }
    // models.find(id), models.update(id, changes): the cache is read and cleared inside
    // leyyo-sample-end
    const models = new BikeModelRepo();
    const id = String((await models.insert({ name: 'Rondine' }))['id']);
    const reads = vi.spyOn(StoreCollection.prototype, 'get');
    // Concurrent reads of a key go to the store once, then the cache answers.
    await Promise.all([models.find(id), models.find(id), models.find(id)]);
    assert.equal((await models.find(id))?.['name'], 'Rondine');
    assert.equal(reads.mock.calls.length, 1);
    // A miss is cached too.
    assert.equal(await models.find('corvelli-gheppio'), undefined);
    assert.equal(await models.find('corvelli-gheppio'), undefined);
    assert.equal(reads.mock.calls.length, 2);
    // A write clears its key; the next read takes the new record from the store, once.
    const updated = await models.update(id, { name: 'Rondine Pro' });
    reads.mockClear();
    assert.equal((await models.find(id))?.['name'], 'Rondine Pro');
    assert.equal((await models.find(id))?.['name'], 'Rondine Pro');
    assert.equal(reads.mock.calls.length, 1);
    // A write is guarded by the revision.
    await assert.rejects(
      models.update(id, { name: 'Stale' }, { revision: Number(updated._revision) - 1 }),
      RevisionConflictError,
    );
    reads.mockRestore();
  });
});

describe('stored records', () => {
  test('[entity-t606] reads and writes give the record as stored, its system fields typed (Stored)', async () => {
    @Entity('velo.catalog.Saddle', { mode: 'current' })
    class Saddle {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      name!: string;
    }
    @Injectable()
    class SaddleRepo extends Repo<Saddle> {
      constructor() {
        super(Saddle, { collection: 'saddles' });
      }
    }
    const saddles = new SaddleRepo();
    // No `declare readonly _revision: number` on the class: the repository types it.
    const inserted: Stored<Saddle> = await saddles.insert({ name: 'Brooks' });
    const revision: number = inserted._revision;
    assert.equal(revision, 1);
    assert.equal(typeof inserted.createdAt, 'string');
    const updated = await saddles.update(inserted.id, { name: 'Brooks B17' }, { revision });
    assert.equal(updated._revision, 2);
    const read = await saddles.get(inserted.id);
    assert.equal(read.updatedAt >= read.createdAt, true);
    // A stored record is still a record of its class: it goes wherever a `Saddle` goes.
    const plain: Saddle = read;
    assert.equal(plain.name, 'Brooks B17');
  });
});

describe('isolation', () => {
  test('[entity-t295] another tenant does not see the record', async () => {
    assert.equal(await inTenant('t2', () => products.find(bike['id'] as string)), undefined);
  });

  test('[entity-t296] a call without a tenant fails closed', async () => {
    await assert.rejects(
      inTenant(undefined, () => products.find(bike['id'] as string)),
      IsolationMissingError,
    );
  });
});

describe('unique fields', () => {
  test('[entity-t297] refuses a taken value and finds by it', async () => {
    await assert.rejects(products.insert({ name: 'Other', code: 'RB1' }), UniqueConflictError);
    assert.equal((await products.findBy('code', 'RB1'))?.['id'], bike['id']);
    assert.equal((await products.getBy('code', 'RB1'))['id'], bike['id']);
    assert.equal(await products.findBy('code', 'none'), undefined);
    await assert.rejects(products.findBy('name', 'Red Bike'), DeveloperError);
  });

  test('[entity-t298] the same value is free in another tenant', async () => {
    const other = await inTenant('t2', async () => {
      const brand = await brands.insert({ name: 'Acme', country: { id: 'TR' } });
      return products.insert({ name: 'Red Bike', code: 'RB1', brand: { id: brand['id'] } });
    });
    testMatch.same(other['tenant'], { id: 't2' });
  });

  test('[entity-t299] a link holds the full key of the record, has no entry of not found, and is read in one command', async () => {
    await inTenant('t3', async () => {
      assert.equal(await products.findBy('code', 'NEW1'), undefined);
      const added = await products.insert({ name: 'New One', code: 'NEW1' });
      assert.equal((await products.findBy('code', 'NEW1'))?.['id'], added['id']);
      const follow = vi.spyOn(cache.get('main'), 'follow');
      const reads = vi.spyOn(StoreCollection.prototype, 'get');
      assert.equal((await products.findBy('code', 'NEW1'))?.['id'], added['id']);
      assert.equal(follow.mock.calls.length, 1);
      assert.equal(reads.mock.calls.length, 0);
      follow.mockRestore();
      reads.mockRestore();
    });
  });
});

describe('updates', () => {
  test('[entity-t300] keeps insert-only derived fields, raises the revision and refuses a stale one', async () => {
    const next = await products.update(
      bike['id'] as string,
      { name: 'Blue Bike' },
      { revision: 1 },
    );
    testMatch.like(next, {
      name: 'Blue Bike',
      slug: 'red-bike',
      _revision: 2,
      createdBy: { user: 'u1' },
    });
    await assert.rejects(
      products.update(bike['id'] as string, { name: 'X' }, { revision: 1 }),
      RevisionConflictError,
    );
    assert.equal((await products.get(bike['id'] as string))['name'], 'Blue Bike');
  });

  test('[entity-t773] an update that changes no value writes nothing and keeps the revision', async () => {
    const id = bike['id'] as string;
    const before = await products.get(id);
    const next = await products.update(id, { name: before['name'] });
    assert.equal(next._revision, before._revision);
    testMatch.same(next.updatedAt, before.updatedAt);
    assert.equal((await products.get(id))._revision, before._revision);
  });

  test('[entity-t301] moves a unique value to its new key', async () => {
    await products.update(bike['id'] as string, { code: 'RB2' });
    assert.equal(await products.findBy('code', 'RB1'), undefined);
    assert.equal((await products.findBy('code', 'RB2'))?.['id'], bike['id']);
    const reuse = await products.insert({ name: 'Old code', code: 'RB1' });
    await products.remove(reuse['id'] as string);
  });

  test('[entity-t302] refuses another value of repository fields, takes the same, and rejects unknown ones', async () => {
    await assert.rejects(
      products.update(bike['id'] as string, { createdBy: { user: 'x' }, _revision: 99 }),
      FieldNotWritableError,
    );
    const next = await products.update(bike['id'] as string, {
      createdBy: { user: 'u1' },
      _revision: 3,
    });
    testMatch.same(next.createdBy, { user: 'u1' });
    // The same values change nothing, so the revision stays (nvl-t659).
    assert.equal(next._revision, 3);
    await assert.rejects(
      products.update(bike['id'] as string, { color: 'red' }),
      UnknownFieldError,
    );
  });

  test('[entity-t303] replace removes the declared fields it leaves out', async () => {
    const next = await products.replace(bike['id'] as string, {
      name: 'Bike',
      code: 'RB2',
      label: 'x',
    });
    assert.equal(next['status'], undefined);
    assert.equal(next['brand'], undefined);
    assert.equal(next['label'], 'x');
    testMatch.same(next['tenant'], { id: 't1' });
  });

  test('[entity-t304] a missing record cannot be updated', async () => {
    await assert.rejects(products.update('nope', { name: 'x' }), RecordNotFoundError);
  });
});

describe('refs', () => {
  test('[entity-t305] refuses missing relations, unknown enum keys and plain values', async () => {
    await assert.rejects(
      products.insert({ name: 'A', code: 'A1', brand: { id: 'nope' } }),
      RelationNotFoundError,
    );
    await assert.rejects(
      products.insert({ name: 'A', code: 'A1', status: { id: 'gone' } }),
      InvalidRefError,
    );
    await assert.rejects(
      products.insert({ name: 'A', code: 'A1', brand: acme['id'] }),
      InvalidRefError,
    );
  });
});

describe('trash', () => {
  test('[entity-t306] trashes and frees the unique value: no read finds the record, another takes its value', async () => {
    const item = await products.insert({ name: 'Lamp', code: 'L1' });
    const trashId = await products.trash(item['id'] as string);
    assert.equal(typeof trashId, 'string');
    assert.equal(await products.find(item['id'] as string), undefined);
    assert.equal(await products.findBy('code', 'L1'), undefined);
    const taker = await products.insert({ name: 'Other lamp', code: 'L1' });
    assert.equal((await products.findBy('code', 'L1'))?.['id'], taker['id']);
    // A marked record is not trashed twice.
    await assert.rejects(products.trash(item['id'] as string), RecordNotFoundError);
    await products.remove(taker['id'] as string);
    // The lists below read a live lamp.
    await products.insert({ name: 'Lamp', code: 'L1' });
  });
});

describe('lists', () => {
  test('[entity-t307] filters by filterable fields within the tenant, without trashed records', async () => {
    const found = await products.list(
      { where: [{ name: 'name', op: 'eq', values: ['Lamp'] }] },
      { isConsistent: true },
    );
    testMatch.same(
      found.items.map((d) => d['code']),
      ['L1'],
    );
    testMatch.same(found.pagination, { limit: 20, offset: 0, total: 1 });
  });

  test('[entity-t885] a list that is not counted answers more instead of total, with one read', async () => {
    const sorted = { orderBy: [{ name: 'name', direction: 'asc' as const }] };
    const counted = await products.list(sorted, { limit: 1, isConsistent: true });
    const total = counted.pagination.total ?? 0;
    assert.ok(total >= 2);
    const first = await products.list(sorted, { limit: 1, isConsistent: true, shouldCount: false });
    testMatch.like(first.pagination, { limit: 1, offset: 0, more: true });
    assert.equal(first.pagination.total, undefined);
    testMatch.same(
      first.items.map((d) => d['id']),
      counted.items.map((d) => d['id']),
    );
    const last = await products.list(sorted, {
      limit: 1,
      offset: total - 1,
      isConsistent: true,
      shouldCount: false,
    });
    testMatch.same(last.pagination, { limit: 1, offset: total - 1, more: false });
    assert.equal(last.items.length, 1);
  });

  test('[entity-t308] corrects the window and refuses other fields', async () => {
    const page = await products.list(
      { orderBy: [{ name: 'name', direction: 'asc' }] },
      { limit: 1000, offset: -5, isConsistent: true },
    );
    testMatch.like(page.pagination, { limit: 100, offset: 0, total: 2 });
    testMatch.same(
      page.items.map((d) => d['name']),
      ['Bike', 'Lamp'],
    );
    await assert.rejects(
      products.list({ where: [{ name: 'code', op: 'eq', values: ['L1'] }] }),
      FilterFieldError,
    );
    await assert.rejects(products.list({ query: 'lamp' }), FilterFieldError);
  });

  test('[entity-t817] a group of where joins its conditions with OR, beside the others with AND', async () => {
    const lamp = { name: 'name', op: 'eq' as const, values: ['Lamp'] };
    const either = {
      or: [
        { name: 'name', op: 'eq' as const, values: ['Lamp'] },
        { name: 'name', op: 'eq' as const, values: ['Bike'] },
      ],
    };
    const both = await products.list(
      { where: [either], orderBy: [{ name: 'name', direction: 'asc' }] },
      { isConsistent: true },
    );
    testMatch.same(
      both.items.map((d) => d['name']),
      ['Bike', 'Lamp'],
    );
    const one = await products.list(
      { where: [either, { name: 'name', op: 'starts', values: ['L'] }] },
      { isConsistent: true },
    );
    testMatch.same(
      one.items.map((d) => d['name']),
      ['Lamp'],
    );
    await assert.rejects(
      products.list({
        where: [{ or: [lamp, { name: 'code', op: 'eq', values: ['L1'] }] }],
      }),
      FilterFieldError,
    );
  });
});

describe('projections', () => {
  test('[entity-t309] views, lookups and refs', async () => {
    const country = await countries.get('TR');
    testMatch.same(countries.view(country), {
      id: 'TR',
      name: 'Türkiye',
      createdAt: country.createdAt,
      createdBy: { user: 'u1' },
      updatedAt: country.updatedAt,
      updatedBy: { user: 'u1' },
      _revision: country._revision,
    });
    testMatch.same(countries.lookup(country), { id: 'TR', name: 'Türkiye' });
    testMatch.same(await countries.lookups(['TR', 'XX']), [{ id: 'TR', name: 'Türkiye' }]);
    testMatch.same(brands.ref(acme), { id: acme['id'], country: { id: 'TR' } });
    const view = products.view(bike);
    testMatch.same(
      Object.keys(view).filter((k) => k.startsWith('_')),
      ['_revision'],
    );
    // The URN is a derived key for events and logs; a record is named by its identity.
    assert.equal(view['urn'], undefined);
    assert.equal(products.urn(bike), `product:t1:${String(bike['id'])}`);
    testMatch.same(products.identity(bike), {
      entity: 'test.repo.Product',
      id: bike['id'],
      isolation: { tenant: 't1' },
    });
    testMatch.same(countries.identity(country), { entity: 'test.repo.Country', id: 'TR' });
  });
});

describe('schema versions and failures', () => {
  test('[entity-t310] upgrades an old document when it is read', async () => {
    await recordStores
      .get()
      .collection('products')
      .insert('t1::old', {
        id: 'old',
        tenant: { id: 't1' },
        name: 'Old',
        title: 'From v1',
        _revision: 1,
      });
    testMatch.like(await products.get('old'), { label: 'From v1', _schema: 2 });
  });

  test('[entity-t311] reads the store when the cache is down', async () => {
    const conn = cache.get('main');
    await conn.close();
    assert.equal((await products.get(bike['id'] as string))['code'], 'RB2');
    await conn.connect();
  });
});

describe('hooks', () => {
  test('[entity-t312] before hooks change the record, after hooks see the stored one', async () => {
    @Entity('test.repo.Note')
    class Note {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      text!: string;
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
    assert.equal(note['text'], 'hello');
    await notes.update(note['id'] as string, { text: 'bye' });
    testMatch.same(seen, [2]);
  });
});

describe('filled views', () => {
  test("[entity-t313] fills nested refs with their sources' lookups, one read per target", async () => {
    const brand = await brands.insert({ name: 'Globex', country: { id: 'TR' } });
    const a = await products.insert({ name: 'Kettle', code: 'K1', brand: { id: brand['id'] } });
    const b = await products.insert({ name: 'Toaster', code: 'T1', brand: { id: brand['id'] } });
    const reads = vi.spyOn(Repo.prototype, 'lookups');
    const [first, second] = await products.views([a, b]);
    testMatch.same(first?.['brand'], {
      id: brand['id'],
      name: 'Globex',
      country: { id: 'TR', name: 'Türkiye' },
    });
    testMatch.same(second?.['brand'], first?.['brand']);
    testMatch.same(
      reads.mock.calls.map((c) => (c[0] as unknown[]).length),
      [1, 1],
    );
    // Of the repository's own fields only the revision is sent.
    testMatch.same(
      Object.keys(first ?? {}).filter((k) => k.startsWith('_')),
      ['_revision'],
    );
  });

  test('[entity-t314] a deleted source is named by its id, never marked, and the record keeps its ref', async () => {
    const brand = await brands.insert({ name: 'Initech', country: { id: 'TR' } });
    const item = await products.insert({ name: 'Stapler', code: 'S1', brand: { id: brand['id'] } });
    await brands.trash(brand['id'] as string);
    const view = await products.viewOf(item);
    testMatch.same(view['brand'], {
      id: brand['id'],
      name: `?${String(brand['id'])}`,
      country: { id: 'TR', name: 'Türkiye' },
    });
    testMatch.same((await products.get(item['id'] as string))['brand'], {
      id: brand['id'],
      country: { id: 'TR' },
    });
  });
});

describe('fields a write may not change', () => {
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

  test('[entity-t315] update refuses another value of a system or immutable field, and takes the same', async () => {
    const a = await accounts.insert({ id: 'A1', number: 'N-1', holder: 'Ada' });
    assert.equal(a['number'], 'N-1');
    await assert.rejects(accounts.update('A1', { number: 'N-2' }), FieldNotWritableError);
    await assert.rejects(
      accounts.update('A1', { createdAt: '2000-01-01T00:00:00.000Z' }),
      FieldNotWritableError,
    );
    await assert.rejects(accounts.update('A1', {}, { unset: ['number'] }), FieldNotWritableError);
    const same = await accounts.update('A1', { ...a, holder: 'Ada L.' });
    testMatch.like(same, { number: 'N-1', holder: 'Ada L.' });
    const error = await testTool.rejectionOf(accounts.update('A1', { number: 'N-3', id: 'A9' }));
    testMatch.same([...((error as FieldNotWritableError).params['fields'] as string[])].sort(), [
      'id',
      'number',
    ]);
  });

  test('[entity-t316] replace keeps an immutable field left out, and the permission set-immutable opens it', async () => {
    await accounts.insert({ id: 'A2', number: 'N-1', holder: 'Bob' });
    testMatch.like(await accounts.replace('A2', { holder: 'Bob B.' }), { number: 'N-1' });
    permissions = ['test.repo.Account:set-immutable'];
    assert.equal((await accounts.update('A2', { number: 'N-7' }))['number'], 'N-7');
    permissions = ['glo:set-immutable'];
    assert.equal((await accounts.update('A2', { number: 'N-8' }))['number'], 'N-8');
    await assert.rejects(
      accounts.update('A2', { createdAt: '2000-01-01T00:00:00.000Z' }),
      FieldNotWritableError,
    );
    permissions = [];
  });

  test('[entity-t317] upsert inserts a missing record with its immutable fields and updates an existing one without them', async () => {
    testMatch.like(await accounts.upsert('A3', { number: 'N-1', holder: 'Cem' }), {
      id: 'A3',
      number: 'N-1',
    });
    assert.equal((await accounts.upsert('A3', { holder: 'Cem C.' }))['holder'], 'Cem C.');
    await assert.rejects(accounts.upsert('A3', { number: 'N-2' }), FieldNotWritableError);
    await assert.rejects(products.upsert('x', { name: 'X' }), DeveloperError);
  });

  test('[entity-t318] an immutable value a pipe changes is refused, also when it was sent as stored', async () => {
    const ledgers = new LedgerRepo();
    await ledgers.insert({ id: 'L1', number: 'N-1' });
    // Stored before the trimming pipe existed.
    const col = recordStores.get().collection('ledgers');
    const [stored] = await col.find({
      where: [{ path: 'id', op: 'eq', values: ['L1'] }],
      isConsistent: true,
    });
    await col.patch(stored?.key ?? '', { set: { number: ' N-1 ' } });
    // The client sends the record back as it read it: the pipe would trim the stored value.
    await assert.rejects(ledgers.update('L1', { number: ' N-1 ' }), FieldNotWritableError);
    assert.equal((await ledgers.get('L1'))['number'], ' N-1 ');
    // A value the pipe makes equal to the stored one is no change.
    await col.patch(stored?.key ?? '', { set: { number: 'N-1' } });
    await ledgers.clearCache({ ids: ['L1'] });
    assert.equal((await ledgers.update('L1', { number: ' N-1 ', holder: 'Eda' }))['holder'], 'Eda');
  });
});

describe('clearing the cache', () => {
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

  test('[entity-t319] the ids of an isolation go: the next read takes the record from the store', async () => {
    await products.find(id());
    assert.equal(await storeReads(() => products.find(id())), 0);
    await products.clearCache({ isolation: { tenant: 't1' }, ids: [id()] });
    assert.equal(await storeReads(() => products.find(id())), 1);
    assert.equal(await storeReads(() => products.find(id())), 0);
  });

  test('[entity-t320] without ids every record of the entity goes, of one isolation when given', async () => {
    await products.find(id());
    await products.clearCache({ isolation: { tenant: 't2' } });
    assert.equal(await storeReads(() => products.find(id())), 0);
    await products.clearCache({ isolation: { tenant: 't1' } });
    assert.equal(await storeReads(() => products.find(id())), 1);
    await products.clearCache();
    assert.equal(await storeReads(() => products.find(id())), 1);
  });

  test('[entity-t321] ids need every isolation value, and a given isolation needs all of its values', async () => {
    await assert.rejects(products.clearCache({ ids: [id()] }), IsolationMissingError);
    await assert.rejects(products.clearCache({ isolation: {} }), IsolationMissingError);
    await assert.rejects(products.clearCache({ isolation: {}, ids: [] }), IsolationMissingError);
  });

  test('[entity-t322] the hub clears the records of the entity; another service or a wrong shape changes nothing', async () => {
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
    assert.equal(await storeReads(() => products.find(id())), 0);
    await entityCacheClearer.$testApply(
      { entity: 'test.repo.Product', isolation: { tenant: 't1' }, ids: [id()], by: 'ops' },
      true,
    );
    assert.equal(await storeReads(() => products.find(id())), 1);
    // The local caches of the pod only: the shared cache keeps the record.
    await entityCacheClearer.$testApply({ entity: 'test.repo.Product' }, false);
    assert.equal(await storeReads(() => products.find(id())), 0);
  });
});

@Entity('test.repo.Memo', { mode: 'current' })
class Memo {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  text!: string;
}

class MemoRepo extends Repo {
  constructor() {
    super(Memo, { collection: 'notes', cache: 'main', ids: 'given' });
  }
}

describe('users of the connections', () => {
  test('[entity-t323] a repository is a user of its store and its cache', async () => {
    const unavailable = (): Error => new ServiceUnavailableError();
    const open = (): Promise<void> => Promise.resolve();
    const store = await connections.open({ area: 'record-store', name: 'main', open, unavailable });
    const shared = await connections.open({ area: 'cache', name: 'main', open, unavailable });
    try {
      assert.equal(await new MemoRepo().find('m1'), undefined);
      testMatch.same(store.users, ['MemoRepo']);
      testMatch.same(shared.users, ['MemoRepo']);
    } finally {
      connections.$testReset();
    }
  });
});

describe('FQNs that give topics', () => {
  const errorOf = (call: () => unknown): DeveloperError | undefined => {
    try {
      call();
    } catch (e) {
      return e instanceof DeveloperError ? e : undefined;
    }
    return undefined;
  };
  const remote = {
    lookupsOf: () => Promise.resolve({ items: [] }),
    refsOf: () => Promise.resolve({ items: [] }),
  };

  test('[entity-t324] an FQN with signs a topic does not take is refused when its repository is made', () => {
    @Entity('test.repo.order_line')
    class OddLine {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    class OddLineRepo extends Repo {
      constructor() {
        super(OddLine, { collection: 'odd_lines' });
      }
    }
    const error = errorOf(() => new OddLineRepo());
    assert.equal(error?.code, 'leyyo.entity.invalid-topic-fqn');
    assert.equal(error.params['topic'], 'test.repo.order_line.lookup-changed');
    assert.equal(
      repositories.list().some((r) => r.definition.fqn === 'test.repo.order_line'),
      false,
    );
  });

  test('[entity-t325] an FQN starting with leyyo. is refused, for a repository and a remote', () => {
    @Entity('leyyo.repo.Own')
    class Own {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    class OwnRepo extends Repo {
      constructor() {
        super(Own, { collection: 'owns' });
      }
    }
    assert.equal(errorOf(() => new OwnRepo())?.code, 'leyyo.entity.invalid-topic-fqn');
    assert.equal(
      errorOf(() => {
        lookupSources.remote('leyyo.repo.Remote', remote);
      })?.code,
      'leyyo.entity.invalid-topic-fqn',
    );
    assert.equal(
      errorOf(() => {
        lookupSources.remote('test.repo.$Remote', remote);
      })?.code,
      'leyyo.entity.invalid-topic-fqn',
    );
    assert.ok(!lookupSources.entities().includes('leyyo.repo.Remote'));
  });

  test('[entity-t326] an entity a leyyo package ships may start with leyyo. (leyyoOwned)', () => {
    @Entity('leyyo.repo.Shipped', { softDelete: false })
    class Shipped {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    class ShippedRepo extends Repo {
      constructor() {
        super(Shipped, { collection: 'shipped', leyyoOwned: true });
      }
    }
    const repo = new ShippedRepo();
    assert.equal(repositories.findByFqn('leyyo.repo.Shipped'), repo);
  });
});

describe('values checked by their @Field', () => {
  test('[entity-t327] insert and update refuse a value of the wrong type, as the HTTP layer does', async () => {
    const memos = repositories.find(Memo) ?? new MemoRepo();
    await assert.rejects(memos.insert({ id: 'v1', text: { a: 1 } }), ValidationError);
    assert.equal(await memos.find('v1'), undefined);
    await memos.insert({ id: 'v1', text: 'fine' });
    await assert.rejects(memos.update('v1', { text: { a: 1 } }), ValidationError);
    assert.equal((await memos.get('v1'))['text'], 'fine');
  });

  test('[entity-t328] the error names the field; values are cast as in HTTP; null still clears', async () => {
    const memos = repositories.find(Memo) ?? new MemoRepo();
    await memos.insert({ id: 'v2', text: 42 });
    assert.equal((await memos.get('v2'))['text'], '42');
    const error = await testTool.rejectionOf(memos.update('v2', { text: { a: 1 } }));
    assert.ok(error instanceof ValidationError);
    assert.ok(JSON.stringify(error).includes('$.text'));
    const cleared = await memos.update('v2', { text: null });
    assert.equal(cleared['text'], null);
  });
});

@Entity('test.repo.Order', { mode: 'current' })
class Order {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object[] | undefined')
  @Filterable()
  lines?: { sku: string; qty: number }[];
  @Field('object[] | undefined')
  notes?: { text: string }[];
}

class OrderRepo extends Repo {
  constructor() {
    super(Order, { collection: 'orders', ids: 'given' });
  }
}

describe('filters on the elements of lists', () => {
  test('[entity-t329] lines[].sku matches a record with one such element', async () => {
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
    testMatch.same(await ids([{ name: 'lines[].sku', op: 'eq', values: ['a'] }]), ['o1']);
    testMatch.same(await ids([{ name: 'lines[].sku', op: 'in', values: ['b', 'c'] }]), [
      'o1',
      'o2',
    ]);
    testMatch.same(await ids([{ name: 'lines[].qty', op: 'gt', values: [3] }]), ['o2']);
  });

  test('[entity-t330] only filters go through lists, by a filterable field, never ending in []', async () => {
    const orders = repositories.find(Order) ?? new OrderRepo();
    await assert.rejects(
      orders.list({ orderBy: [{ name: 'lines[].sku', direction: 'asc' }] }),
      FilterFieldError,
    );
    await assert.rejects(
      orders.list({ where: [{ name: 'lines[]', op: 'eq', values: ['a'] }] }),
      FilterFieldError,
    );
    await assert.rejects(
      orders.list({ where: [{ name: 'notes[].text', op: 'eq', values: ['x'] }] }),
      FilterFieldError,
    );
    await assert.rejects(
      orders.list({ where: [{ name: 'lines[]x.sku', op: 'eq', values: ['a'] }] }),
      FilterFieldError,
    );
  });
});

describe('projected reads', () => {
  test('[entity-t331] select reads only the paths asked for, with the id', async () => {
    const page = await products.list(
      { where: [{ name: 'name', op: 'eq', values: ['Lamp'] }] },
      { isConsistent: true, select: ['name', 'brand.id', 'code'] },
    );
    testMatch.same(page.items, [{ id: page.items[0]?.['id'], name: 'Lamp', code: 'L1' }]);
    assert.equal(page.pagination.total, 1);
  });

  test('[entity-t332] a record of an older schema is read whole, upgraded, then cut', async () => {
    await recordStores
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
    testMatch.same(page.items, [{ id: 'old2', label: 'From v1 too' }]);
  });

  test('[entity-t1100] a lookup is read by its key, so a store whose queries are behind its writes answers a new record and a new name', async () => {
    // Couchbase and the indexes of DynamoDB: a query a moment after a write does not see it.
    const behind = vi.spyOn(StoreCollection.prototype, 'find').mockResolvedValue([]);
    try {
      const id = String((await brands.insert({ name: 'Kestrel' }))['id']);
      testMatch.same(await brands.lookups([id]), [{ id, name: 'Kestrel' }]);
      await brands.update(id, { name: 'Kestrel Cycles' });
      testMatch.same(await brands.lookups([id]), [{ id, name: 'Kestrel Cycles' }]);
      await brands.remove(id);
      testMatch.same(await brands.lookups([id]), []);
    } finally {
      behind.mockRestore();
    }
  });

  test('[entity-t333] lookupSelect names the fields of a lookup and the from fields of a computed key', () => {
    testMatch.same(brands.lookupSelect(), ['id', 'name']);
    @Entity('test.repo.Person', {
      lookup: {
        name: {
          from: ['first', 'last'],
          compute: (d) => `${String(d['first'])} ${String(d['last'])}`,
        },
      },
    })
    class Person {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      first!: string;
      @Field('leyyo.core.PlainText')
      last!: string;
    }
    class PersonRepo extends Repo {
      constructor() {
        super(Person, { collection: 'notes' });
      }
    }
    testMatch.same((repositories.find(Person) ?? new PersonRepo()).lookupSelect(), [
      'id',
      'first',
      'last',
    ]);
  });
});

describe('internal fields', () => {
  test('[entity-t334] setInternal writes a field callers never set; updates keep it, views hide it', async () => {
    const lamp = await products.insert({
      name: 'Desk Lamp',
      code: 'DL1',
      brand: { id: acme['id'] },
      status: { id: 'active' },
    });
    const id = String(lamp['id']);
    const acl = { owner: 'us.ada', allowTokens: ['ro.editor~gr.billing'] };
    const written = await products.setInternal(id, '_auth', acl);
    testMatch.same(written['_auth'], acl);
    assert.equal(written._revision, Number(lamp._revision) + 1);
    assert.equal(written.updatedAt, lamp.updatedAt);
    testMatch.same((await products.get(id))['_auth'], acl);
    // Callers cannot set it; updates and replaces keep it.
    await assert.rejects(
      products.update(id, { _auth: { owner: 'us.eve' } }),
      testMatch.error({
        params: { fields: ['_auth'] },
      }),
    );
    await products.update(id, { name: 'Desk Lamp 2' });
    await products.replace(id, {
      name: 'Desk Lamp 3',
      code: 'DL1',
      brand: { id: acme['id'] },
      status: { id: 'active' },
    });
    const read = await products.get(id);
    testMatch.same(read['_auth'], acl);
    assert.equal(products.view(read)['_auth'], undefined);
    await products.setInternal(id, '_auth', undefined);
    assert.equal((await products.get(id))['_auth'], undefined);
  });

  test('[entity-t335] only internal fields of other packages, on live records', async () => {
    for (const name of ['_revision', '_trashId', 'name', '_Auth']) {
      await assert.rejects(
        products.setInternal(String(bike['id']), name, 1),
        testMatch.error({
          code: 'leyyo.entity.invalid-internal-field',
        }),
      );
    }
    await assert.rejects(products.setInternal('missing', '_auth', {}), RecordNotFoundError);
  });

  test('[entity-t554] with a revision the internal field is written only on that revision of the record', async () => {
    const id = String(bike['id']);
    const read = await products.get(id);
    const revision = Number(read._revision);
    const written = await products.setInternal(id, '_auth', { owner: 'us.ada' }, { revision });
    assert.equal(written._revision, revision + 1);
    // Another writer moved the record: the read revision is stale.
    await assert.rejects(
      products.setInternal(id, '_auth', { owner: 'us.eve' }, { revision }),
      RevisionConflictError,
    );
    testMatch.same((await products.get(id))['_auth'], { owner: 'us.ada' });
    await products.setInternal(id, '_auth', undefined);
  });

  test('[entity-t552] listInternal filters on the paths of an internal field; list never does', async () => {
    const id = String(bike['id']);
    await products.setInternal(id, '_auth', { lineage: ['p1', 'p2'], allowTokens: ['ro.editor'] });
    try {
      const under = await products.listInternal([
        { path: '_auth.lineage', op: 'includes', values: ['p2'] },
      ]);
      testMatch.same(
        under.items.map((i) => i['id']),
        [bike['id']],
      );
      const none = await products.listInternal([
        { path: '_auth.allowTokens', op: 'intersects', values: ['ro.viewer'] },
      ]);
      assert.equal(none.items.length, 0);
      for (const [path, op] of [
        ['_revision', 'eq'],
        ['name', 'eq'],
        ['_auth.lineage', 'starts'],
      ] as const) {
        await assert.rejects(
          products.listInternal([{ path, op, values: ['x'] }]),
          testMatch.error({ code: 'leyyo.entity.invalid-internal-filter' }),
        );
      }
      // A caller's filter never reaches an internal field.
      await assert.rejects(
        products.list({ where: [{ name: '_auth.lineage', op: 'includes', values: ['p2'] }] }),
        FilterFieldError,
      );
    } finally {
      await products.setInternal(id, '_auth', undefined);
    }
  });
});

@Entity('test.repo.Snippet', { mode: 'current' })
class Snippet {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  @Sortable()
  title!: string;
  @Field('leyyo.core.PlainText')
  @Filterable({ isRegex: true })
  body!: string;
}

class SnippetRepo extends Repo {
  constructor() {
    super(Snippet, { collection: 'snippets', ids: 'given' });
  }
}

describe('filters from callers', () => {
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

  test('[entity-t336] a filter of the wrong shape, operator, values, name or direction is InvalidFilterError', async () => {
    const refused = async (request: unknown): Promise<void> => {
      await assert.rejects(
        snippets().list(request as never),
        InvalidFilterError,
        JSON.stringify(request),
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
  });

  test('[entity-t818] a group of where has two conditions at least, conditions only, within the limit', async () => {
    const refused = async (request: unknown): Promise<void> => {
      await assert.rejects(
        snippets().list(request as never),
        InvalidFilterError,
        JSON.stringify(request),
      );
    };
    const title = { name: 'title', op: 'null' };
    await refused({ where: [{ or: [title] }] });
    await refused({ where: [{ or: 'title' }] });
    await refused({ where: [{ or: [title, title], name: 'title' }] });
    await refused({ where: [{ or: [title, { or: [title, title] }] }] });
    await refused({ where: [{ or: [title, { name: 'title', op: 'like', values: ['a'] }] }] });
    await refused({
      where: [title, { or: Array.from({ length: 50 }, () => title) }],
    });
    await refused({ orderBy: [{ direction: 'asc' }] });
    await refused({ query: 7 });
    await refused('title');
  });

  test('[entity-t337] matches takes a short * ? pattern; a regular expression only on a field that allows it', async () => {
    // The wildcards of LIKE in a pattern match only themselves.
    testMatch.same(await ids([{ name: 'title', op: 'matches', values: ['a%b'] }]), ['s1']);
    testMatch.same(await ids([{ name: 'title', op: 'matches', values: ['a_b'] }]), ['s3']);
    testMatch.same(await ids([{ name: 'title', op: 'matches', values: ['a?b'] }]), ['s1', 's3']);
    testMatch.same(await ids([{ name: 'title', op: 'matches', values: ['a*b'] }]), [
      's1',
      's2',
      's3',
    ]);
    testMatch.same(await ids([{ name: 'body', op: 'matches', values: ['/^[ag][la]/'] }]), [
      's1',
      's3',
    ]);
    await assert.rejects(
      ids([{ name: 'title', op: 'matches', values: ['/^a/'] }]),
      InvalidFilterError,
    );
    await assert.rejects(
      ids([{ name: 'body', op: 'matches', values: ['/(/'] }]),
      InvalidFilterError,
    );
    await assert.rejects(
      ids([{ name: 'title', op: 'matches', values: [`${'*a'.repeat(50)}b`] }]),
      InvalidFilterError,
    );
  });

  test('[entity-t338] the window is corrected into range, never refused', async () => {
    const page = async (limit: number, offset: number): Promise<unknown> =>
      (await snippets().list({}, { limit, offset })).pagination;
    testMatch.like(await page(0, -5), { limit: 1, offset: 0 });
    testMatch.like(await page(1000, 1e9), { limit: 100, offset: 10_000 });
    testMatch.like(await page(Number.NaN, Number.NaN), { limit: 20, offset: 0 });
  });

  test('[entity-t339] an id no record can have is a missing record, not a developer error', async () => {
    for (const id of ['a::b', '']) {
      assert.equal(await snippets().find(id), undefined);
      await assert.rejects(snippets().get(id), RecordNotFoundError);
      await assert.rejects(snippets().update(id, { title: 'x' }), RecordNotFoundError);
      await assert.rejects(snippets().remove(id), RecordNotFoundError);
    }
    testMatch.like(await snippets().getMany(['a::b', 's1', '']), [
      undefined,
      { id: 's1' },
      undefined,
    ]);
  });

  test('[entity-t340] a regular expression that repeats a repeated or alternated group is refused', async () => {
    for (const pattern of [
      '/(a+)+$/',
      '/(a+)+b/',
      '/(a*)*b/',
      '/(a|aa)+/',
      '/((ab)+)*/',
      '/(?:x+){2,}/',
    ]) {
      await assert.rejects(
        ids([{ name: 'body', op: 'matches', values: [pattern] }]),
        InvalidFilterError,
        pattern,
      );
    }
  });

  test('[entity-t720] a regular expression outside the linear subset is refused, whatever it would cost', async () => {
    for (const pattern of [
      // Repeats side by side and optional repeats: polynomial and exponential on a backtracking engine.
      '/a*a*a*a*a*a*a*b/',
      '/(a?){28}a{28}/',
      `/${'a?'.repeat(28)}a{28}/`,
      '/^a+b*$/',
      '/^a{0,50}a{0,50}b/',
      // An unbounded repeat without ^ starts again at every place of the text.
      '/a+b/',
      '/err.*/',
      // Groups, alternatives, backreferences, lookarounds, lazy and possessive repeats.
      '/^(al|ga)/',
      '/al|ga/',
      '/(a)\\1/',
      '/^a(?=b)/',
      '/^a(?!b)/',
      '/^a*?b/',
      '/^a*+b/',
      '/^a??b/',
      // What does not mean the same on every engine, or nothing at all.
      '/a\\b/',
      '/\\x41/',
      '/\\p{L}/',
      '/[[:alpha:]]/',
      '/a{2/',
      '/a{200}/',
      '/a{3,2}/',
      '/a^b/',
      '/a$b/',
      '/[z-a]/',
      '/[]/',
      '/[a/',
      '/*a/',
      '/a\\/',
      `/${'.{100}'.repeat(3)}/`,
    ]) {
      await assert.rejects(
        ids([{ name: 'body', op: 'matches', values: [pattern] }]),
        InvalidFilterError,
        pattern,
      );
    }
    // The subset: literals, classes, \\d \\w \\s, one repeat per atom, ^ first and $ last.
    const found = async (pattern: string): Promise<unknown[]> =>
      ids([{ name: 'body', op: 'matches', values: [pattern] }]);
    testMatch.same(await found('/^al.*$/'), ['s1']);
    testMatch.same(await found('/^al/'), ['s1']);
    testMatch.same(await found('/mm/'), ['s3']);
    testMatch.same(await found('/a$/'), ['s1', 's2', 's3']);
    testMatch.same(await found('/^[a-g]+$/'), []);
    testMatch.same(await found('/^[a-z]{4,5}$/'), ['s1', 's2', 's3']);
    testMatch.same(await found('/^\\w{4}$/'), ['s2']);
    testMatch.same(await found('/^[^b]/'), ['s1', 's3']);
    testMatch.same(await found('/^b?e?ta?$/'), ['s2']);
    testMatch.same(await found('/^b?e?t$/'), []);
    testMatch.same(await found('/^b?e?ta$/'), ['s2']);
    testMatch.same(await found('/l\\.?p/'), ['s1']);
    testMatch.same(await found('/^.{5}$/'), ['s1', 's3']);
    testMatch.same(await found('//'), ['s1', 's2', 's3']);
    testMatch.same(await ids([{ name: 'body', op: 'not-matches', values: ['/^[ag]/'] }]), ['s2']);
  });

  test('[entity-t722] a sort key or a selected field that is no field name is refused as a filter mistake, never a developer error', async () => {
    for (const name of [
      'title.x-y',
      'title.$x',
      'title..x',
      'title.__proto__',
      'a b',
      'x'.repeat(201),
    ]) {
      await assert.rejects(
        snippets().list({ orderBy: [{ name, direction: 'asc' }] }),
        InvalidFilterError,
        name,
      );
    }
    for (const fields of [
      'title.$x',
      'title.x-y',
      '$title',
      'title.__proto__',
      `title.${'x'.repeat(200)}`,
    ]) {
      assert.throws(() => snippets().selectOf(fields, 'list'), FilterFieldError, fields);
    }
    testMatch.same(snippets().selectOf('title, body', 'list'), ['id', 'title', 'body']);
    const page = await snippets().list(
      { orderBy: [{ name: 'title', direction: 'desc' }] },
      { isConsistent: true },
    );
    assert.equal(page.items.length >= 3, true);
  });
});

@Fqn('test.repo.GaugePart')
@Dto()
class GaugePart {
  @Field('number')
  qty!: number;
}

@Entity('test.repo.Gauge', { mode: 'current' })
class Gauge {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  status!: string;
  @Field('leyyo.core.Integer | null')
  @Filterable()
  level!: number | null;
  @Field('boolean | undefined')
  @Filterable()
  isOn?: boolean;
  @Field('date')
  @Filterable()
  seenAt!: Date;
  @Field('string[]')
  @Filterable()
  tags!: string[];
  @Field('object')
  @Filterable()
  meta!: Record<string, unknown>;
  @Field('test.repo.GaugePart[]')
  @Filterable()
  parts!: GaugePart[];
  @Field('unknown')
  @Filterable()
  extra!: unknown;
  @Field('string | number')
  @Filterable()
  mixed!: string | number;
}

class GaugeRepo extends Repo {
  constructor() {
    super(Gauge, { collection: 'gauges', ids: 'given' });
  }
}

// A literal type, a relation to a ref with an enum, and an enum list (entity-629).
defineLiteral(['city', 'cargo'], 'test.repo.CycleKind');

@Entity('test.repo.Maker', { mode: 'current' })
class Maker {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Enum(['IT', 'DK'], { inRef: true })
  country!: { id: string };
}

@Entity('test.repo.Cycle', { mode: 'current' })
class Cycle {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('test.repo.CycleKind')
  @Filterable()
  kind!: string;
  @Field('object | undefined')
  @Relation(() => Maker)
  @Filterable()
  maker?: { id: string };
  @Field('object[] | undefined')
  @Relation(() => Maker, { isMany: true })
  @Filterable()
  makers?: { id: string }[];
  @Field('object[] | undefined')
  @Enum(['red', 'blue'], { isMany: true })
  @Filterable()
  colors?: { id: string }[];
}

class CycleRepo extends Repo {
  constructor() {
    super(Cycle, { collection: 'cycles', ids: 'given' });
  }
}

describe('operators against the types of fields', () => {
  const gauges = (): Repo => repositories.find(Gauge) ?? new GaugeRepo();
  const list = (where: unknown): Promise<unknown> => gauges().list({ where } as never);

  test('[entity-t533] a field takes only the operators of its type (the pag rule)', async () => {
    const refused: unknown[] = [
      [{ name: 'status', op: 'true' }],
      [{ name: 'status', op: 'includes', values: ['a'] }],
      [{ name: 'status', op: 'exists', values: ['a'] }],
      [{ name: 'level', op: 'starts', values: ['1'] }],
      [{ name: 'level', op: 'contains', values: ['1'] }],
      [{ name: 'level', op: 'empty-array' }],
      [{ name: 'isOn', op: 'gt', values: [true] }],
      [{ name: 'isOn', op: 'in', values: [true] }],
      [{ name: 'tags', op: 'gt', values: ['a'] }],
      [{ name: 'tags', op: 'starts', values: ['a'] }],
      [{ name: 'meta', op: 'includes', values: ['a'] }],
      [{ name: 'meta', op: 'lt', values: ['a'] }],
      [{ name: 'parts[].qty', op: 'ends', values: ['1'] }],
    ];
    for (const where of refused) {
      await assert.rejects(list(where), InvalidFilterError, JSON.stringify(where));
    }
    await assert.rejects(
      gauges().report({
        groupBy: ['status'],
        values: [{ as: 'n', fn: 'count' }],
        where: [{ name: 'level', op: 'starts', values: ['1'] }],
      }),
      InvalidFilterError,
    );
    const taken: unknown[] = [
      [{ name: 'status', op: 'gt', values: ['a'] }],
      [{ name: 'status', op: 'in', values: ['a', 'b'] }],
      [{ name: 'status', op: 'matches', values: ['a*'] }],
      [{ name: 'level', op: 'between', values: [1, 9] }],
      [{ name: 'level', op: 'null' }],
      [{ name: 'isOn', op: 'false' }],
      [{ name: 'tags', op: 'intersects', values: ['a'] }],
      [{ name: 'tags', op: 'not-empty-array' }],
      [{ name: 'meta', op: 'exists', values: ['a'] }],
      [{ name: 'parts[].qty', op: 'gte', values: [1] }],
    ];
    for (const where of taken) {
      testMatch.like(await list(where), { items: [] }, JSON.stringify(where));
    }
  });

  test('[entity-t534] the values of a condition have the type of the field', async () => {
    const refused: unknown[] = [
      [{ name: 'status', op: 'eq', values: [1] }],
      [{ name: 'status', op: 'in', values: ['a', 1] }],
      [{ name: 'level', op: 'eq', values: ['1'] }],
      [{ name: 'level', op: 'in', values: [1, '2'] }],
      [{ name: 'isOn', op: 'eq', values: ['true'] }],
      [{ name: 'seenAt', op: 'gt', values: [1_700_000_000_000] }],
      [{ name: 'parts[].qty', op: 'eq', values: ['1'] }],
    ];
    for (const where of refused) {
      await assert.rejects(list(where), InvalidFilterError, JSON.stringify(where));
    }
    const taken: unknown[] = [
      [{ name: 'seenAt', op: 'gt', values: ['2026-01-01T00:00:00.000Z'] }],
      [{ name: 'isOn', op: 'not-eq', values: [true] }],
      [{ name: 'tags', op: 'includes', values: ['a', 'b'] }],
    ];
    for (const where of taken) {
      testMatch.like(await list(where), { items: [] }, JSON.stringify(where));
    }
  });

  test('[entity-t535] a field whose @Field gives no one type is checked by its values only', async () => {
    const refused: unknown[] = [
      [{ name: 'extra', op: 'starts', values: [1] }],
      [{ name: 'mixed', op: 'gt', values: [1, 'a'] }],
    ];
    for (const where of refused) {
      await assert.rejects(list(where), InvalidFilterError, JSON.stringify(where));
    }
    const taken: unknown[] = [
      [{ name: 'extra', op: 'gt', values: [1] }],
      [{ name: 'extra', op: 'starts', values: ['x'] }],
      [{ name: 'mixed', op: 'eq', values: [1] }],
      [{ name: 'mixed', op: 'eq', values: ['a'] }],
      [{ name: 'meta.size', op: 'gt', values: [1] }],
      [{ name: 'meta.size', op: 'starts', values: ['1'] }],
    ];
    for (const where of taken) {
      testMatch.like(await list(where), { items: [] }, JSON.stringify(where));
    }
  });

  test('[entity-t635] a literal field and the paths of a ref take the operators of their type', async () => {
    const cycles = (): Repo => repositories.find(Cycle) ?? new CycleRepo();
    const of = (where: unknown): Promise<unknown> => cycles().list({ where } as never);
    const refused: unknown[] = [
      [{ name: 'kind', op: 'includes', values: ['city'] }],
      [{ name: 'kind', op: 'eq', values: [1] }],
      [{ name: 'maker.id', op: 'eq', values: [true] }],
      [{ name: 'maker.id', op: 'includes', values: ['x'] }],
      [{ name: 'maker.country.id', op: 'eq', values: [true] }],
      [{ name: 'maker.country.id', op: 'true' }],
      [{ name: 'maker', op: 'starts', values: ['x'] }],
      [{ name: 'makers', op: 'gt', values: ['x'] }],
      [{ name: 'makers[].id', op: 'eq', values: [1] }],
      [{ name: 'makers[].country.id', op: 'eq', values: [1] }],
      [{ name: 'colors[].id', op: 'eq', values: [false] }],
    ];
    for (const where of refused) {
      await assert.rejects(of(where), InvalidFilterError, JSON.stringify(where));
    }
    const taken: unknown[] = [
      [{ name: 'kind', op: 'in', values: ['city', 'cargo'] }],
      [{ name: 'maker.id', op: 'eq', values: ['m1'] }],
      [{ name: 'maker.country.id', op: 'eq', values: ['IT'] }],
      [{ name: 'maker', op: 'null' }],
      [{ name: 'makers', op: 'empty-array' }],
      [{ name: 'makers[].country.id', op: 'in', values: ['IT', 'DK'] }],
      [{ name: 'colors[].id', op: 'eq', values: ['red'] }],
      // Not in the ref: checked by its values only.
      [{ name: 'maker.name', op: 'gt', values: [1] }],
    ];
    for (const where of taken) {
      testMatch.like(await of(where), { items: [] }, JSON.stringify(where));
    }
  });
});

describe('reads that race', () => {
  test('[entity-t341] a read that fails while it waits for another read leaves no rejection unhandled', async () => {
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
        assert.equal(gets.mock.calls.length, 1);
      });
      const second = testTool.rejectionOf(products.getMany(['race-slow', 'race-fast']));
      await vi.waitFor(() => {
        assert.equal(gets.mock.calls.length, 2);
      });
      // The own read of race-fast has failed; the joined one fails after it.
      await testTool.settle(10);
      failSlow(new ServiceUnavailableError());
      assert.ok((await second) instanceof ServiceUnavailableError);
      assert.ok((await first) instanceof ServiceUnavailableError);
      await testTool.settle(20);
      testMatch.same(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('[entity-t342] a "not found" read before an insert never hides the inserted record', async () => {
    // The read finds nothing; another pod inserts the record before the read caches that.
    vi.spyOn(StoreCollection.prototype, 'get').mockImplementationOnce(async () => {
      await countries.insert({ id: 'QQ', name: { en: 'Late' } });
      return undefined;
    });
    assert.equal(await countries.find('QQ'), undefined);
    testMatch.like(await countries.find('QQ'), { id: 'QQ' });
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

  test('[entity-t343] a cached record or link target that cannot be read is a miss, with a warning', async () => {
    const lines = linesOf();
    const id = bike['id'] as string;
    // Earlier tests change the record; it is taken as it is now.
    const current = await products.get(id);
    corruptCache(id, '{not json');
    const reads = vi.spyOn(StoreCollection.prototype, 'get');
    testMatch.same(await products.find(id), current);
    assert.equal(reads.mock.calls.length, 1);
    vi.spyOn(cache.get('main'), 'follow').mockResolvedValueOnce('[1, 2]');
    assert.equal((await products.findBy('code', current['code']))?.['id'], id);
    assert.equal(lines().split('a cached record cannot be read').length, 4);
  });

  test('[entity-t344] a record that cannot be read next to a joined read that fails leaves no rejection unhandled', async () => {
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
        assert.equal(gets.mock.calls.length, 1);
      });
      // The second call joins the read of race-slow2; the cached race-bad cannot be read.
      const second = testTool.rejectionOf(products.getMany(['race-slow2', 'race-bad']));
      await testTool.settle(10);
      failSlow(new ServiceUnavailableError());
      assert.ok((await second) instanceof ServiceUnavailableError);
      assert.ok((await first) instanceof ServiceUnavailableError);
      await testTool.settle(20);
      testMatch.same(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('[entity-t345] a read after a write never joins a store read that started before it', async () => {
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
      assert.equal(gets.mock.calls.length, 1);
    });
    await products.update(id, { name: 'Flight 2' });
    const after = products.find(id);
    await testTool.settle(10);
    release();
    assert.equal((await after)?.['name'], 'Flight 2');
    assert.equal((await before)?.['name'], 'Flight');
    assert.equal((await products.get(id))['name'], 'Flight 2');
  });
});

describe('field rules of the caller', () => {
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

  test('[entity-t346] a write of a caller asks the rules with the record as it was', async () => {
    await asl.run('http', async () => {
      await snippets().insert({ id: 'rule-1', title: 'one', body: 'first' });
      await snippets().update('rule-1', { title: 'uno' });
      await assert.rejects(snippets().update('rule-1', { body: 'second' }), ForbiddenError);
      await assert.rejects(snippets().replace('rule-1', { title: 'uno' }), ForbiddenError);
    });
    testMatch.same(asked[0], {
      previous: undefined,
      input: { title: 'one', body: 'first' },
    });
    testMatch.same(asked[1]?.input, { title: 'uno' });
    testMatch.like(asked[1]?.previous, { title: 'one', body: 'first' });
    // A replace that leaves a field out clears it.
    testMatch.same(asked[3]?.input, { title: 'uno', body: undefined });
    assert.equal((await snippets().get('rule-1'))['body'], 'first');
  });

  test('[entity-t347] work of the system writes without the rules', async () => {
    asked.length = 0;
    await snippets().update('rule-1', { body: 'by the system' });
    testMatch.same(asked, []);
    assert.equal((await snippets().get('rule-1'))['body'], 'by the system');
  });
});

describe('schema versions in a rolling deploy', () => {
  let olds: ShapeOldRepo;
  let news: ShapeNewRepo;

  beforeAll(() => {
    olds = new ShapeOldRepo();
    news = new ShapeNewRepo();
  });

  test('[entity-t348] a write of a pod on the old schema clears the copy a pod on the new schema reads', async () => {
    await olds.insert({ id: 'S1', title: 'A' });
    testMatch.like(await news.get('S1'), { label: 'A' });
    testMatch.like(await olds.get('S1'), { title: 'A' });
    await olds.update('S1', { title: 'B' });
    testMatch.like(await news.get('S1'), { label: 'B' });
  });

  test('[entity-t349] an older cached shape is upgraded; a newer one is a miss, read from the store', async () => {
    await olds.insert({ id: 'S2', title: 'C' });
    testMatch.like(await olds.get('S2'), { title: 'C' });
    const reads = vi.spyOn(StoreCollection.prototype, 'get');
    testMatch.like(await news.get('S2'), { label: 'C', _schema: 2 });
    assert.equal(reads.mock.calls.length, 0);
    await news.clearCache({ ids: ['S2'] });
    testMatch.like(await news.get('S2'), { label: 'C' });
    reads.mockClear();
    const old = await olds.get('S2');
    testMatch.like(old, { title: 'C' });
    assert.equal(old['label'], undefined);
    assert.equal(reads.mock.calls.length, 1);
  });
});

describe('invalidations lost while the cache is down', () => {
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

  test('[entity-t350] a write whose retire failed is retired again once the cache answers', async () => {
    settings.$testSet(EntityCacheSettings, { replayIntervalMs: 0 });
    const id = await cached('LI1');
    vi.spyOn(cache.get('main'), 'retire').mockRejectedValueOnce(new CacheUnavailableError());
    await products.update(id, { name: 'LI1 changed' });
    await vi.waitFor(async () => {
      assert.equal((await products.get(id))['name'], 'LI1 changed');
    });
  });

  test('[entity-t351] at most lostMax keys wait; the oldest are dropped and counted', async () => {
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
      assert.equal((await products.get(second))['name'], 'LI3 changed');
    });
    // The first one was dropped: its old copy stays until its TTL.
    assert.equal((await products.get(first))['name'], 'LI2');
    await vi.waitFor(() => {
      assert.ok(
        warned.mock.calls
          .map((c) => String(c[0]))
          .join('')
          .includes('dropped'),
      );
    });
  });

  test('[entity-t352] a cache that times out (504) is skipped like one that is down; the write goes on', async () => {
    settings.$testSet(EntityCacheSettings, { replayIntervalMs: 0 });
    const id = await cached('LI4');
    // A timeout of a command (CacheTimeoutError of newer @leyyo/cache) is a GatewayTimeoutError.
    class TimedOut extends GatewayTimeoutError {}
    const conn = cache.get('main');
    vi.spyOn(conn, 'retire').mockRejectedValueOnce(new TimedOut());
    await products.update(id, { name: 'LI4 changed' });
    vi.spyOn(conn, 'get').mockRejectedValueOnce(new TimedOut());
    await vi.waitFor(async () => {
      assert.equal((await products.get(id))['name'], 'LI4 changed');
    });
  });

  test('[entity-t353] any failure of the cache is skipped (a busy, failing or conflicting cache, a library error); a DeveloperError is not', async () => {
    settings.$testSet(EntityCacheSettings, { replayIntervalMs: 0 });
    const id = await cached('LI5');
    // The quota, server and conflict errors of newer @leyyo/cache extend these core classes.
    class Busy extends TooManyRequestsError {}
    class Failed extends InternalServerError {}
    class Clashed extends ConflictError {}
    const conn = cache.get('main');
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const error of [new Busy(), new Failed(), new Clashed(), new TypeError('client bug')]) {
      vi.spyOn(conn, 'get').mockRejectedValueOnce(error);
      assert.equal((await products.get(id))['name'], 'LI5', error.name);
    }
    vi.spyOn(conn, 'retire').mockRejectedValueOnce(new Failed());
    await products.update(id, { name: 'LI5 changed' });
    await vi.waitFor(async () => {
      assert.equal((await products.get(id))['name'], 'LI5 changed');
    });
    // A busy cache tells nothing per call; the others are warned.
    assert.ok(
      warned.mock.calls
        .map((c) => String(c[0]))
        .join('')
        .includes('a cache call failed'),
    );
    warned.mockRestore();
    vi.spyOn(conn, 'get').mockRejectedValueOnce(new DeveloperError('leyyo.test.cache-misuse'));
    await assert.rejects(products.get(id), DeveloperError);
  });
});

describe('work of the caller in the transaction of a write', () => {
  test("[entity-t809] alongside writes an area's records with the record, all or none, also when nothing changed", async () => {
    // The table prefix of a record collection is read from the config.
    if (!config.isLoaded) {
      config.load({ sources: [testTool.source({})] });
    }
    const jobs = RecordCollection.define<{ id: string; n: number }>({
      namespace: 'test',
      name: 'alongside_jobs',
    });
    await jobs.ensure();
    await jobs.start();
    const item = await products.insert(
      { name: 'Along', code: 'ALG' },
      {
        alongside: (tx) =>
          jobs
            .join(tx)
            .upsert('created', { id: 'x', n: 1 })
            .then(() => undefined),
      },
    );
    const id = item['id'] as string;
    assert.equal((await jobs.get('created'))?.value.n, 1);
    const failure = new Error('the area failed');
    await assert.rejects(
      products.insert(
        { name: 'Lost', code: 'LST' },
        {
          alongside: async (tx) => {
            await jobs.join(tx).upsert('lost', { id: 'y', n: 2 });
            throw failure;
          },
        },
      ),
      (e: unknown) => e === failure,
    );
    assert.equal(await jobs.get('lost'), undefined);
    await products.update(
      id,
      { label: 'changed' },
      {
        alongside: (tx) =>
          jobs
            .join(tx)
            .upsert('updated', { id, n: 3 })
            .then(() => undefined),
      },
    );
    assert.equal((await jobs.get('updated'))?.value.n, 3);
    const revision = (await products.get(id))._revision;
    await products.update(
      id,
      { label: 'changed' },
      {
        alongside: (tx) =>
          jobs
            .join(tx)
            .upsert('same', { id, n: 4 })
            .then(() => undefined),
      },
    );
    assert.equal((await jobs.get('same'))?.value.n, 4);
    assert.equal((await products.get(id))._revision, revision);
  });
});

describe('unconditional writes', () => {
  test('[entity-t883] trash and remove without a revision are tried again after a write conflict of the store; with one they fail at once (entity-792)', async () => {
    const conflict = (): Promise<boolean> =>
      Promise.reject(new StoreChangedError({ key: 'k', collection: 'products' }));
    // The private steps run the store's transaction: a conflict there is the store's own.
    const inner = products as unknown as {
      _trashIn: () => Promise<boolean>;
      _removeIn: () => Promise<boolean>;
    };
    const trashed = await products.insert({ name: 'Gone', code: 'GN1' });
    const trashIn = vi.spyOn(inner, '_trashIn').mockImplementationOnce(conflict);
    try {
      assert.equal(typeof (await products.trash(trashed['id'] as string)), 'string');
      assert.equal(trashIn.mock.calls.length, 2);
    } finally {
      trashIn.mockRestore();
    }
    const removed = await products.insert({ name: 'Gone', code: 'GN2' });
    const removeIn = vi.spyOn(inner, '_removeIn').mockImplementationOnce(conflict);
    try {
      await products.remove(removed['id'] as string);
      assert.equal(removeIn.mock.calls.length, 2);
    } finally {
      removeIn.mockRestore();
    }
    await assert.rejects(products.get(removed['id'] as string), RecordNotFoundError);
    // With a revision the caller decides: the conflict is RevisionConflictError, at once.
    const kept = await products.insert({ name: 'Kept', code: 'GN3' });
    const always = vi.spyOn(inner, '_trashIn').mockImplementation(conflict);
    try {
      await assert.rejects(
        products.trash(kept['id'] as string, { revision: kept._revision ?? 0 }),
        RevisionConflictError,
      );
      assert.equal(always.mock.calls.length, 1);
    } finally {
      always.mockRestore();
    }
  });

  test('[entity-t785] concurrent updates without a revision all land, each one read again after a conflict', async () => {
    const item = await products.insert({ name: 'Counter', code: 'CNT' });
    const id = item['id'] as string;
    // Five tries (the default) settle a few writers; 20 at once on a real server need more.
    settings.$testSet(RevisionSettings, { conflictRetries: 50 });
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, i) => products.update(id, { label: `v${String(i)}` })),
      );
      testMatch.same(
        results.filter((r) => r.status === 'rejected'),
        [],
      );
    } finally {
      settings.$testReset();
    }
    assert.equal((await products.get(id))._revision, (item._revision ?? 0) + 20);
    // One writer lands per round, so 20 writers are about 200 writes: seconds on a real server.
  }, 120_000);

  test('[entity-t866] concurrent changes worked out from the record all land; compute runs again on the newer record', async () => {
    const item = await products.insert({ name: 'Stock', code: 'STK' });
    const id = item['id'] as string;
    settings.$testSet(RevisionSettings, { conflictRetries: 50 });
    let runs = 0;
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, () =>
          products.change(id, (current) => {
            runs++;
            const label = current['label'];
            return { label: `${typeof label === 'string' ? label : ''}x` };
          }),
        ),
      );
      testMatch.same(
        results.filter((r) => r.status === 'rejected'),
        [],
      );
    } finally {
      settings.$testReset();
    }
    // Each change saw the one before it: nothing is lost, as an unconditional update would lose.
    assert.equal((await products.get(id))['label'], 'x'.repeat(20));
    assert.ok(runs >= 20);
    // A write between the read and the write: the change is worked out again on the newer record.
    let isFirst = true;
    await products.change(id, async (current) => {
      if (isFirst) {
        isFirst = false;
        await products.update(id, { label: 'other' });
      }
      const label = current['label'];
      return { label: `${typeof label === 'string' ? label : ''}!` };
    });
    assert.equal((await products.get(id))['label'], 'other!');
    // Nothing to change: the record as read, no new revision.
    const before = await products.get(id);
    const same = await products.change(id, () => undefined);
    assert.equal(same._revision, before._revision);
  }, 120_000);

  test('[entity-t786] a write that names its revision fails at once on a conflict; without tries left an unconditional one fails too', async () => {
    const item = await products.insert({ name: 'Stale', code: 'STL' });
    const id = item['id'] as string;
    await products.update(id, { label: 'a' });
    // The loop still runs (it tries a store's own abort again, entity-t1083), but a conflict of a
    // named revision is its answer: one try.
    const runs = vi.spyOn(
      products as unknown as { _updateOnce: () => Promise<unknown> },
      '_updateOnce',
    );
    try {
      await assert.rejects(
        products.update(id, { label: 'b' }, { revision: item._revision ?? 0 }),
        RevisionConflictError,
      );
      assert.equal(runs.mock.calls.length, 1);
    } finally {
      runs.mockRestore();
    }
    settings.$testSet(RevisionSettings, { conflictRetries: 0 });
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, (_, i) => products.update(id, { label: `w${String(i)}` })),
      );
      assert.ok(
        results.some((r) => r.status === 'rejected' && r.reason instanceof RevisionConflictError),
      );
    } finally {
      settings.$testReset();
    }
  });

  /**
   * Lets the next `conflicts` writes of a change of `products` meet a write of the store
   * (`StoreChangedError`, through the repository's own mapping); returns the spy, whose calls are
   * the tries.
   */
  type GuardedWrite = (id: string | number, write: () => Promise<void>) => Promise<void>;
  const conflicting = (conflicts: number): MockInstance<GuardedWrite> => {
    const inner = products as unknown as { _changeGuarded: GuardedWrite };
    const guarded = inner._changeGuarded.bind(products);
    let left = conflicts;
    return vi.spyOn(inner, '_changeGuarded').mockImplementation((id, write) => {
      if (left <= 0) {
        return guarded(id, write);
      }
      left--;
      return guarded(id, () =>
        Promise.reject(new StoreChangedError({ key: 'k', collection: 'products' })),
      );
    });
  };

  test('[entity-t1064] a change gets every try of conflictRetries, also when the settings were set before their first read', async () => {
    const item = await products.insert({ name: 'Budget', code: 'BD1' });
    const id = item['id'] as string;
    // As the test before left them: nothing loaded yet, so the first read loads the settings.
    settings.$testReset();
    settings.$testSet(RevisionSettings, {
      conflictRetries: 12,
      retryDelayMs: 0,
      maxRetryDelayMs: 0,
    });
    // More conflicts than the 5 tries of the default: only the configured 12 get through.
    const tries = conflicting(8);
    let runs = 0;
    try {
      const changed = await products.change(id, () => {
        runs++;
        return { label: 'landed' };
      });
      assert.equal(changed['label'], 'landed');
      assert.equal(changed._revision, (item._revision ?? 0) + 1);
      assert.equal(tries.mock.calls.length, 9);
      assert.equal(runs, 9);
    } finally {
      tries.mockRestore();
      settings.$testReset();
    }
  });

  test('[entity-t1065] update, merge, patch and replace without a revision get every try of conflictRetries too', async () => {
    const item = await products.insert({ name: 'Budget', code: 'BD2' });
    const id = item['id'] as string;
    const writes: readonly (() => Promise<unknown>)[] = [
      () => products.update(id, { label: 'u' }),
      () => products.merge(id, { label: 'm' }),
      () => products.patch(id, [{ op: 'replace', path: '/label', value: 'p' }]),
      () => products.replace(id, { name: 'Budget', code: 'BD2', label: 'r' }),
    ];
    for (const write of writes) {
      settings.$testReset();
      settings.$testSet(RevisionSettings, {
        conflictRetries: 12,
        retryDelayMs: 0,
        maxRetryDelayMs: 0,
      });
      const tries = conflicting(8);
      try {
        await write();
        assert.equal(tries.mock.calls.length, 9);
      } finally {
        tries.mockRestore();
        settings.$testReset();
      }
    }
    assert.equal((await products.get(id))['label'], 'r');
    assert.equal((await products.get(id))._revision, (item._revision ?? 0) + 4);
  });

  test('[entity-t1066] the tries are counted per call: every caller that gives up had conflictRetries tries after its first', async () => {
    const item = await products.insert({ name: 'Budget', code: 'BD3' });
    const id = item['id'] as string;
    settings.$testReset();
    settings.$testSet(RevisionSettings, {
      conflictRetries: 3,
      retryDelayMs: 0,
      maxRetryDelayMs: 0,
    });
    const tries = conflicting(Number.POSITIVE_INFINITY);
    try {
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () => products.change(id, () => ({ label: 'never' }))),
      );
      assert.ok(
        results.every((r) => r.status === 'rejected' && r.reason instanceof RevisionConflictError),
      );
      // Four callers, each its first try and its own three more: no caller uses up another's.
      assert.equal(tries.mock.calls.length, 16);
    } finally {
      tries.mockRestore();
      settings.$testReset();
    }
    assert.equal((await products.get(id))._revision, item._revision);
  });
});

// A record of it is removed at the next round once it is marked deleted.
@Entity('test.repo.Flash', { mode: 'current', trashRetentionMs: 0 })
class Flash {
  @Field('leyyo.core.PlainText')
  id!: string;
}

class FlashRepo extends Repo {
  constructor() {
    super(Flash, { collection: 'flashes', ids: 'given' });
  }
}

describe('the wait of the purge', () => {
  test('[entity-t1057] trashRetentionMs of an entity goes before the setting; a wrong one is a developer error', async () => {
    const flashes = repositories.find(Flash) ?? new FlashRepo();
    assert.equal(flashes.definition.trashRetentionMs, 0);
    assert.equal(products.definition.trashRetentionMs, undefined);
    await flashes.insert({ id: 'f1' });
    await flashes.trash('f1');
    const gone = await products.insert({ name: 'Flash twin', code: 'FT' });
    await products.trash(gone['id'] as string);
    await new Promise((resolve) => setTimeout(resolve, 5));
    // The product waits the 5 minutes of the settings, the flash none.
    assert.equal(await products.purgeTrash(), 0);
    assert.equal(await flashes.purgeTrash(), 1);
    assert.equal(await flashes.stateIn({}, 'f1'), undefined);
    assert.notEqual(await products.stateIn({ tenant: 't1' }, gone['id'] as string), undefined);
    for (const wrong of [-1, 1.5, Number.NaN]) {
      assert.equal(
        testTool.codeOf(() => {
          @Entity('test.repo.BadFlash', { mode: 'current', trashRetentionMs: wrong })
          class BadFlash {}
          return BadFlash;
        }),
        'leyyo.entity.invalid-trash-retention',
      );
    }
  });
});
