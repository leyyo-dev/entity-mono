/**
 * The entity store and the cache of a test: the memory store, and the cache in memory or Redis when
 * REDIS_URL is set, with a key prefix of its own. The adapters run the same tests on real servers.
 */ import { cache } from '@leyyo/cache';
import { MemoryCache } from '@leyyo/cache/testing';
import { RedisCache } from '@leyyo/cache-redis';
import { MemoryEntityStore } from '@leyyo/entity/testing';

const env = process.env;

/** Opens the store `default` with the collections of a run; returns what removes and closes it. */
type StoreOpener = (collections: readonly string[], run: string) => Promise<() => Promise<void>>;

const openMemory: StoreOpener = async () => {
  const store = MemoryEntityStore.create().attach();
  await store.connect();
  return () => store.close();
};

// The store of the tests.
const opener: StoreOpener = openMemory;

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
