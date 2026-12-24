/**
 * The record store and the cache of a test. The store is a real server when its keys are set (the
 * keys of the root drivers' configs), the first of these: DOCUMENT_COUCHBASE_URL (with
 * DOCUMENT_COUCHBASE_USERNAME, DOCUMENT_COUCHBASE_PASSWORD and DOCUMENT_COUCHBASE_BUCKET,
 * `leyyo_test`), DOCUMENT_MONGODB_URL (a replica set, with DOCUMENT_MONGODB_DATABASE, `leyyo_test`),
 * SQL_POSTGRES_HOST, SQL_MYSQL_HOST, SQL_MSSQL_HOST, SQL_ORACLE_HOST (each with the other
 * SQL_{DRIVER}_* keys: PORT, DATABASE, USER, PASSWORD), FIRESTORE_EMULATOR_HOST,
 * DOCUMENT_DYNAMODB_ENDPOINT, DOCUMENT_COSMOS_ENDPOINT (with DOCUMENT_COSMOS_KEY) or SQL_SQLITE_FILE
 * (`:memory:`, or the path of a file each run adds its name to; no server), through its adapter;
 * otherwise the memory store. Each run gets a place of its own (a Couchbase scope, a MongoDB
 * database, a PostgreSQL schema, a MySQL database, a SQL Server schema, an Oracle schema, a Firestore
 * project, a DynamoDB table prefix, a Cosmos DB container, a SQLite database), removed when closed. The cache is Redis
 * when CACHE_REDIS_URL is set, with a key prefix of its own; otherwise it lives in memory. Only the
 * driver of the chosen store is loaded. A test file that calls `openStores` calls `useStoreRun()`
 * once, so a recording run says which server it ran against.
 */
import { rm } from 'node:fs/promises';
import { testTool } from '@leyyo/core/testing';
import { DocumentTimeoutError } from '@leyyo/document';
import type { DocumentCouchbase } from '@leyyo/document-couchbase';
import type { RealRunKind } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import type { SqlServerOptions } from '@leyyo/sql';
import { cache, type CacheBase } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { CacheRedis } from '@leyyo/cache-redis';
import { entitySchema } from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';

const couchbase = testTool.envOf('DOCUMENT_COUCHBASE');
const mongo = testTool.envOf('DOCUMENT_MONGODB');
const firestore = testTool.envOf('FIRESTORE_EMULATOR');
const dynamo = testTool.envOf('DOCUMENT_DYNAMODB');
const cosmos = testTool.envOf('DOCUMENT_COSMOS');
const sqlite = testTool.envOf('SQL_SQLITE');
const redis = testTool.envOf('CACHE_REDIS');

/**
 * How long the setup of a file may take. Couchbase builds the indexes of every collection one after
 * the other, those of the files that run beside it too.
 */
export const SETUP_TIMEOUT_MS = couchbase['url'] === undefined ? 60_000 : 300_000;

/** The options of a SQL server, from the `{prefix}_*` keys of its driver's config. */
const server = (prefix: string): SqlServerOptions => {
  const env = testTool.envOf(prefix);
  return {
    host: env['host'] ?? '',
    port: env['port'] === undefined ? undefined : Number(env['port']),
    database: env['database'] ?? '',
    user: env['user'] ?? '',
    password: env['password'],
  };
};

/** Opens the store `main` with the collections of a run; returns what removes and closes it. */
type StoreOpener = (collections: readonly string[], run: string) => Promise<() => Promise<void>>;

/**
 * The primary index of a collection, online when it returns. Test files that start together race:
 * while one index builds, the index service answers another with a transient error and either
 * finishes it in the background or never makes it, so an index that is there is waited for and a
 * missing one is asked for again.
 */
async function indexCouchbase(
  store: DocumentCouchbase,
  name: string,
  keyspace: string,
  run: string,
): Promise<void> {
  const state = `SELECT RAW state FROM system:indexes WHERE scope_id = $1 AND keyspace_id = $2`;
  let failure: unknown;
  for (let attempt = 0; attempt < 200; attempt++) {
    const { rows } = await store.native.query<string>(state, { parameters: [run, name] });
    if (rows[0] === 'online') {
      return;
    }
    if (rows[0] === undefined) {
      failure = await store.native.query(`CREATE PRIMARY INDEX IF NOT EXISTS ON ${keyspace}`).then(
        () => undefined,
        (e: unknown) => e,
      );
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 250);
    });
  }
  throw DocumentTimeoutError.from(failure, { connection: 'test', op: 'ensureIndex' });
}

const openCouchbase: StoreOpener = async (collections, run) => {
  const { DocumentCouchbase } = await import('@leyyo/document-couchbase');
  const { CouchbaseRecordStore } = await import('@leyyo/record-couchbase');
  const store = DocumentCouchbase.create('test')
    .configure({
      url: couchbase['url'] ?? '',
      username: couchbase['username'] ?? '',
      password: couchbase['password'] ?? '',
      bucket: couchbase['bucket'] ?? 'leyyo_test',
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
      const collection = store.collection(name);
      // Creates the collection and waits until it takes requests.
      await collection.ensureCollection();
      await indexCouchbase(store, name, collection.keyspace, run);
    }
    await CouchbaseRecordStore.create().store(store).attach().connect();
  } catch (e) {
    // A failed setup leaves no scope behind.
    await close();
    throw e;
  }
  return close;
};

const openMongo: StoreOpener = async (collections, run) => {
  const { DocumentMongodb } = await import('@leyyo/document-mongodb');
  const { MongoRecordStore } = await import('@leyyo/record-mongodb');
  const store = DocumentMongodb.create('test')
    .configure({
      url: mongo['url'] ?? '',
      database: `${mongo['database'] ?? 'leyyo_test'}_${run}`,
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
      await store.collection(name).ensureCollection();
    }
    await MongoRecordStore.create().store(store).attach().connect();
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openPostgres: StoreOpener = async (collections, run) => {
  const { SqlPostgres } = await import('@leyyo/sql-postgres');
  const { PostgresRecordStore } = await import('@leyyo/record-postgres');
  const database = SqlPostgres.create('entity-test').configure(server('SQL_POSTGRES')).attach();
  await database.connect();
  await database.execute(`CREATE SCHEMA ${run}`);
  const close = async (): Promise<void> => {
    await database.execute(`DROP SCHEMA IF EXISTS ${run} CASCADE`);
    await database.close();
  };
  try {
    const store = PostgresRecordStore.create().database(database).schema(run).attach();
    await store.connect();
    for (const name of collections) {
      await store.collection(name).ensureCollection();
    }
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openMysql: StoreOpener = async (collections, run) => {
  const { SqlMysql } = await import('@leyyo/sql-mysql');
  const { MysqlRecordStore } = await import('@leyyo/record-mysql');
  const database = SqlMysql.create('entity-test').configure(server('SQL_MYSQL')).attach();
  await database.connect();
  await database.execute(`CREATE DATABASE ${run}`);
  const close = async (): Promise<void> => {
    await database.execute(`DROP DATABASE IF EXISTS ${run}`);
    await database.close();
  };
  try {
    const store = MysqlRecordStore.create().database(database).schema(run).attach();
    await store.connect();
    for (const name of collections) {
      await store.collection(name).ensureCollection();
    }
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openMssql: StoreOpener = async (collections, run) => {
  const { SqlMssql } = await import('@leyyo/sql-mssql');
  const { MssqlRecordStore } = await import('@leyyo/record-mssql');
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
    const store = MssqlRecordStore.create().database(database).schema(run).attach();
    await store.connect();
    for (const name of collections) {
      await store.collection(name).ensureCollection();
    }
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openOracle: StoreOpener = async (collections, run) => {
  const { SqlOracle } = await import('@leyyo/sql-oracle');
  const { OracleRecordStore } = await import('@leyyo/record-oracle');
  const database = SqlOracle.create('entity-test').configure(server('SQL_ORACLE')).attach();
  await database.connect();
  await database.execute(`CREATE USER "${run}" NO AUTHENTICATION`);
  await database.execute(`ALTER USER "${run}" QUOTA UNLIMITED ON USERS`);
  const close = async (): Promise<void> => {
    await database.execute(`DROP USER "${run}" CASCADE`);
    await database.close();
  };
  try {
    const store = OracleRecordStore.create().database(database).schema(run).attach();
    await store.connect();
    for (const name of collections) {
      await store.collection(name).ensureCollection();
    }
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openFirestore: StoreOpener = async (collections, run) => {
  const { DocumentFirestore } = await import('@leyyo/document-firestore');
  const { FirestoreRecordStore } = await import('@leyyo/record-firestore');
  const store = DocumentFirestore.create('test')
    .configure({
      projectId: `leyyo-test-${run.replaceAll('_', '-')}`,
      emulatorHost: firestore['host'] ?? '',
    })
    .attach();
  await store.connect();
  await FirestoreRecordStore.create().store(store).attach().connect();
  return async () => {
    for (const name of collections) {
      await store.native.recursiveDelete(store.collection(name).native);
    }
    await store.close();
  };
};

const openDynamo: StoreOpener = async (collections, run) => {
  const { DocumentDynamodb } = await import('@leyyo/document-dynamodb');
  const { dynamodb } = await import('@leyyo/document-dynamodb/sdk');
  const { DynamoRecordStore } = await import('@leyyo/record-dynamodb');
  const store = DocumentDynamodb.create('test')
    .configure({
      endpoint: dynamo['endpoint'] ?? '',
      region: 'local',
      tablePrefix: `leyyo_test_${run}_`,
      // A new index settles for this time and the allowance of a write (at least 100 ms) before it
      // is filled: 65 s by default, for the other processes that
      // write the table. Only this process writes the tables of a run.
      indexRefreshMs: 20,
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
    await DynamoRecordStore.create().store(store).attach().connect();
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openMemory: StoreOpener = async () => {
  const store = MemoryRecordStore.create().attach();
  await store.connect();
  return () => store.close();
};

const openCosmos: StoreOpener = async (collections, run) => {
  const { DocumentCosmos } = await import('@leyyo/document-cosmos');
  const { CosmosRecordStore } = await import('@leyyo/record-cosmos');
  const store = DocumentCosmos.create('test')
    .configure({
      endpoint: cosmos['endpoint'] ?? '',
      key: cosmos['key'] ?? '',
      database: cosmos['database'] ?? 'leyyo_test',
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
    await CosmosRecordStore.create().store(store).attach().connect();
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

const openSqlite: StoreOpener = async (collections, run) => {
  const { SqlSqlite } = await import('@leyyo/sql-sqlite');
  const { SqliteRecordStore } = await import('@leyyo/record-sqlite');
  const path = sqlite['file'] ?? ':memory:';
  // A file is shared by the test files of a run, which work at once: each takes a file of its own.
  const file = path === ':memory:' ? path : `${path}.${run}`;
  const database = SqlSqlite.create('entity-test').configure({ file }).attach();
  await database.connect();
  const close = async (): Promise<void> => {
    await database.close();
    if (file !== ':memory:') {
      // The database, its journal and the files of the write-ahead log.
      for (const suffix of ['', '-journal', '-wal', '-shm']) {
        await rm(`${file}${suffix}`, { force: true });
      }
    }
  };
  try {
    const store = SqliteRecordStore.create().database(database).attach();
    await store.connect();
    for (const name of collections) {
      await store.collection(name).ensureCollection();
    }
  } catch (e) {
    await close();
    throw e;
  }
  return close;
};

/** A store the tests can run on. */
interface StoreChoice {
  /** Whether its keys are set. */
  readonly isSet: boolean;
  readonly open: StoreOpener;
  /** What `docs/real-runs.json` says the run was against. */
  readonly target: string;
  readonly kind: RealRunKind;
}

/** The stores that are real servers, in the order they are looked for. */
const servers: readonly StoreChoice[] = [
  {
    isSet: couchbase['url'] !== undefined,
    open: openCouchbase,
    target: 'Couchbase Server 8.0.3 (couchbase/server:8.0.3)',
    kind: 'container',
  },
  {
    isSet: mongo['url'] !== undefined,
    open: openMongo,
    target: 'MongoDB 8 (mongo:8)',
    kind: 'container',
  },
  {
    isSet: testTool.envOf('SQL_POSTGRES')['host'] !== undefined,
    open: openPostgres,
    target: 'PostgreSQL 16 (postgres:16-alpine)',
    kind: 'container',
  },
  {
    isSet: testTool.envOf('SQL_MYSQL')['host'] !== undefined,
    open: openMysql,
    target: 'MySQL 8.4 (mysql:8.4)',
    kind: 'container',
  },
  {
    isSet: testTool.envOf('SQL_MSSQL')['host'] !== undefined,
    open: openMssql,
    target: 'SQL Server 2025 (mcr.microsoft.com/mssql/server:2025-latest)',
    kind: 'container',
  },
  {
    isSet: testTool.envOf('SQL_ORACLE')['host'] !== undefined,
    open: openOracle,
    target: 'Oracle Database 23ai Free (gvenzl/oracle-free:23-slim)',
    kind: 'container',
  },
  {
    isSet: firestore['host'] !== undefined,
    open: openFirestore,
    target: 'Firestore emulator (gcr.io/google.com/cloudsdktool/google-cloud-cli:emulators)',
    kind: 'emulator',
  },
  {
    isSet: dynamo['endpoint'] !== undefined,
    open: openDynamo,
    target: 'DynamoDB Local (amazon/dynamodb-local:latest)',
    kind: 'emulator',
  },
  {
    isSet: cosmos['endpoint'] !== undefined,
    open: openCosmos,
    target:
      'Azure Cosmos DB emulator (mcr.microsoft.com/cosmosdb/linux/azure-cosmos-emulator:vnext-preview)',
    kind: 'emulator',
  },
];

/** The server of the tests: the first whose keys are set; none on SQLite and the memory store. */
const chosen = servers.find((c) => c.isSet);

const opener: StoreOpener =
  chosen?.open ?? (sqlite['file'] === undefined ? openMemory : openSqlite);

/**
 * Records the tests of the calling file as a run against the server `openStores` opens
 * (`vitestKit.useRealRun`, written only with `LEYYO_REAL_RUNS=1`). Called once at the top of every
 * test file that opens a store with `openStores`. The memory store and SQLite, which lives in the
 * test process, are no server: nothing is recorded.
 */
export function useStoreRun(): void {
  if (chosen !== undefined) {
    vitestKit.useRealRun({ package: '@leyyo/entity', target: chosen.target, kind: chosen.kind });
  }
}

/**
 * Opens a cache connection: Redis when CACHE_REDIS_URL is set, with the prefix and the run (so a
 * shared server keeps runs apart), otherwise in memory with the prefix.
 */
export async function openCache(name: string, prefix: string, run: string): Promise<CacheBase> {
  const setup =
    redis['url'] === undefined
      ? CacheMemory.create(name).configure({ prefix })
      : CacheRedis.create(name).configure({
          url: redis['url'],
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
  if (recordStores.get().capabilities.hasUniqueIndexes) {
    await entitySchema.apply();
  }
}
