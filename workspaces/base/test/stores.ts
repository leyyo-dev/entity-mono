/**
 * The entity store and the cache of a test. The store is a real server when its variable is set, the
 * first of these: COUCHBASE_URL (with COUCHBASE_USERNAME, COUCHBASE_PASSWORD and COUCHBASE_BUCKET,
 * `leyyo_test`), MONGODB_URL (a replica set, with MONGODB_DATABASE, `leyyo_test`), POSTGRES_URL,
 * MYSQL_URL, MSSQL_URL, ORACLE_URL, FIRESTORE_EMULATOR_HOST, DYNAMODB_ENDPOINT or COSMOS_ENDPOINT (with COSMOS_KEY), through its adapter; otherwise the memory store.
 * Each run gets a place of its own (a Couchbase scope, a MongoDB database, a PostgreSQL schema, a
 * MySQL database, a SQL Server schema, an Oracle
 * schema, a Firestore project, a DynamoDB table prefix, a Cosmos DB container), removed when closed. The cache is Redis when REDIS_URL is set, with a key
 * prefix of its own; otherwise it lives in memory. Only the driver of the chosen store is loaded.
 */ import { cache } from '@leyyo/cache';
import { MemoryCache } from '@leyyo/cache/testing';
import { RedisCache } from '@leyyo/cache-redis';
import { MemoryEntityStore } from '@leyyo/entity/testing';

const env = process.env;

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Opens the store `default` with the collections of a run; returns what removes and closes it. */
type StoreOpener = (collections: readonly string[], run: string) => Promise<() => Promise<void>>;

const openCouchbase: StoreOpener = async (collections, run) => {
  const { CouchbaseStore } = await import('@leyyo/document-couchbase');
  const { CouchbaseEntityStore } = await import('@leyyo/entity-couchbase');
  const store = CouchbaseStore.create('test')
    .couchbase({
      url: env['COUCHBASE_URL'] ?? '',
      username: env['COUCHBASE_USERNAME'] ?? '',
      password: env['COUCHBASE_PASSWORD'] ?? '',
      bucket: env['COUCHBASE_BUCKET'] ?? 'leyyo_test',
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
  const { MongoStore } = await import('@leyyo/document-mongodb');
  const { MongoEntityStore } = await import('@leyyo/entity-mongodb');
  const store = MongoStore.create('test')
    .mongo({
      url: env['MONGODB_URL'] ?? '',
      database: `${env['MONGODB_DATABASE'] ?? 'leyyo_test'}_${run}`,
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
  const { PostgresDatabase } = await import('@leyyo/sql-postgres');
  const { PostgresEntityStore } = await import('@leyyo/entity-postgres');
  const { hostname, port, pathname, username, password } = new URL(env['POSTGRES_URL'] ?? '');
  const database = PostgresDatabase.create('entity-test')
    .sql({
      host: hostname,
      port: Number(port || '5432'),
      database: pathname.slice(1),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
    })
    .attach();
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
  const { MysqlDatabase } = await import('@leyyo/sql-mysql');
  const { MysqlEntityStore } = await import('@leyyo/entity-mysql');
  const { hostname, port, pathname, username, password } = new URL(env['MYSQL_URL'] ?? '');
  const database = MysqlDatabase.create('entity-test')
    .sql({
      host: hostname,
      port: Number(port || '3306'),
      database: pathname.slice(1),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
    })
    .attach();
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
  const { MssqlDatabase } = await import('@leyyo/sql-mssql');
  const { MssqlEntityStore } = await import('@leyyo/entity-mssql');
  const { hostname, port, pathname, username, password } = new URL(env['MSSQL_URL'] ?? '');
  const database = MssqlDatabase.create('entity-test')
    .sql({
      host: hostname,
      port: Number(port || '1433'),
      database: pathname.slice(1),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
    })
    .mssql({ options: { trustServerCertificate: true } })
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
  const { OracleDatabase } = await import('@leyyo/sql-oracle');
  const { OracleEntityStore } = await import('@leyyo/entity-oracle');
  const { hostname, port, pathname, username, password } = new URL(env['ORACLE_URL'] ?? '');
  const database = OracleDatabase.create('entity-test')
    .sql({
      host: hostname,
      port: Number(port || '1521'),
      database: pathname.slice(1),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
    })
    .attach();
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
  const { FirestoreStore } = await import('@leyyo/document-firestore');
  const { FirestoreEntityStore } = await import('@leyyo/entity-firestore');
  const store = FirestoreStore.create('test')
    .firestore({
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
  const { DynamoStore, dynamodb } = await import('@leyyo/document-dynamodb');
  const { DynamoEntityStore } = await import('@leyyo/entity-dynamodb');
  const store = DynamoStore.create('test')
    .dynamo({
      endpoint: env['DYNAMODB_ENDPOINT'] ?? '',
      region: 'local',
      tablePrefix: `leyyo_test_${run}_`,
      credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
    })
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
      await collection.ensureTable();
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
  const { CosmosStore } = await import('@leyyo/document-cosmos');
  const { CosmosEntityStore } = await import('@leyyo/entity-cosmos');
  const store = CosmosStore.create('test')
    .cosmos({
      endpoint: env['COSMOS_ENDPOINT'] ?? '',
      key: env['COSMOS_KEY'] ?? '',
      database: env['COSMOS_DATABASE'] ?? 'leyyo_test',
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
  env['COUCHBASE_URL'] !== undefined
    ? openCouchbase
    : env['MONGODB_URL'] !== undefined
      ? openMongo
      : env['POSTGRES_URL'] !== undefined
        ? openPostgres
        : env['MYSQL_URL'] !== undefined
          ? openMysql
          : env['MSSQL_URL'] !== undefined
            ? openMssql
            : env['ORACLE_URL'] !== undefined
              ? openOracle
              : env['FIRESTORE_EMULATOR_HOST'] !== undefined
                ? openFirestore
                : env['DYNAMODB_ENDPOINT'] !== undefined
                  ? openDynamo
                  : env['COSMOS_ENDPOINT'] !== undefined
                    ? openCosmos
                    : openMemory;

/**
 * Opens the store `default` with the collections and the cache `main`; returns what closes them.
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
    const setup =
      env['REDIS_URL'] === undefined
        ? MemoryCache.create('main').cache({ prefix })
        : RedisCache.create('main')
            .redis({ url: env['REDIS_URL'] })
            .cache({ prefix: `${prefix}-${run}` });
    await setup.attach().connect();
  } catch (e) {
    await close();
    throw e;
  }
  return close;
}
