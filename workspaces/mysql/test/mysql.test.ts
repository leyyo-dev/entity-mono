import { afterEach, describe, expect, it } from 'vitest';
import { container, DeveloperError, token } from '@leyyo/core';
import { entityStores } from '@leyyo/entity';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { MysqlEntityStore } from '@leyyo/entity-mysql';
import { sqls } from '@leyyo/sql';
import { MysqlDatabase } from '@leyyo/sql-mysql';

// Runs against a real server when MYSQL_URL is set (`mysql://user:password@host:3306/db`);
// skipped otherwise. Each run creates a database of its own and drops it at the end.
const url = process.env['MYSQL_URL'];

const create: EntityStoreSuiteFactory = async (name) => {
  const { hostname, port, pathname, username, password } = new URL(url ?? '');
  const prefix = name.replaceAll('_', '-');
  const database = MysqlDatabase.create(`${prefix}-db`)
    .sql({
      host: hostname,
      port: Number(port || '3306'),
      database: pathname.slice(1),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
    })
    .attach();
  await database.connect();
  await database.execute(`CREATE SCHEMA ${name}`);
  const store = MysqlEntityStore.create(prefix).database(database).schema(name).attach();
  await store.connect();
  const collection = store.collection(name);
  await collection.ensureTable();
  return {
    collection,
    dispose: async () => {
      await database.execute(`DROP DATABASE IF EXISTS ${name}`);
      await database.close();
    },
  };
};

describe.skipIf(url === undefined)('[2] mysql', () => {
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
    const key = token<MysqlDatabase>('test.entity.mysql.NotADatabase');
    container.provide(key, { useValue: {} as MysqlDatabase });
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
