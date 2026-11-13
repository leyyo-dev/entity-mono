import { afterEach, describe, expect, it } from 'vitest';
import { container, DeveloperError, token } from '@leyyo/core';
import { entityStores } from '@leyyo/entity';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { MysqlEntityStore } from '@leyyo/entity-mysql';
import { sqls, type SqlServerOptions } from '@leyyo/sql';
import { SqlMysql } from '@leyyo/sql-mysql';

// Runs against a real server when SQL_MYSQL_HOST is set, with the other SQL_MYSQL_* keys of the
// driver's config (a user that may create databases, e.g. root); skipped otherwise. Each run creates
// a database of its own and drops it at the end.
const env = process.env;
const isSet = env['SQL_MYSQL_HOST'] !== undefined;

/** The options of the server, from the SQL_MYSQL_* keys of the driver's config. */
const server = (): SqlServerOptions => ({
  host: env['SQL_MYSQL_HOST'] ?? '',
  port: env['SQL_MYSQL_PORT'] === undefined ? undefined : Number(env['SQL_MYSQL_PORT']),
  database: env['SQL_MYSQL_DATABASE'] ?? '',
  user: env['SQL_MYSQL_USER'] ?? '',
  password: env['SQL_MYSQL_PASSWORD'],
});

const create: EntityStoreSuiteFactory = async (name) => {
  const prefix = name.replaceAll('_', '-');
  const database = SqlMysql.create(`${prefix}-db`).configure(server()).attach();
  await database.connect();
  await database.execute(`CREATE SCHEMA ${name}`);
  const store = MysqlEntityStore.create(prefix).database(database).schema(name).attach();
  await store.connect();
  const collection = store.collection(name);
  await collection.ensureCollection();
  return {
    collection,
    dispose: async () => {
      await database.execute(`DROP DATABASE IF EXISTS ${name}`);
      await database.close();
    },
  };
};

describe.skipIf(!isSet)('[2] mysql', () => {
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
    const store = MysqlEntityStore.create('early').attach();
    expect(store.isConnected).toBe(false);
    expect(() => store.native).toThrow(DeveloperError);
    expect(store.collection('items').table).toBe('`items`');
    expect(store.capabilities).toEqual({ hasUniqueIndexes: true, hasTransactions: true });
  });

  it('[3.1.2] a missing name or a token of something else is a developer error', async () => {
    expect(
      await codeOf(() => MysqlEntityStore.create('none').database('missing').attach().connect()),
    ).toBe('leyyo.sql.not-found');
    const key = token<SqlMysql>('test.entity.mysql.NotADatabase');
    container.provide(key, { useValue: {} as SqlMysql });
    expect(
      await codeOf(() => MysqlEntityStore.create('wrong').database(key).attach().connect()),
    ).toBe('leyyo.entity.sql.wrong-database');
  });

  it('[3.1.3] a schema is an identifier', () => {
    expect(() => MysqlEntityStore.create('bad').schema('a-b').attach()).toThrow(DeveloperError);
    expect(MysqlEntityStore.create('own').schema('docs').attach().collection('x').table).toBe(
      '`docs`.`x`',
    );
  });
});
