import { afterEach, describe, expect, it } from 'vitest';
import { container, DeveloperError, token } from '@leyyo/core';
import { entityStores } from '@leyyo/entity';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { MssqlEntityStore } from '@leyyo/entity-mssql';
import { sqls, type SqlServerOptions } from '@leyyo/sql';
import { SqlMssql } from '@leyyo/sql-mssql';

// Runs against a real server when SQL_MSSQL_HOST is set, with the other SQL_MSSQL_* keys of the
// driver's config (SQL Server 2025 or Azure SQL); skipped otherwise. Each run creates a schema of
// its own and drops it at the end.
const env = process.env;
const isSet = env['SQL_MSSQL_HOST'] !== undefined;

/** The options of the server, from the SQL_MSSQL_* keys of the driver's config. */
const server = (): SqlServerOptions => ({
  host: env['SQL_MSSQL_HOST'] ?? '',
  port: env['SQL_MSSQL_PORT'] === undefined ? undefined : Number(env['SQL_MSSQL_PORT']),
  database: env['SQL_MSSQL_DATABASE'] ?? '',
  user: env['SQL_MSSQL_USER'] ?? '',
  password: env['SQL_MSSQL_PASSWORD'],
});

const create: EntityStoreSuiteFactory = async (name) => {
  const prefix = name.replaceAll('_', '-');
  const database = SqlMssql.create(`${prefix}-db`)
    .configure(server())
    .native({ options: { trustServerCertificate: true } })
    .attach();
  await database.connect();
  await database.execute(`CREATE SCHEMA ${name}`);
  const store = MssqlEntityStore.create(prefix).database(database).schema(name).attach();
  await store.connect();
  const collection = store.collection(name);
  await collection.ensureCollection();
  return {
    collection,
    dispose: async () => {
      const { rows } = await database.execute<{ name: string }>(
        `SELECT name FROM sys.tables WHERE schema_id = SCHEMA_ID('${name}')`,
      );
      for (const row of rows) {
        await database.execute(`DROP TABLE [${name}].[${row.name}]`);
      }
      await database.execute(`DROP SCHEMA [${name}]`);
      await database.close();
    },
  };
};

describe.skipIf(!isSet)('[2] mssql', () => {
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
    const store = MssqlEntityStore.create('early').attach();
    expect(store.isConnected).toBe(false);
    expect(() => store.native).toThrow(DeveloperError);
    expect(store.collection('items').table).toBe('[items]');
    expect(store.capabilities).toEqual({ hasUniqueIndexes: false, hasTransactions: true });
  });

  it('[3.1.2] a missing name or a token of something else is a developer error', async () => {
    expect(
      await codeOf(() => MssqlEntityStore.create('none').database('missing').attach().connect()),
    ).toBe('leyyo.sql.not-found');
    const key = token<SqlMssql>('test.entity.mssql.NotADatabase');
    container.provide(key, { useValue: {} as SqlMssql });
    expect(
      await codeOf(() => MssqlEntityStore.create('wrong').database(key).attach().connect()),
    ).toBe('leyyo.entity.sql.wrong-database');
  });

  it('[3.1.3] a schema is an identifier', () => {
    expect(() => MssqlEntityStore.create('bad').schema('a-b').attach()).toThrow(DeveloperError);
    expect(MssqlEntityStore.create('own').schema('docs').attach().collection('x').table).toBe(
      '[docs].[x]',
    );
  });
});
