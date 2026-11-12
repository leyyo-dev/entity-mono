/**
 * The entity store and the cache of a test. The store is a real server when its keys are set (the
 * keys of the root drivers' configs), the first of these: DOCUMENT_COUCHBASE_URL (with
 * DOCUMENT_COUCHBASE_USERNAME, DOCUMENT_COUCHBASE_PASSWORD and DOCUMENT_COUCHBASE_BUCKET,
 * `leyyo_test`), DOCUMENT_MONGODB_URL (a replica set, with DOCUMENT_MONGODB_DATABASE, `leyyo_test`),
 * SQL_POSTGRES_HOST, SQL_MYSQL_HOST, SQL_MSSQL_HOST, SQL_ORACLE_HOST (each with the other
 * SQL_{DRIVER}_* keys: PORT, DATABASE, USER, PASSWORD), FIRESTORE_EMULATOR_HOST,
 * DOCUMENT_DYNAMODB_ENDPOINT or DOCUMENT_COSMOS_ENDPOINT (with DOCUMENT_COSMOS_KEY), through its
 * adapter; otherwise the memory store. Each run gets a place of its own (a Couchbase scope, a MongoDB
 * database, a PostgreSQL schema, a MySQL database, a SQL Server schema, an Oracle schema, a Firestore
 * project, a DynamoDB table prefix, a Cosmos DB container), removed when closed. The cache is Redis
 * when CACHE_REDIS_URL is set, with a key prefix of its own; otherwise it lives in memory. Only the
 * driver of the chosen store is loaded.
 */
import type { SqlServerOptions } from '@leyyo/sql';
import { cache, type CacheBase } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { CacheRedis } from '@leyyo/cache-redis';
import { entitySchema, entityStores } from '@leyyo/entity';
import { MemoryEntityStore } from '@leyyo/entity/testing';

const env = process.env;

/** The options of a SQL server, from the `{prefix}_*` keys of its driver's config. */
const server = (prefix: string): SqlServerOptions => ({
  host: env[`${prefix}_HOST`] ?? '',
  port: env[`${prefix}_PORT`] === undefined ? undefined : Number(env[`${prefix}_PORT`]),
  database: env[`${prefix}_DATABASE`] ?? '',
  user: env[`${prefix}_USER`] ?? '',
  password: env[`${prefix}_PASSWORD`],
});

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Opens the store `main` with the collections of a run; returns what removes and closes it. */
type StoreOpener = (collections: readonly string[], run: string) => Promise<() => Promise<void>>;

const openCouchbase: StoreOpener = async (collections, run) => {
  const { DocumentCouchbase } = await import('@leyyo/document-couchbase');
  const { CouchbaseEntityStore } = await import('@leyyo/entity-couchbase');
  const store = DocumentCouchbase.create('test')
    .configure({
      url: env['DOCUMENT_COUCHBASE_URL'] ?? '',
      username: env['DOCUMENT_COUCHBASE_USERNAME'] ?? '',
      password: env['DOCUMENT_COUCHBASE_PASSWORD'] ?? '',
      bucket: env['DOCUMENT_COUCHBASE_BUCKET'] ?? 'leyyo_test',
      scope: run,
    })
    .attach();
  await store.connect();
  const manager = store.connected.bucket.collections();
  await manager.createScope(run);
  const close = async (): Promise<void> => {
    await manager.dropScope(run);
    await store.close();
  };
  try {
    for (const name of collections) {
      await manager.createCollection(name, run);
    }
    for (const name of collections) {
      const collection = store.collection(name);
      // A new collection takes a moment before it accepts writes.
      for (let attempt = 0; ; attempt++) {
        try {
          await collection.native.upsert('probe', {});
          await collection.native.remove('probe');
          break;
        } catch (e) {
          if (attempt > 40) {
            throw e;
          }
          await wait(250);
        }
      }
      await store.native.query(`CREATE PRIMARY INDEX ON ${collection.keyspace}`);
    }
    await CouchbaseEntityStore.create().store(store).attach().connect();
  } catch (e) {
    // A failed setup leaves no scope behind.
    await close();
    throw e;
  }
  return close;
};

const openMongo: StoreOpener = async (collections, run) => {
  const { DocumentMongodb } = await import('@leyyo/document-mongodb');
  const { MongoEntityStore } = await import('@leyyo/entity-mongodb');
  const store = DocumentMongodb.create('test')
    .configure({
      url: env['DOCUMENT_MONGODB_URL'] ?? '',
      database: `${env['DOCUMENT_MONGODB_DATABASE'] ?? 'leyyo_test'}_${run}`,
    })
    .attach();
  await store.connect();
  const close = async (): Promise<void> => {
    await store.connected.db.dropDatabase();
    await store.close();
  };
  try {
    // Transactions do not create collections on every version; create them first.
    for (const name of collections) {
      await store.connected.db.createCollection(name);
    }
    await MongoEntityStore.create().store(store).attach().connect();
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openPostgres: StoreOpener = async (collections, run) => {
  const { SqlPostgres } = await import('@leyyo/sql-postgres');
  const { PostgresEntityStore } = await import('@leyyo/entity-postgres');
  const database = SqlPostgres.create('entity-test').configure(server('SQL_POSTGRES')).attach();
  await database.connect();
  await database.execute(`CREATE SCHEMA ${run}`);
  const close = async (): Promise<void> => {
    await database.execute(`DROP SCHEMA IF EXISTS ${run} CASCADE`);
    await database.close();
  };
  try {
    const store = PostgresEntityStore.create().database(database).schema(run).attach();
    await store.connect();
    for (const name of collections) {
      await store.collection(name).ensureTable();
    }
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openMysql: StoreOpener = async (collections, run) => {
  const { SqlMysql } = await import('@leyyo/sql-mysql');
  const { MysqlEntityStore } = await import('@leyyo/entity-mysql');
  const database = SqlMysql.create('entity-test').configure(server('SQL_MYSQL')).attach();
  await database.connect();
  await database.execute(`CREATE DATABASE ${run}`);
  const close = async (): Promise<void> => {
    await database.execute(`DROP DATABASE IF EXISTS ${run}`);
    await database.close();
  };
  try {
    const store = MysqlEntityStore.create().database(database).schema(run).attach();
    await store.connect();
    for (const name of collections) {
      await store.collection(name).ensureTable();
    }
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openMssql: StoreOpener = async (collections, run) => {
  const { SqlMssql } = await import('@leyyo/sql-mssql');
  const { MssqlEntityStore } = await import('@leyyo/entity-mssql');
  const database = SqlMssql.create('entity-test')
    .configure(server('SQL_MSSQL'))
    .native({ options: { trustServerCertificate: true } })
    .attach();
  await database.connect();
  await database.execute(`CREATE SCHEMA ${run}`);
  const close = async (): Promise<void> => {
    const { rows } = await database.execute<{ name: string }>(
      `SELECT name FROM sys.tables WHERE schema_id = SCHEMA_ID('${run}')`,
    );
    for (const row of rows) {
      await database.execute(`DROP TABLE [${run}].[${row.name}]`);
    }
    await database.execute(`DROP SCHEMA [${run}]`);
    await database.close();
  };
  try {
    const store = MssqlEntityStore.create().database(database).schema(run).attach();
    await store.connect();
    for (const name of collections) {
      await store.collection(name).ensureTable();
    }
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openOracle: StoreOpener = async (collections, run) => {
  const { SqlOracle } = await import('@leyyo/sql-oracle');
  const { OracleEntityStore } = await import('@leyyo/entity-oracle');
  const database = SqlOracle.create('entity-test').configure(server('SQL_ORACLE')).attach();
  await database.connect();
  await database.execute(`CREATE USER "${run}" NO AUTHENTICATION`);
  await database.execute(`ALTER USER "${run}" QUOTA UNLIMITED ON USERS`);
  const close = async (): Promise<void> => {
    await database.execute(`DROP USER "${run}" CASCADE`);
    await database.close();
  };
  try {
    const store = OracleEntityStore.create().database(database).schema(run).attach();
    await store.connect();
    for (const name of collections) {
      await store.collection(name).ensureTable();
    }
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openFirestore: StoreOpener = async (collections, run) => {
  const { DocumentFirestore } = await import('@leyyo/document-firestore');
  const { FirestoreEntityStore } = await import('@leyyo/entity-firestore');
  const store = DocumentFirestore.create('test')
    .configure({
      projectId: `leyyo-test-${run.replaceAll('_', '-')}`,
      emulatorHost: env['FIRESTORE_EMULATOR_HOST'] ?? '',
    })
    .attach();
  await store.connect();
  await FirestoreEntityStore.create().store(store).attach().connect();
  return async () => {
    for (const name of collections) {
      await store.native.recursiveDelete(store.collection(name).native);
    }
    await store.close();
  };
};

const openDynamo: StoreOpener = async (collections, run) => {
  const { DocumentDynamodb, dynamodb } = await import('@leyyo/document-dynamodb');
  const { DynamoEntityStore } = await import('@leyyo/entity-dynamodb');
  const store = DocumentDynamodb.create('test')
    .configure({
      endpoint: env['DOCUMENT_DYNAMODB_ENDPOINT'] ?? '',
      region: 'local',
      tablePrefix: `leyyo_test_${run}_`,
    })
    .native({ credentials: { accessKeyId: 'local', secretAccessKey: 'local' } })
    .attach();
  await store.connect();
  const created: string[] = [];
  const close = async (): Promise<void> => {
    for (const table of created) {
      await store.connected.raw.send(new dynamodb.DeleteTableCommand({ TableName: table }));
    }
    await store.close();
  };
  try {
    for (const name of collections) {
      const collection = store.collection(name);
      await collection.ensureCollection();
      created.push(collection.table);
    }
    await DynamoEntityStore.create().store(store).attach().connect();
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openMemory: StoreOpener = async () => {
  const store = MemoryEntityStore.create().attach();
  await store.connect();
  return () => store.close();
};

const openCosmos: StoreOpener = async (collections, run) => {
  const { DocumentCosmos } = await import('@leyyo/document-cosmos');
  const { CosmosEntityStore } = await import('@leyyo/entity-cosmos');
  const store = DocumentCosmos.create('test')
    .configure({
      endpoint: env['DOCUMENT_COSMOS_ENDPOINT'] ?? '',
      key: env['DOCUMENT_COSMOS_KEY'] ?? '',
      database: env['DOCUMENT_COSMOS_DATABASE'] ?? 'leyyo_test',
      container: run,
    })
    .attach();
  await store.connect();
  // Every collection lives in the one container of the store.
  const container = store.collection(collections[0] ?? 'records');
  const close = async (): Promise<void> => {
    await container.native.delete().catch(() => undefined);
    await store.close();
  };
  try {
    await container.ensureCollection();
    await CosmosEntityStore.create().store(store).attach().connect();
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

// The store of the tests: the first whose variable is set.
const opener: StoreOpener =
  env['DOCUMENT_COUCHBASE_URL'] !== undefined
    ? openCouchbase
    : env['DOCUMENT_MONGODB_URL'] !== undefined
      ? openMongo
      : env['SQL_POSTGRES_HOST'] !== undefined
        ? openPostgres
        : env['SQL_MYSQL_HOST'] !== undefined
          ? openMysql
          : env['SQL_MSSQL_HOST'] !== undefined
            ? openMssql
            : env['SQL_ORACLE_HOST'] !== undefined
              ? openOracle
              : env['FIRESTORE_EMULATOR_HOST'] !== undefined
                ? openFirestore
                : env['DOCUMENT_DYNAMODB_ENDPOINT'] !== undefined
                  ? openDynamo
                  : env['DOCUMENT_COSMOS_ENDPOINT'] !== undefined
                    ? openCosmos
                    : openMemory;

/**
 * Opens a cache connection: Redis when CACHE_REDIS_URL is set, with the prefix and the run (so a
 * shared server keeps runs apart), otherwise in memory with the prefix.
 */
export async function openCache(name: string, prefix: string, run: string): Promise<CacheBase> {
  const setup =
    env['CACHE_REDIS_URL'] === undefined
      ? CacheMemory.create(name).configure({ prefix })
      : CacheRedis.create(name).configure({
          url: env['CACHE_REDIS_URL'],
          prefix: `${prefix}-${run}`,
        });
  const conn = setup.attach();
  await conn.connect();
  return conn;
}

/**
 * Opens the store `main` with the collections and the cache `main`; returns what closes them.
 */
export async function openStores(
  collections: readonly string[],
  prefix: string,
): Promise<() => Promise<void>> {
  const run = `run_${String(process.pid)}_${String(Date.now())}`;
  const closeStore = await opener(collections, run);
  const close = async (): Promise<void> => {
    await closeStore();
    await cache.find('main')?.close();
  };
  try {
    await openCache('main', prefix, run);
  } catch (e) {
    await close();
    throw e;
  }
  return close;
}

/**
 * The deploy step of a test, once its repositories are made: `entitySchema.apply()` where the store
 * keeps unique values in unique indexes, which must exist before the first write. Elsewhere no
 * write depends on an index, and making them takes long on Couchbase (each run has a primary
 * index); `upgrade.test.ts` applies the schema on every store.
 */
export async function applySchema(): Promise<void> {
  if (entityStores.get().capabilities.hasUniqueIndexes) {
    await entitySchema.apply();
  }
}
