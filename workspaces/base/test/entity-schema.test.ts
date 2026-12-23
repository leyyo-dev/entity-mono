import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  DeveloperError,
  Field,
  Injectable,
  type Lifecycle,
  OnReady,
  schemaSteps,
  tasks,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import type { Repo } from '@leyyo/entity';
import {
  Entity,
  entityContext,
  entitySchema,
  EntitySourceHost,
  Filterable,
  I18n,
  lookupSources,
  Relation,
  type RemoteLookupSource,
  repositories,
  Sortable,
  Unique,
  UniqueConflictError,
  type EntitySchemaCollection,
} from '@leyyo/entity';
import { recordStores, RecordStoreHost, StoreExistsError } from '@leyyo/record';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';

@Entity('test.schema.Country', { mode: 'current', softDelete: false })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  name!: string;
}

@Entity('test.schema.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  code!: string;
  @Relation(() => Country, { mode: 'current' })
  @Filterable()
  country!: unknown;
  @Field('unknown')
  @I18n()
  @Filterable()
  title!: unknown;
}

@Entity('test.schema.Product', { isolation: ['tenant'], mode: 'historical' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique({ with: ['brand'] })
  sku!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  @Sortable()
  name!: string;
  @Relation(() => Brand, { mode: 'current' })
  brand!: unknown;
}

@Entity('test.schema.Gadget', { mode: 'current', softDelete: false })
class Gadget {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  someRatherLongFieldNameForTheIndex!: string;
}

@Entity('test.schema.Note', { mode: 'current' })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  title!: string;
}

const repo = (cls: abstract new () => unknown, collection: string, store?: string): Repo =>
  repoOf(cls, { collection, ...(store === undefined ? {} : { store }) });

const LONG = 'gadgets_with_a_rather_long_collection_name';
let main: MemoryRecordStore;
let archive: MemoryRecordStore;
let brands: Repo;
let notes: Repo;

/** The planned collection of a store. */
const planned = (
  plan: readonly EntitySchemaCollection[],
  store: string,
  collection: string,
): EntitySchemaCollection | undefined =>
  plan.find((c) => c.store === store && c.collection === collection);

/** A lifecycle that opens the record stores, for a run of the task. */
const lifecycle = (): Lifecycle => testTool.lifecycle([RecordStoreHost]);

beforeAll(async () => {
  main = MemoryRecordStore.create().attach();
  archive = MemoryRecordStore.create('archive').uniqueIndexes(false).attach();
  await main.connect();
  await archive.connect();
  entityContext.use({ user: () => 'u1', isolation: { tenant: () => 't1' } });
  // An application that sends events: a relay on the outbox of each store (EntityOutbox.attach()
  // says so); without one, and without a writer of events, no outbox is planned (entity-t1042).
  entitySchema.useOutbox('main', 'outbox');
  entitySchema.useOutbox('archive', 'outbox');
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
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  entitySchema.$testReset();
});

describe('the plan', () => {
  test('[entity-t140] groups the collections per store, shared ones once, in the order of the repositories', () => {
    const plan = entitySchema.plan();
    testMatch.same(
      plan.map((c) => `${c.store}/${c.collection}`),
      [
        'main/countries',
        'main/outbox',
        'main/brands',
        'main/trashes',
        'main/products',
        `main/${LONG}`,
        'archive/notes',
        'archive/trashes',
        'archive/outbox',
      ],
    );
    testMatch.same(planned(plan, 'main', 'trashes'), {
      store: 'main',
      tech: 'memory',
      collection: 'trashes',
      entities: ['test.schema.Brand', 'test.schema.Product'],
      indexes: [{ name: 'ix_trashes_entity_created_at', fields: ['entity', 'createdAt'] }],
    });
    assert.equal(planned(plan, 'main', 'outbox')?.entities.length, 4);
    testMatch.same(planned(plan, 'main', 'outbox')?.indexes, [
      { name: 'ix_outbox_created_at_revision_seq', fields: ['createdAt', 'revision', 'seq'] },
      { name: 'ix_outbox_key_revision_seq', fields: ['key', 'revision', 'seq'] },
    ]);
  });

  test('[entity-t141] a record collection gets unique, filter, related id and trash indexes, isolation first', () => {
    const plan = entitySchema.plan();
    testMatch.same(planned(plan, 'main', 'brands')?.indexes, [
      {
        name: 'ux_brands_tenant_id_code',
        fields: ['tenant.id', 'code'],
        unique: true,
        where: [{ path: '_trashId', op: 'undefined' }],
      },
      { name: 'ix_brands_tenant_id_country_id', fields: ['tenant.id', 'country.id'] },
      { name: 'ix_brands_country_id', fields: ['country.id'] },
      { name: 'ix_brands_trash_id', fields: ['_trashId'] },
      {
        name: 'ix_brands_tenant_id_updated_at_id',
        fields: ['tenant.id', 'updatedAt', 'id'],
        where: [{ path: '_trashId', op: 'not-undefined' }],
      },
    ]);
    testMatch.same(planned(plan, 'main', 'products')?.indexes, [
      {
        name: 'ux_products_tenant_id_sku_brand_id',
        fields: ['tenant.id', 'sku', 'brand.id'],
        unique: true,
        where: [{ path: '_trashId', op: 'undefined' }],
      },
      { name: 'ix_products_tenant_id_name', fields: ['tenant.id', 'name'] },
      { name: 'ix_products_brand_id', fields: ['brand.id'] },
      { name: 'ix_products_trash_id', fields: ['_trashId'] },
      {
        name: 'ix_products_tenant_id_updated_at_id',
        fields: ['tenant.id', 'updatedAt', 'id'],
        where: [{ path: '_trashId', op: 'not-undefined' }],
      },
    ]);
    testMatch.same(planned(plan, 'main', 'countries')?.indexes, [
      { name: 'ix_countries_name', fields: ['name'] },
    ]);
  });

  test('[entity-t142] a store without unique indexes gets none; the repository keeps key documents', () => {
    const plan = entitySchema.plan();
    testMatch.same(planned(plan, 'archive', 'notes')?.indexes, [
      { name: 'ix_notes_trash_id', fields: ['_trashId'] },
      {
        name: 'ix_notes_updated_at_id',
        fields: ['updatedAt', 'id'],
        where: [{ path: '_trashId', op: 'not-undefined' }],
      },
    ]);
    testMatch.same(entitySchema.uniques(notes), [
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

  test('[entity-t143] a long name is cut and ends with a hash, the same every time', () => {
    const name = planned(entitySchema.plan(), 'main', LONG)?.indexes[0]?.name ?? '';
    assert.equal(name.length, 63);
    assert.match(name, /^ix_gadgets_with_a_rather_long_collection_name_some_rat_[0-9a-f]{8}$/);
    assert.equal(planned(entitySchema.plan(), 'main', LONG)?.indexes[0]?.name, name);
  });

  test('[entity-t144] stores limit the plan', () => {
    testMatch.same(
      entitySchema.plan({ stores: ['archive'] }).map((c) => c.collection),
      ['notes', 'trashes', 'outbox'],
    );
    testMatch.same(entitySchema.plan({ stores: ['none'] }), []);
  });

  test('[entity-t145] reads as lines per store, collection and index', () => {
    const text = entitySchema.format(entitySchema.plan({ stores: ['main'] }));
    assert.ok(text.includes('store main (memory)\n'));
    assert.ok(text.includes('  collection trashes  [test.schema.Brand, test.schema.Product]\n'));
    assert.match(
      text,
      /\n {4}ux_brands_tenant_id_code +unique \(tenant\.id, code\) where _trashId undefined\n/,
    );
    assert.match(text, /\n {4}ix_brands_trash_id +\(_trashId\)\n/);
    assert.ok(!text.includes('archive'));
    assert.equal(entitySchema.format([]), 'No collections: no repository is declared.\n');
  });
});

describe('the task', () => {
  test('[entity-t146] --dry-run prints the plan after the bootstrap stage and changes nothing', async () => {
    const written = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    tasks.$testRequest('entity.schema', ['--dry-run']);
    const run = lifecycle();
    await run.start();
    assert.equal(run.state, 'shutdown');
    const out = written.mock.calls.map((c) => String(c[0])).join('');
    assert.ok(out.includes('entity.schema --dry-run: nothing changed\n'));
    assert.ok(out.includes('store archive (memory)\n'));
    assert.ok(out.includes('ux_products_tenant_id_sku_brand_id'));
    assert.equal(main.native.has('brands'), false);
    assert.equal(main.uniques('brands').size, 0);
    assert.equal(main.isConnected, false);
  });

  test('[entity-t147] a run creates the collections and indexes of the stores given, again without harm', async () => {
    const written = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    tasks.$testRequest('entity.schema', ['--store', 'main']);
    await lifecycle().start();
    tasks.$testRequest('entity.schema', ['--store=main']);
    await lifecycle().start();
    const out = written.mock.calls.map((c) => String(c[0])).join('');
    assert.ok(out.includes('entity.schema: ensured\n'));
    assert.ok(!out.includes('archive'));
    testMatch.same(
      [...main.native.keys()],
      testMatch.someOf(['countries', 'outbox', 'brands', 'trashes', 'products', LONG]),
    );
    testMatch.same([...main.uniques('brands').keys()], ['ux_brands_tenant_id_code']);
    assert.equal(archive.native.has('notes'), false);
  });

  test('[entity-t563] a step the store fails is tried again; a developer error is thrown at once', async () => {
    if (!main.isConnected) {
      await main.connect();
    }
    const proto = Object.getPrototypeOf(main.collection('countries')) as {
      ensureIndex: (...args: unknown[]) => Promise<void>;
    };
    // A server still settling a new scope answers wrongly once (Couchbase's bucket_not_found).
    const ensure = vi
      .spyOn(proto, 'ensureIndex')
      .mockRejectedValueOnce(new Error('bucket not found'));
    const plan = await entitySchema.apply({ stores: ['main'] });
    assert.ok(plan.length > 0);
    assert.ok(ensure.mock.calls.length > plan.reduce((n, c) => n + c.indexes.length, 0));
    ensure.mockRejectedValueOnce(new DeveloperError('test.schema.broken', 'broken'));
    await assert.rejects(entitySchema.apply({ stores: ['main'] }), DeveloperError);
  });

  test('[entity-t580] the entities are the step entity of core.schema, with the plan of entity.schema', async () => {
    const step = schemaSteps.list().find((s) => s.name === 'entity');
    assert.ok(step);
    const lines = await step.plan();
    testMatch.same(
      lines,
      entitySchema
        .format(entitySchema.plan())
        .split('\n')
        .filter((l) => l !== ''),
    );
  });

  test('[entity-t148] an unknown argument fails the run with a developer error', async () => {
    tasks.$testRequest('entity.schema', ['--force']);
    const error = await testTool.rejectionOf(lifecycle().start());
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.entity.schema.invalid-argument');
    tasks.$testRequest('entity.schema', ['--store']);
    assert.equal(
      ((await testTool.rejectionOf(lifecycle().start())) as DeveloperError).code,
      'leyyo.entity.schema.invalid-argument',
    );
  });
});

describe('apply', () => {
  beforeAll(async () => {
    await main.connect();
    await archive.connect();
  });

  test('[entity-t149] the unique index keeps the values, with no key documents; the other store keeps them with key documents', async () => {
    const applied = await entitySchema.apply();
    testMatch.same(applied, entitySchema.plan());
    assert.equal(archive.native.has('notes'), true);
    await brands.insert({ code: 'B1' });
    const error = await testTool.rejectionOf(brands.insert({ code: 'B1' }));
    assert.ok(error instanceof UniqueConflictError);
    testMatch.like(error.params, {
      entity: 'test.schema.Brand',
      field: 'code',
    });
    assert.equal(
      [...main.docs('brands').keys()].some((k) => k.startsWith('unique::')),
      false,
    );
    await notes.insert({ title: 'n1' });
    await assert.rejects(notes.insert({ title: 'n1' }), UniqueConflictError);
    assert.ok([...archive.docs('notes').keys()].includes('unique::title::n1'));
  });

  test('[entity-t150] records that already break a unique index stop the run; the index is not made', async () => {
    @Entity('test.schema.Code', { mode: 'current' })
    class Code {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      @Unique()
      value!: string;
    }
    const legacy = MemoryRecordStore.create('legacy').attach();
    await legacy.connect();
    repo(Code, 'codes', 'legacy');
    const col = legacy.collection('codes');
    await col.insert('x1', { id: 'x1', value: 'same', _revision: 1 });
    await col.insert('x2', { id: 'x2', value: 'same', _revision: 1 });
    const error = await testTool.rejectionOf(entitySchema.apply({ stores: ['legacy'] }));
    assert.ok(error instanceof StoreExistsError);
    assert.equal(error.params['index'], 'ux_codes_value');
    assert.equal(legacy.uniques('codes').size, 0);
    await legacy.close();
  });
});

describe('list paths', () => {
  afterEach(() => {
    entitySchema.$testReset();
  });

  test('[entity-t151] every record collection gets a list index per path of useListPaths, once', () => {
    entitySchema.useListPaths('test.acl', ['_auth.allowTokens', '_auth.denyTokens']);
    entitySchema.useListPaths('test.other', ['_auth.allowTokens']);
    const plan = entitySchema.plan();
    testMatch.same(planned(plan, 'archive', 'notes')?.indexes, [
      { name: 'ix_notes_trash_id', fields: ['_trashId'] },
      {
        name: 'ix_notes_updated_at_id',
        fields: ['updatedAt', 'id'],
        where: [{ path: '_trashId', op: 'not-undefined' }],
      },
      { name: 'ix_notes_auth_allow_tokens', fields: ['_auth.allowTokens'], isList: true },
      { name: 'ix_notes_auth_deny_tokens', fields: ['_auth.denyTokens'], isList: true },
    ]);
    assert.equal(
      planned(plan, 'main', 'trashes')?.indexes.some((i) => i.isList === true),
      false,
    );
    assert.match(
      entitySchema.format(plan),
      /\n {4}ix_notes_auth_allow_tokens +list \(_auth\.allowTokens\)\n/,
    );
  });

  test('[entity-t557] every record collection gets an index per path of useInternalPaths, partial on its value', () => {
    entitySchema.useInternalPaths('test.acl', [
      { path: '_auth.moving', when: true },
      '_auth.owner',
    ]);
    const plan = entitySchema.plan();
    testMatch.same(planned(plan, 'archive', 'notes')?.indexes, [
      { name: 'ix_notes_trash_id', fields: ['_trashId'] },
      {
        name: 'ix_notes_updated_at_id',
        fields: ['updatedAt', 'id'],
        where: [{ path: '_trashId', op: 'not-undefined' }],
      },
      {
        name: 'ix_notes_auth_moving',
        fields: ['_auth.moving'],
        where: [{ path: '_auth.moving', op: 'eq', values: [true] }],
      },
      { name: 'ix_notes_auth_owner', fields: ['_auth.owner'] },
    ]);
  });

  test('[entity-t558] internal paths are set once per owner and lie inside an internal field', () => {
    entitySchema.useInternalPaths('test.acl', ['_auth.moving']);
    assert.throws(
      () => {
        entitySchema.useInternalPaths('test.acl', ['_auth.moving']);
      },
      { message: /internal paths of test.acl are set already/ },
    );
    for (const path of ['name', '_revision.x', '_auth']) {
      assert.throws(
        () => {
          entitySchema.useInternalPaths(`test.${path}`, [path]);
        },
        { message: /is not a value inside an internal field/ },
      );
    }
  });

  test('[entity-t152] an owner adds its paths once; a path is a record path', () => {
    entitySchema.useListPaths('test.acl', ['_auth.lineage']);
    assert.throws(
      () => {
        entitySchema.useListPaths('test.acl', ['_auth.lineage']);
      },
      { message: /list paths of test.acl are set already/ },
    );
    assert.throws(() => {
      entitySchema.useListPaths('test.bad', ['a b']);
    }, DeveloperError);
  });

  test('[entity-t153] apply makes the list indexes; a list index takes one field, no unique, no where', async () => {
    entitySchema.useListPaths('test.acl', ['_auth.allowTokens']);
    await entitySchema.apply({ stores: ['archive'] });
    const col = archive.collection('notes');
    for (const index of [
      { name: 'ix_bad', fields: ['a', 'b'], isList: true },
      { name: 'ix_bad', fields: ['a'], isList: true, unique: true },
      { name: 'ix_bad', fields: ['a'], isList: true, where: [{ path: 'b', op: 'null' as const }] },
    ]) {
      await assert.rejects(col.ensureIndex(index), { message: /list index ix_bad of notes/ });
    }
  });
});

describe('the writes of a task', () => {
  test('[entity-t636] a record written by a task of leyyo run names the task as its writer', async () => {
    let written: unknown;
    tasks.define({
      name: 'test.import-countries',
      description: 'Writes a country, for a test',
      run: async () => {
        const countries = repositories.of(Country);
        written = (await countries.insert({ name: 'Türkiye' })).createdBy;
      },
    });
    tasks.$testRequest('test.import-countries');
    await lifecycle().start();
    testMatch.same(written, { user: 'u1', kind: 'task', source: 'test.import-countries' });
  });
});

describe('the sources of the relations at start', () => {
  test('[entity-t639] a relation whose target has no repository or remote fails the start, not the first write', async () => {
    const started = testTool.lifecycle([RecordStoreHost, EntitySourceHost]);
    await started.start();
    await started.stop();

    @Entity('test.schema.Maker', { mode: 'current' })
    class Maker {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    @Entity('test.schema.Cycle', { mode: 'current' })
    class Cycle {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Relation(() => Maker)
      maker!: unknown;
    }
    repo(Cycle, 'cycles');
    const error = await testTool.rejectionOf(
      testTool.lifecycle([RecordStoreHost, EntitySourceHost]).start(),
    );
    testMatch.like(error, { code: 'leyyo.entity.no-lookup-source' });
    repo(Maker, 'makers');
    const again = testTool.lifecycle([RecordStoreHost, EntitySourceHost]);
    await again.start();
    await again.stop();
  });

  test('[entity-t642] a lookup source registered in an @OnReady hook counts; a missing one still fails the start', async () => {
    @Entity('test.schema.Vendor', { mode: 'current' })
    class Vendor {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    @Entity('test.schema.Gear', { mode: 'current' })
    class Gear {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Relation(() => Vendor)
      vendor!: unknown;
    }
    @Entity('test.schema.Ghost', { mode: 'current' })
    class Ghost {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    @Entity('test.schema.Part', { mode: 'current' })
    class Part {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Relation(() => Ghost)
      ghost!: unknown;
    }
    const remote: RemoteLookupSource = {
      lookupsOf: () => Promise.resolve({ items: [] }),
      refsOf: () => Promise.resolve({ items: [] }),
    };
    // The application registers the remote of Vendor in its own ready hook, listed after the
    // check: an @OnReady check would have run before it and failed.
    @Injectable()
    class VendorRemotes {
      @OnReady()
      register(): void {
        if (lookupSources.find('test.schema.Vendor') === undefined) {
          lookupSources.remote(Vendor, remote);
        }
      }
    }
    repo(Gear, 'gears');
    const started = testTool.lifecycle([RecordStoreHost, EntitySourceHost, VendorRemotes]);
    await started.start();
    await started.stop();
    assert.notEqual(lookupSources.find('test.schema.Vendor'), undefined);

    repo(Part, 'parts');
    const error = await testTool.rejectionOf(
      testTool.lifecycle([RecordStoreHost, EntitySourceHost, VendorRemotes]).start(),
    );
    testMatch.like(error, {
      code: 'leyyo.entity.no-lookup-source',
      params: { target: 'test.schema.Ghost' },
    });
    lookupSources.remote(Ghost, remote);
  });
});
