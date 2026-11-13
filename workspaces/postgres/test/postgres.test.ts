import { afterEach, describe, expect, it } from 'vitest';
import { container, DeveloperError, token } from '@leyyo/core';
import { entityStores } from '@leyyo/entity';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { PostgresEntityStore } from '@leyyo/entity-postgres';
import { sqls, type SqlServerOptions } from '@leyyo/sql';
import { SqlPostgres } from '@leyyo/sql-postgres';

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

const codeOf = async (call: () => Promise<unknown>): Promise<unknown> =>
  call().then(
    () => undefined,
    (e: unknown) => (e as DeveloperError).code,
  );

describe('[3.1] setup without a server', () => {
  afterEach(() => {
    entityStores.$testReset();
    sqls.$testReset();
  });

  it('[3.1.1] the database is not there before connecting', () => {
    const store = PostgresEntityStore.create('early').attach();
    expect(store.isConnected).toBe(false);
    expect(() => store.native).toThrow(DeveloperError);
    expect(store.collection('items').table).toBe('"items"');
    expect(store.capabilities).toEqual({ hasUniqueIndexes: true, hasTransactions: true });
  });

  it('[3.1.2] a missing name or a token of something else is a developer error', async () => {
    expect(
      await codeOf(() => PostgresEntityStore.create('none').database('missing').attach().connect()),
    ).toBe('leyyo.sql.not-found');
    const key = token<SqlPostgres>('test.entity.postgres.NotADatabase');
    container.provide(key, { useValue: {} as SqlPostgres });
    expect(
      await codeOf(() => PostgresEntityStore.create('wrong').database(key).attach().connect()),
    ).toBe('leyyo.entity.sql.wrong-database');
  });

  it('[3.1.3] a schema is an identifier', () => {
    expect(() => PostgresEntityStore.create('bad').schema('a-b').attach()).toThrow(DeveloperError);
    expect(PostgresEntityStore.create('own').schema('docs').attach().collection('x').table).toBe(
      '"docs"."x"',
    );
  });
});
