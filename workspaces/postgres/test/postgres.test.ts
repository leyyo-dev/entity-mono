import { afterEach, describe, expect, it } from 'vitest';
import { container, DeveloperError, token } from '@leyyo/core';
import { entityStores } from '@leyyo/entity';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { PostgresEntityStore } from '@leyyo/entity-postgres';
import { sqls } from '@leyyo/sql';
import { PostgresDatabase } from '@leyyo/sql-postgres';

// Runs against a real server when POSTGRES_URL is set (`postgres://user:password@host:5432/db`);
// skipped otherwise. Each run creates a schema of its own and drops it at the end.
const url = process.env['POSTGRES_URL'];

const create: EntityStoreSuiteFactory = async (name) => {
  const { hostname, port, pathname, username, password } = new URL(url ?? '');
  const prefix = name.replaceAll('_', '-');
  const database = PostgresDatabase.create(`${prefix}-db`)
    .sql({
      host: hostname,
      port: Number(port || '5432'),
      database: pathname.slice(1),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
    })
    .attach();
  await database.connect();
  await database.execute(`CREATE SCHEMA ${name}`);
  const store = PostgresEntityStore.create(prefix).database(database).schema(name).attach();
  await store.connect();
  const collection = store.collection(name);
  await collection.ensureTable();
  return {
    collection,
    dispose: async () => {
      await database.execute(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
      await database.close();
    },
  };
};

describe.skipIf(url === undefined)('[2] postgres', () => {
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
    const key = token<PostgresDatabase>('test.entity.postgres.NotADatabase');
    container.provide(key, { useValue: {} as PostgresDatabase });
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
