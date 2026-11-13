import { describe } from 'vitest';
import { DocumentMongodb } from '@leyyo/document-mongodb';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { MongoEntityStore } from '@leyyo/entity-mongodb';

// Runs against a real replica set when DOCUMENT_MONGODB_URL is set (with DOCUMENT_MONGODB_DATABASE,
// `leyyo_test`); skipped otherwise. Each run creates a database of its own and drops it at the end.
const env = process.env;
const url = env['DOCUMENT_MONGODB_URL'];

const create: EntityStoreSuiteFactory = async (name) => {
  const prefix = name.replaceAll('_', '-');
  const store = DocumentMongodb.create(`${prefix}-doc`)
    .configure({
      url: url ?? '',
      database: `${env['DOCUMENT_MONGODB_DATABASE'] ?? 'leyyo_test'}_${name}`,
    })
    .attach();
  await store.connect();
  await store.collection(name).ensureCollection();
  const adapter = MongoEntityStore.create(prefix).store(store).attach();
  await adapter.connect();
  return {
    collection: adapter.collection(name),
    dispose: async () => {
      await store.connected.db.dropDatabase();
      await store.close();
    },
  };
};

describe.skipIf(url === undefined)(
  '[2] mongodb',
  () => {
    entityStoreSuite(2, create);
    entityStoreUniqueSuite(2, 5, create);
  },
  120_000,
);
