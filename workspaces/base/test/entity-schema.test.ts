import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Container, DeveloperError, Field, Lifecycle, Registry, tasks } from '@leyyo/core';
import {
  Entity,
  entityContext,
  entitySchema,
  EntityStoreHost,
  entityStores,
  Filterable,
  I18n,
  Relation,
  Repo,
  repositories,
  Sortable,
  StoreExistsError,
  Unique,
  UniqueConflictError,
  type EntitySchemaCollection,
} from '@leyyo/entity';
import { MemoryEntityStore } from '@leyyo/entity/testing';

@Entity('test.schema.Country', { mode: 'current', softDelete: false })
class Country {
  @Field('text') id!: string;
  @Field('text') @Filterable() name!: string;
}

@Entity('test.schema.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('text') id!: string;
  @Field('text') @Unique() code!: string;
  @Relation(() => Country, { mode: 'current' }) @Filterable() country!: unknown;
  @Field('unknown') @I18n() @Filterable() title!: unknown;
}

@Entity('test.schema.Product', { isolation: ['tenant'], mode: 'historical' })
class Product {
  @Field('text') id!: string;
  @Field('text') @Unique({ with: ['brand'] }) sku!: string;
  @Field('text') @Filterable() @Sortable() name!: string;
  @Relation(() => Brand, { mode: 'current' }) brand!: unknown;
}

@Entity('test.schema.Gadget', { mode: 'current', softDelete: false })
class Gadget {
  @Field('text') id!: string;
  @Field('text') @Filterable() someRatherLongFieldNameForTheIndex!: string;
}

@Entity('test.schema.Note', { mode: 'current' })
class Note {
  @Field('text') id!: string;
  @Field('text') @Unique() title!: string;
}

const repo = (cls: abstract new () => unknown, collection: string, store?: string): Repo =>
  new (class extends Repo {
    constructor() {
      super(cls, { collection, ...(store === undefined ? {} : { store }) });
    }
  })();

const LONG = 'gadgets_with_a_rather_long_collection_name';
let main: MemoryEntityStore;
let archive: MemoryEntityStore;
let brands: Repo;
let notes: Repo;

/** The planned collection of a store. */
const planned = (
  plan: readonly EntitySchemaCollection[],
  store: string,
  collection: string,
): EntitySchemaCollection | undefined =>
  plan.find((c) => c.store === store && c.collection === collection);

/** A lifecycle that opens the entity stores, for a run of the task. */
const lifecycle = (): Lifecycle =>
  new Lifecycle({
    container: new Container({ classes: [EntityStoreHost] }),
    registry: new Registry(),
  });

beforeAll(async () => {
  main = MemoryEntityStore.create().attach();
  archive = MemoryEntityStore.create('archive').uniqueIndexes(false).attach();
  await main.connect();
  await archive.connect();
  entityContext.use({ user: () => 'u1', isolation: { tenant: () => 't1' } });
  repo(Country, 'countries');
  brands = repo(Brand, 'brands');
  repo(Product, 'products');
  repo(Gadget, LONG);
  notes = repo(Note, 'notes', 'archive');
});

afterEach(() => {
  tasks.$testReset();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await main.close();
  await archive.close();
  entityStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[17.1] the plan', () => {
  it('[17.1.1] groups the collections per store, shared ones once, in the order of the repositories', () => {
    const plan = entitySchema.plan();
    expect(plan.map((c) => `${c.store}/${c.collection}`)).toEqual([
      'main/countries',
      'main/outbox',
      'main/brands',
      'main/trashes',
      'main/products',
      `main/${LONG}`,
      'archive/notes',
      'archive/trashes',
      'archive/outbox',
    ]);
    expect(planned(plan, 'main', 'trashes')).toEqual({
      store: 'main',
      tech: 'memory',
      collection: 'trashes',
      entities: ['test.schema.Brand', 'test.schema.Product'],
      indexes: [{ name: 'ix_trashes_entity_created_at', fields: ['entity', 'createdAt'] }],
    });
    expect(planned(plan, 'main', 'outbox')?.entities).toHaveLength(4);
    expect(planned(plan, 'main', 'outbox')?.indexes).toEqual([
      { name: 'ix_outbox_created_at_data_revision', fields: ['createdAt', 'data.revision'] },
    ]);
  });

  it('[17.1.2] a record collection gets unique, filter, related id and trash indexes, isolation first', () => {
    const plan = entitySchema.plan();
    expect(planned(plan, 'main', 'brands')?.indexes).toEqual([
      {
        name: 'ux_brands_tenant_id_code',
        fields: ['tenant.id', 'code'],
        unique: true,
        where: [{ path: '_trashId', op: 'undefined' }],
      },
      { name: 'ix_brands_tenant_id_country_id', fields: ['tenant.id', 'country.id'] },
      { name: 'ix_brands_country_id', fields: ['country.id'] },
      { name: 'ix_brands_trash_id', fields: ['_trashId'] },
    ]);
    expect(planned(plan, 'main', 'products')?.indexes).toEqual([
      {
        name: 'ux_products_tenant_id_sku_brand_id',
        fields: ['tenant.id', 'sku', 'brand.id'],
        unique: true,
        where: [{ path: '_trashId', op: 'undefined' }],
      },
      { name: 'ix_products_tenant_id_name', fields: ['tenant.id', 'name'] },
      { name: 'ix_products_brand_id', fields: ['brand.id'] },
      { name: 'ix_products_trash_id', fields: ['_trashId'] },
    ]);
    expect(planned(plan, 'main', 'countries')?.indexes).toEqual([
      { name: 'ix_countries_name', fields: ['name'] },
    ]);
  });

  it('[17.1.3] a store without unique indexes gets none; the repository keeps key documents', () => {
    const plan = entitySchema.plan();
    expect(planned(plan, 'archive', 'notes')?.indexes).toEqual([
      { name: 'ix_notes_trash_id', fields: ['_trashId'] },
    ]);
    expect(entitySchema.uniques(notes)).toEqual([
      {
        field: 'title',
        path: 'title',
        withPaths: [],
        index: {
          name: 'ux_notes_title',
          fields: ['title'],
          unique: true,
          where: [{ path: '_trashId', op: 'undefined' }],
        },
      },
    ]);
  });

  it('[17.1.4] a long name is cut and ends with a hash, the same every time', () => {
    const name = planned(entitySchema.plan(), 'main', LONG)?.indexes[0]?.name ?? '';
    expect(name).toHaveLength(63);
    expect(name).toMatch(/^ix_gadgets_with_a_rather_long_collection_name_some_rat_[0-9a-f]{8}$/);
    expect(planned(entitySchema.plan(), 'main', LONG)?.indexes[0]?.name).toBe(name);
  });

  it('[17.1.5] stores limit the plan', () => {
    expect(entitySchema.plan({ stores: ['archive'] }).map((c) => c.collection)).toEqual([
      'notes',
      'trashes',
      'outbox',
    ]);
    expect(entitySchema.plan({ stores: ['none'] })).toEqual([]);
  });

  it('[17.1.6] reads as lines per store, collection and index', () => {
    const text = entitySchema.format(entitySchema.plan({ stores: ['main'] }));
    expect(text).toContain('store main (memory)\n');
    expect(text).toContain('  collection trashes  [test.schema.Brand, test.schema.Product]\n');
    expect(text).toMatch(
      /\n {4}ux_brands_tenant_id_code +unique \(tenant\.id, code\) where _trashId undefined\n/,
    );
    expect(text).toMatch(/\n {4}ix_brands_trash_id +\(_trashId\)\n/);
    expect(text).not.toContain('archive');
    expect(entitySchema.format([])).toBe('No collections: no repository was made.\n');
  });
});

describe('[17.2] the task', () => {
  it('[17.2.1] --dry-run prints the plan after the bootstrap stage and changes nothing', async () => {
    const written = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    tasks.$testRequest('entity.schema', ['--dry-run']);
    const run = lifecycle();
    await run.start();
    expect(run.state).toBe('shutdown');
    const out = written.mock.calls.map((c) => String(c[0])).join('');
    expect(out).toContain('entity.schema --dry-run: nothing changed\n');
    expect(out).toContain('store archive (memory)\n');
    expect(out).toContain('ux_products_tenant_id_sku_brand_id');
    expect(main.native.has('brands')).toBe(false);
    expect(main.uniques('brands').size).toBe(0);
    expect(main.isConnected).toBe(false);
  });

  it('[17.2.2] a run creates the collections and indexes of the stores given, again without harm', async () => {
    const written = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    tasks.$testRequest('entity.schema', ['--store', 'main']);
    await lifecycle().start();
    tasks.$testRequest('entity.schema', ['--store=main']);
    await lifecycle().start();
    const out = written.mock.calls.map((c) => String(c[0])).join('');
    expect(out).toContain('entity.schema: ensured\n');
    expect(out).not.toContain('archive');
    expect([...main.native.keys()]).toEqual(
      expect.arrayContaining(['countries', 'outbox', 'brands', 'trashes', 'products', LONG]),
    );
    expect([...main.uniques('brands').keys()]).toEqual(['ux_brands_tenant_id_code']);
    expect(archive.native.has('notes')).toBe(false);
  });

  it('[17.2.3] an unknown argument fails the run with a developer error', async () => {
    tasks.$testRequest('entity.schema', ['--force']);
    const error = await lifecycle()
      .start()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeveloperError);
    expect((error as DeveloperError).code).toBe('leyyo.entity.schema.invalid-argument');
    tasks.$testRequest('entity.schema', ['--store']);
    expect(
      (
        (await lifecycle()
          .start()
          .catch((e: unknown) => e)) as DeveloperError
      ).code,
    ).toBe('leyyo.entity.schema.invalid-argument');
  });
});

describe('[17.3] apply', () => {
  beforeAll(async () => {
    await main.connect();
    await archive.connect();
  });

  it('[17.3.1] the unique index keeps the values, with no key documents; the other store keeps them with key documents', async () => {
    const applied = await entitySchema.apply();
    expect(applied).toEqual(entitySchema.plan());
    expect(archive.native.has('notes')).toBe(true);
    await brands.insert({ code: 'B1' });
    const error = await brands.insert({ code: 'B1' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UniqueConflictError);
    expect((error as UniqueConflictError).params).toMatchObject({
      entity: 'test.schema.Brand',
      field: 'code',
    });
    expect([...main.docs('brands').keys()].some((k) => k.startsWith('unique::'))).toBe(false);
    await notes.insert({ title: 'n1' });
    await expect(notes.insert({ title: 'n1' })).rejects.toThrow(UniqueConflictError);
    expect([...archive.docs('notes').keys()]).toContain('unique::title::n1');
  });

  it('[17.3.2] records that already break a unique index stop the run; the index is not made', async () => {
    @Entity('test.schema.Code', { mode: 'current' })
    class Code {
      @Field('text') id!: string;
      @Field('text') @Unique() value!: string;
    }
    const legacy = MemoryEntityStore.create('legacy').attach();
    await legacy.connect();
    repo(Code, 'codes', 'legacy');
    const col = legacy.collection('codes');
    await col.insert('x1', { id: 'x1', value: 'same', _revision: 1 });
    await col.insert('x2', { id: 'x2', value: 'same', _revision: 1 });
    const error = await entitySchema.apply({ stores: ['legacy'] }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StoreExistsError);
    expect((error as StoreExistsError).params['index']).toBe('ux_codes_value');
    expect(legacy.uniques('codes').size).toBe(0);
    await legacy.close();
  });
});

describe('[17.4] list paths', () => {
  afterEach(() => {
    entitySchema.$testReset();
  });

  it('[17.4.1] every record collection gets a list index per path of useListPaths, once', () => {
    entitySchema.useListPaths('test.acl', ['_auth.allowTokens', '_auth.denyTokens']);
    entitySchema.useListPaths('test.other', ['_auth.allowTokens']);
    const plan = entitySchema.plan();
    expect(planned(plan, 'archive', 'notes')?.indexes).toEqual([
      { name: 'ix_notes_trash_id', fields: ['_trashId'] },
      { name: 'ix_notes_auth_allow_tokens', fields: ['_auth.allowTokens'], isList: true },
      { name: 'ix_notes_auth_deny_tokens', fields: ['_auth.denyTokens'], isList: true },
    ]);
    expect(planned(plan, 'main', 'trashes')?.indexes.some((i) => i.isList === true)).toBe(false);
    expect(entitySchema.format(plan)).toMatch(
      /\n {4}ix_notes_auth_allow_tokens +list \(_auth\.allowTokens\)\n/,
    );
  });

  it('[17.4.2] an owner adds its paths once; a path is a record path', () => {
    entitySchema.useListPaths('test.acl', ['_auth.lineage']);
    expect(() => {
      entitySchema.useListPaths('test.acl', ['_auth.lineage']);
    }).toThrow(/list paths of test.acl are set already/);
    expect(() => {
      entitySchema.useListPaths('test.bad', ['a b']);
    }).toThrow(DeveloperError);
  });

  it('[17.4.3] apply makes the list indexes; a list index takes one field, no unique, no where', async () => {
    entitySchema.useListPaths('test.acl', ['_auth.allowTokens']);
    await entitySchema.apply({ stores: ['archive'] });
    const col = archive.collection('notes');
    for (const index of [
      { name: 'ix_bad', fields: ['a', 'b'], isList: true },
      { name: 'ix_bad', fields: ['a'], isList: true, unique: true },
      { name: 'ix_bad', fields: ['a'], isList: true, where: [{ path: 'b', op: 'null' as const }] },
    ]) {
      await expect(col.ensureIndex(index)).rejects.toThrow(/list index ix_bad of notes/);
    }
  });
});
