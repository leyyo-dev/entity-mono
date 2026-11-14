import { describe } from 'vitest';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { MysqlEntityStore } from '@leyyo/entity-mysql';
import { sqls, type SqlServerOptions } from '@leyyo/sql';
import { SqlMysql } from '@leyyo/sql-mysql';
import { sqlSetupSuite } from '../../../test/sql-setup.ts';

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

sqlSetupSuite({
  role: 'mysql',
  create: (name) => MysqlEntityStore.create(name),
  tables: ['`items`', '`docs`.`x`'],
  hasUniqueIndexes: true,
  resetDatabases: () => {
    sqls.$testReset();
  },
});
