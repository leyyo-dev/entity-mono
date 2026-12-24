import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  connections,
  developerWarnings,
  type DeveloperWarning,
  Field,
  Injectable,
  Logger,
  OnBootstrap,
  tasks,
  testResets,
  type DeveloperError,
  type HookCall,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { Entity, entitySchema, EntitySchemaHost, repositories } from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { recordStores, RecordStoreHost } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { SqliteRecordStore } from '@leyyo/record-sqlite';
import { SqlSqlite } from '@leyyo/sql-sqlite';

// The rooms and the bookings of a clinic: the rooms in the store of the start, the bookings in an
// archive store a later hook attaches, the visits in a repository made while the clinic runs.
@Entity('test.schemahost.Room', { mode: 'current' })
class Room {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.schemahost.Booking', { mode: 'current' })
class Booking {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.schemahost.Invoice', { mode: 'current' })
class Invoice {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.schemahost.Visit', { mode: 'current' })
class Visit {
  @Field('leyyo.core.PlainText')
  id!: string;
}

/** A hook call of a stage, as the lifecycle gives it. */
const callOf = (stage: HookCall['stage']): HookCall => ({
  stage,
  signal: new AbortController().signal,
  timeoutMs: 60_000,
});

/** Attaches and opens a SQLite database in memory as a record store. */
async function openStore(name: string): Promise<SqlSqlite> {
  const database = SqlSqlite.create(`schema-host-${name}`).configure({ file: ':memory:' }).attach();
  await database.connect();
  await SqliteRecordStore.create(name).database(database).attach().connect();
  return database;
}

/** Attaches a SQLite database in memory as a record store and opens neither the store. */
async function attachStore(name: string): Promise<SqlSqlite> {
  const database = SqlSqlite.create(`schema-late-${name}`).configure({ file: ':memory:' }).attach();
  await database.connect();
  SqliteRecordStore.create(name).database(database).attach();
  return database;
}

/** Whether the collection exists in its store. */
async function hasCollection(store: string, collection: string): Promise<boolean> {
  return (await recordStores.get(store).collection(collection).inspect())?.hasCollection === true;
}

afterEach(() => {
  vi.restoreAllMocks();
  config.$testReset();
});

/** Whether the host made the schema, with these environment values. */
async function appliedWith(values: Record<string, string>): Promise<boolean> {
  config.$testReset();
  config.load({ sources: [testTool.source(values, 'env')] });
  const apply = vi.spyOn(entitySchema, 'apply').mockResolvedValue([]);
  await new EntitySchemaHost().apply();
  const isCalled = apply.mock.calls.length > 0;
  apply.mockRestore();
  return isCalled;
}

describe('the schema at start', () => {
  test('[entity-t559] is made in development and test, not in staging and production, unless ENTITY_SCHEMA_ON_START says', async () => {
    assert.equal(await appliedWith({ DEPLOY_ENV: 'development' }), true);
    assert.equal(await appliedWith({ DEPLOY_ENV: 'test' }), true);
    assert.equal(await appliedWith({ DEPLOY_ENV: 'staging' }), false);
    assert.equal(await appliedWith({ DEPLOY_ENV: 'production' }), false);
    assert.equal(
      await appliedWith({ DEPLOY_ENV: 'production', ENTITY_SCHEMA_ON_START: 'true' }),
      true,
    );
    assert.equal(
      await appliedWith({ DEPLOY_ENV: 'development', ENTITY_SCHEMA_ON_START: 'false' }),
      false,
    );
  });

  test('[entity-t1087] a record store attached after the bootstrap hook gets its schema in the late pass, a missing one stops the start at verify, and what comes while the application runs is warned of', async () => {
    config.$testReset();
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'test' }, 'env')] });
    const databases = [await openStore('main')];
    await CacheMemory.create('main').configure({ prefix: 'schema-host' }).attach().connect();
    const warn = vi.spyOn(developerWarnings, 'warn');
    const host = new EntitySchemaHost();
    try {
      repoOf(Room, { collection: 'rooms', ids: 'given' });
      const bookings = repoOf(Booking, { collection: 'bookings', store: 'archive', ids: 'given' });
      // Bootstrap: the store of the bookings is not attached yet; the pass leaves them out.
      await host.apply();
      assert.equal(await hasCollection('main', 'rooms'), true);
      // A later hook attaches the archive; the pass at ready makes its schema, and only that.
      databases.push(await openStore('archive'));
      assert.equal(await hasCollection('archive', 'bookings'), false);
      const ensured = vi.spyOn(entitySchema, 'apply');
      await host.applyLate(callOf('ready'));
      assert.equal(await hasCollection('archive', 'bookings'), true);
      const late = (await ensured.mock.results[0]?.value) as { collection: string }[];
      assert.deepEqual(
        late.map((c) => c.collection),
        ['bookings'],
      );
      ensured.mockRestore();
      await bookings.insert({ id: 'b1' });
      // A repository whose store nothing attached stops the start at verify.
      repoOf(Visit, { collection: 'lost_visits', store: 'nowhere', ids: 'given' });
      const refused = await testTool.rejectionOf(host.applyLate(callOf('verify')));
      assert.equal((refused as DeveloperError).code, 'leyyo.record.store.not-found');
      repositories.$testReset();
      repoOf(Room, { collection: 'rooms', ids: 'given' });
      // The last pass: nothing new, and the start has ended.
      await host.applyLate(callOf('verify'));
      assert.equal(entitySchema.isStarting, false);
      assert.equal(warn.mock.calls.length, 0);
      // While the application runs: a repository made now has no collection and is warned of once.
      const visits = repoOf(Visit, { collection: 'visits', ids: 'given' });
      assert.equal(await visits.find('v1').catch(() => undefined), undefined);
      await visits.find('v2').catch(() => undefined);
      const keys = warn.mock.calls.map((c) => c[0]);
      assert.deepEqual(keys, ['leyyo.entity.schema.late.source']);
      testMatch.like(warn.mock.calls[0]?.[2], {
        entity: 'test.schemahost.Visit',
        store: 'main',
        driver: 'sqlite',
        collection: 'visits',
      });
      // What its fix says: the schema of the late one, made by hand.
      await entitySchema.apply({ stores: ['main'], onlyNew: true });
      assert.equal(await hasCollection('main', 'visits'), true);
    } finally {
      entitySchema.$testReset();
      repositories.$testReset();
      await cache.find('main')?.close();
      cache.$testReset();
      for (const database of databases) {
        await database.close();
      }
      recordStores.$testReset();
    }
  });

  test('[entity-t1096] the warning about a repository made while the application runs is logged with its key, and the call that met it goes on', async () => {
    config.$testReset();
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'test' }, 'env')] });
    const store = MemoryRecordStore.create('main').attach();
    await CacheMemory.create('main').configure({ prefix: 'schema-late' }).attach().connect();
    developerWarnings.$testReset();
    const lines = vi.fn();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      lines,
    );
    const host = new EntitySchemaHost();
    try {
      repoOf(Room, { collection: 'rooms', ids: 'given' });
      await host.apply();
      await host.applyLate(callOf('ready'));
      await host.applyLate(callOf('verify'));
      const visits = repoOf(Visit, { collection: 'visits', ids: 'given' });
      await visits.insert({ id: 'v1' });
      assert.equal((await visits.find('v1'))?.['id'], 'v1');
      const logged = lines.mock.calls
        .filter(([message]) => message === 'developer warning')
        .map(([, warning]) => warning as DeveloperWarning);
      assert.deepEqual(
        logged.map((w) => w.key),
        ['leyyo.entity.schema.late.source'],
      );
      assert.equal(logged[0]?.params['collection'], 'visits');
    } finally {
      entitySchema.$testReset();
      repositories.$testReset();
      developerWarnings.$testReset();
      await cache.find('main')?.close();
      cache.$testReset();
      await store.close();
      recordStores.$testReset();
      vi.restoreAllMocks();
    }
  });

  test('[entity-t1088] a record store nobody connects, attached after the record host opened the stores, is opened by the record host and gets its schema in the late pass; a pass that comes before the open ended waits for it', async () => {
    config.$testReset();
    config.load({
      sources: [testTool.source({ DEPLOY_ENV: 'test', CONNECTIONS_START_TRIES: '1' }, 'env')],
    });
    const databases = [await attachStore('main')];
    await CacheMemory.create('main').configure({ prefix: 'schema-host' }).attach().connect();
    const records = new RecordStoreHost();
    const host = new EntitySchemaHost();
    try {
      repoOf(Room, { collection: 'rooms', ids: 'given' });
      const bookings = repoOf(Booking, { collection: 'bookings', store: 'archive', ids: 'given' });
      const invoices = repoOf(Invoice, { collection: 'invoices', store: 'ledger', ids: 'given' });
      // Bootstrap, in the order of the lifecycle: the stores open, then the schema is made.
      await records.connect();
      await host.apply();
      assert.equal(await hasCollection('main', 'rooms'), true);
      // A later hook only attaches the archive: the record host opens it, the pass at ready
      // (after the record host's) makes its schema.
      databases.push(await attachStore('archive'));
      await records.connectLate(callOf('ready'));
      assert.equal(recordStores.get('archive').isConnected, true);
      await host.applyLate(callOf('ready'));
      assert.equal(await hasCollection('archive', 'bookings'), true);
      await bookings.insert({ id: 'b1' });
      assert.equal((await bookings.get('b1'))['id'], 'b1');
      // A ready hook attaches the ledger; the last pass runs before anyone waited for its open.
      databases.push(await attachStore('ledger'));
      await host.applyLate(callOf('verify'));
      assert.equal(recordStores.get('ledger').isConnected, true);
      assert.equal(await hasCollection('ledger', 'invoices'), true);
      await records.connectLate(callOf('verify'));
      await invoices.insert({ id: 'i1' });
      assert.equal(entitySchema.isStarting, false);
    } finally {
      await records.close();
      entitySchema.$testReset();
      repositories.$testReset();
      await cache.find('main')?.close();
      cache.$testReset();
      for (const database of databases) {
        await database.close();
      }
      recordStores.$testReset();
      connections.$testReset();
      await testResets.$testRun();
    }
  });

  test('[entity-t1102] in a run of entity.schema a record store a later bootstrap hook attaches gets its schema from the task, which prints both; a store nobody attaches fails the task', async () => {
    config.$testReset();
    config.load({
      sources: [testTool.source({ DEPLOY_ENV: 'production', CONNECTIONS_START_TRIES: '1' }, 'env')],
    });
    const databases = [await attachStore('main')];
    const names = ['archive'];
    @Injectable()
    class LateHost {
      @OnBootstrap({ after: [EntitySchemaHost] })
      async attach(): Promise<void> {
        for (const name of names) {
          databases.push(await attachStore(name));
        }
      }
    }
    const run = async (): Promise<string> => {
      const written = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      tasks.$testRequest('entity.schema', []);
      try {
        await testTool.lifecycle([RecordStoreHost, EntitySchemaHost, LateHost]).start();
        return written.mock.calls.map((c) => String(c[0])).join('');
      } finally {
        written.mockRestore();
      }
    };
    try {
      repoOf(Room, { collection: 'rooms', ids: 'given' });
      repoOf(Booking, { collection: 'bookings', store: 'archive', ids: 'given' });
      const out = await run();
      assert.ok(out.includes('collection rooms'), out);
      assert.ok(out.includes('collection bookings'), out);
      // The task closed the stores as it ended.
      await Promise.all(recordStores.list().map((r) => r.connect()));
      assert.equal(await hasCollection('main', 'rooms'), true);
      assert.equal(await hasCollection('archive', 'bookings'), true);

      // The ledger is attached by nobody.
      names.length = 0;
      repoOf(Invoice, { collection: 'invoices', store: 'ledger', ids: 'given' });
      await assert.rejects(run(), (e) =>
        JSON.stringify(e).includes('leyyo.record.store.not-found'),
      );
    } finally {
      tasks.$testReset();
      entitySchema.$testReset();
      repositories.$testReset();
      for (const database of databases) {
        await database.close();
      }
      recordStores.$testReset();
      connections.$testReset();
      await testResets.$testRun();
    }
  });
});
