import { describe } from 'vitest';
import { DocumentCouchbase } from '@leyyo/document-couchbase';
import { entityStoreSuite, type EntityStoreSuiteFactory } from '@leyyo/entity/testing';
import { CouchbaseEntityStore } from '@leyyo/entity-couchbase';

// Runs against a real server when DOCUMENT_COUCHBASE_URL is set (with DOCUMENT_COUCHBASE_USERNAME,
// DOCUMENT_COUCHBASE_PASSWORD and DOCUMENT_COUCHBASE_BUCKET, `leyyo_test`); skipped otherwise.
// Each run creates a scope of its own and drops it at the end.
const env = process.env;
const url = env['DOCUMENT_COUCHBASE_URL'];

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const create: EntityStoreSuiteFactory = async (name) => {
  const prefix = name.replaceAll('_', '-');
  const store = DocumentCouchbase.create(`${prefix}-doc`)
    .configure({
      url: url ?? '',
      username: env['DOCUMENT_COUCHBASE_USERNAME'] ?? '',
      password: env['DOCUMENT_COUCHBASE_PASSWORD'] ?? '',
      bucket: env['DOCUMENT_COUCHBASE_BUCKET'] ?? 'leyyo_test',
      scope: name,
    })
    .attach();
  await store.connect();
  const manager = store.connected.bucket.collections();
  await manager.createScope(name);
  await manager.createCollection(name, name);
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
  const adapter = CouchbaseEntityStore.create(prefix).store(store).attach();
  await adapter.connect();
  return {
    collection: adapter.collection(name),
    dispose: async () => {
      await manager.dropScope(name);
      await store.close();
    },
  };
};

describe.skipIf(url === undefined)(
  '[2] couchbase',
  () => {
    entityStoreSuite(2, create);
  },
  180_000,
);
