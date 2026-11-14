import { afterEach, describe, expect, it } from 'vitest';
import { entityStores, StoreExistsError } from '@leyyo/entity';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { PostgresEntityStore } from '@leyyo/entity-postgres';
import {
  SqlDatabaseError,
  SqlDuplicateError,
  SqlIntegrityError,
  sqls,
  type SqlServerOptions,
} from '@leyyo/sql';
import { SqlPostgres } from '@leyyo/sql-postgres';
import { sqlSetupSuite } from '../../../test/sql-setup.ts';

// Runs against a real server when SQL_POSTGRES_HOST is set, with the other SQL_POSTGRES_* keys of the
// driver's config; skipped otherwise. Each run creates a schema of its own and drops it at the end.
const env = process.env;
const isSet = env['SQL_POSTGRES_HOST'] !== undefined;

/** The options of the server, from the SQL_POSTGRES_* keys of the driver's config. */
const server = (): SqlServerOptions => ({
  host: env['SQL_POSTGRES_HOST'] ?? '',
  port: env['SQL_POSTGRES_PORT'] === undefined ? undefined : Number(env['SQL_POSTGRES_PORT']),
  database: env['SQL_POSTGRES_DATABASE'] ?? '',
  user: env['SQL_POSTGRES_USER'] ?? '',
  password: env['SQL_POSTGRES_PASSWORD'],
});

const create: EntityStoreSuiteFactory = async (name) => {
  const prefix = name.replaceAll('_', '-');
  const database = SqlPostgres.create(`${prefix}-db`).configure(server()).attach();
  await database.connect();
  await database.execute(`CREATE SCHEMA ${name}`);
  const store = PostgresEntityStore.create(prefix).database(database).schema(name).attach();
  await store.connect();
  const collection = store.collection(name);
  await collection.ensureCollection();
  return {
    collection,
    dispose: async () => {
      await database.execute(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
      await database.close();
    },
  };
};

describe.skipIf(!isSet)('[2] postgres', () => {
  entityStoreSuite(2, create);
  entityStoreUniqueSuite(2, 5, create);
});

sqlSetupSuite({
  role: 'postgres',
  create: (name) => PostgresEntityStore.create(name),
  tables: ['"items"', '"docs"."x"'],
  hasUniqueIndexes: true,
  resetDatabases: () => {
    sqls.$testReset();
  },
});

describe('[3.2] error mapping', () => {
  afterEach(() => {
    entityStores.$testReset();
    sqls.$testReset();
  });

  it('[3.2.1] only a duplicate is StoreExistsError; a failed integrity rule passes through as it is', () => {
    const store = PostgresEntityStore.create('mapped').attach();
    const params = { collection: 'items', key: 'a' };
    const taken = store.mapError(
      new SqlDuplicateError({ database: 'db', op: 'execute', constraint: 'ux_items_email' }),
      params,
    );
    expect(taken).toBeInstanceOf(StoreExistsError);
    expect((taken as StoreExistsError).params).toMatchObject({
      store: 'mapped',
      index: 'ux_items_email',
    });
    // The primary key names no index.
    const key = store.mapError(
      new SqlDuplicateError({ database: 'db', op: 'execute', constraint: 'items_pkey' }),
      params,
    );
    expect(key).toBeInstanceOf(StoreExistsError);
    expect((key as StoreExistsError).params).not.toHaveProperty('index');
    // A foreign key, check or not-null failure is no clash with another record.
    const integrity = new SqlIntegrityError({
      database: 'db',
      op: 'execute',
      constraint: 'fk_items_owner',
    });
    expect(store.mapError(integrity, params)).toBe(integrity);
  });
});

describe.skipIf(!isSet)('[4.1] transactions on a server', () => {
  afterEach(async () => {
    await sqls.get('tx-db').close();
    entityStores.$testReset();
    sqls.$testReset();
  });

  const open = async (): Promise<PostgresEntityStore> => {
    const database = SqlPostgres.create('tx-db').configure(server()).attach();
    await database.connect();
    const store = PostgresEntityStore.create('tx').database(database).attach();
    await store.connect();
    return store;
  };

  it('[4.1.1] a COMMIT that the server answers with ROLLBACK is an error, never a success', async () => {
    const store = await open();
    const error = await store
      .inTransaction(async (session) => {
        // The failed statement aborts the transaction; the work catches it and goes on.
        await session.run('SELECT 1 / 0').catch(() => undefined);
        return 'done';
      })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(SqlDatabaseError);
  });

  it('[4.1.2] the errors of the work come out as they were thrown; those of the database mapped', async () => {
    const store = await open();
    const own = new TypeError('own');
    await expect(store.transact({ op: 'test' }, () => Promise.reject(own))).rejects.toBe(own);
    await expect(
      store.transact({ op: 'test' }, (session) => session.run('SELECT * FROM no_such_table')),
    ).rejects.not.toBeInstanceOf(TypeError);
  });
});
