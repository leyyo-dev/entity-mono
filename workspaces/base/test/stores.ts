/**
 * The document store and the cache of a test. With COUCHBASE_URL and REDIS_URL set they are real
 * servers: a scope of their own in COUCHBASE_BUCKET (`leyyo_test`), dropped when closed, and a Redis
 * key prefix of their own. Otherwise they live in memory.
 */
import { cache } from '@leyyo/cache';
import { MemoryCache } from '@leyyo/cache/testing';
import { RedisCache } from '@leyyo/cache-redis';
import { MemoryDocumentStore } from '@leyyo/document/testing';
import { CouchbaseStore } from '@leyyo/document-couchbase';

const env = process.env;

// Whether the tests run on real servers.
const isReal = env['COUCHBASE_URL'] !== undefined && env['REDIS_URL'] !== undefined;

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Opens the store `default` with the collections and the cache `main`; returns what closes them.
 */
export async function openStores(
  collections: readonly string[],
  prefix: string,
): Promise<() => Promise<void>> {
  if (!isReal) {
    await MemoryDocumentStore.create().attach().connect();
    await MemoryCache.create('main').cache({ prefix }).attach().connect();
    return () => cache.get('main').close();
  }
  const run = `run_${String(process.pid)}_${String(Date.now())}`;
  const store = CouchbaseStore.create()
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
    await cache.find('main')?.close();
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
    await RedisCache.create('main')
      .redis({ url: env['REDIS_URL'] ?? '' })
      .cache({ prefix: `${prefix}-${run}` })
      .attach()
      .connect();
  } catch (e) {
    // A failed setup leaves no scope behind.
    await close();
    throw e;
  }
  return close;
}
