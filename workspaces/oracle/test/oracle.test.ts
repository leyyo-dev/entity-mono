import { afterEach, describe, expect, it } from 'vitest';
import { container, DeveloperError, token } from '@leyyo/core';
import { entityStores, type StoreWhere } from '@leyyo/entity';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { OracleEntityStore } from '@leyyo/entity-oracle';
import { sqls } from '@leyyo/sql';
import { OracleDatabase } from '@leyyo/sql-oracle';

// Runs against a real server when ORACLE_URL is set (`oracle://user:password@host:1521/service`,
// Oracle 21c or later, a user that may create users and tables in them, e.g. SYSTEM); skipped
// otherwise. Each run creates a schema of its own (a user without a password) and drops it at the end.
const url = process.env['ORACLE_URL'];

const create: EntityStoreSuiteFactory = async (name) => {
  const { hostname, port, pathname, username, password } = new URL(url ?? '');
  const prefix = name.replaceAll('_', '-');
  const database = OracleDatabase.create(`${prefix}-db`)
    .sql({
      host: hostname,
      port: Number(port || '1521'),
      database: pathname.slice(1),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
    })
    .attach();
  await database.connect();
  await database.execute(`CREATE USER "${name}" NO AUTHENTICATION`);
  await database.execute(`ALTER USER "${name}" QUOTA UNLIMITED ON USERS`);
  const store = OracleEntityStore.create(prefix).database(database).schema(name).attach();
  await store.connect();
  const collection = store.collection(name);
  await collection.ensureTable();
  return {
    collection,
    dispose: async () => {
      await database.execute(`DROP USER "${name}" CASCADE`);
      await database.close();
    },
  };
};

describe.skipIf(url === undefined)('[2] oracle', () => {
  entityStoreSuite(2, create);
  entityStoreUniqueSuite(2, 5, create);
});

describe.skipIf(url === undefined)('[4.1] what is particular to Oracle', () => {
  it('[4.1.1] an empty string is a string, not NULL; a path never steps into an array', async () => {
    const target = await create(`oracle_${String(process.pid)}_${String(Date.now())}`);
    const col = target.collection;
    try {
      await col.insert('e', { s: '', a: [{ b: 1 }] });
      await col.insert('f', { s: 'x', a: { b: 1 } });
      const keys = async (...where: StoreWhere[]): Promise<string[]> =>
        (await col.find({ where, isConsistent: true })).map((r) => r.key).sort();
      expect(await keys({ path: 's', op: 'eq', values: [''] })).toEqual(['e']);
      expect(await keys({ path: 's', op: 'null' })).toEqual([]);
      expect(await keys({ path: 's', op: 'lt', values: ['x'] })).toEqual(['e']);
      expect(await keys({ path: 's', op: 'in', values: ['', 'y'] })).toEqual(['e']);
      expect(await keys({ path: 'a.b', op: 'eq', values: [1] })).toEqual(['f']);
      expect(await keys({ path: 'a.b', op: 'undefined' })).toEqual(['e']);
      expect(
        (await col.find({ orderBy: [{ path: 's', direction: 'asc' }] })).map((r) => r.key),
      ).toEqual(['e', 'f']);
    } finally {
      await target.dispose?.();
      await col.store.close();
    }
  });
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
    const store = OracleEntityStore.create('early').attach();
    expect(store.isConnected).toBe(false);
    expect(() => store.native).toThrow(DeveloperError);
    expect(store.collection('items').table).toBe('"items"');
    expect(store.capabilities).toEqual({ hasUniqueIndexes: true, hasTransactions: true });
  });

  it('[3.1.2] a missing name or a token of something else is a developer error', async () => {
    expect(
      await codeOf(() => OracleEntityStore.create('none').database('missing').attach().connect()),
    ).toBe('leyyo.sql.not-found');
    const key = token<OracleDatabase>('test.entity.oracle.NotADatabase');
    container.provide(key, { useValue: {} as OracleDatabase });
    expect(
      await codeOf(() => OracleEntityStore.create('wrong').database(key).attach().connect()),
    ).toBe('leyyo.entity.sql.wrong-database');
  });

  it('[3.1.3] a schema is an identifier', () => {
    expect(() => OracleEntityStore.create('bad').schema('a-b').attach()).toThrow(DeveloperError);
    expect(OracleEntityStore.create('own').schema('docs').attach().collection('x').table).toBe(
      '"docs"."x"',
    );
  });
});
