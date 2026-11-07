import { describe } from 'vitest';
import { CosmosStore } from '@leyyo/document-cosmos';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { CosmosEntityStore } from '@leyyo/entity-cosmos';

// Runs against an account or the emulator when COSMOS_ENDPOINT is set, with COSMOS_KEY and
// COSMOS_DATABASE (`leyyo_test` by default); skipped otherwise. Each run uses a container of its
// own and deletes it at the end. The Linux emulator (vnext-preview) runs it locally:
// COSMOS_ENDPOINT=http://localhost:8081 and its well-known key.
const env = process.env;
const endpoint = env['COSMOS_ENDPOINT'];

const create: EntityStoreSuiteFactory = async (name) => {
  const prefix = name.replaceAll('_', '-');
  const store = CosmosStore.create(`${prefix}-doc`)
    .cosmos({
      endpoint: endpoint ?? '',
      key: env['COSMOS_KEY'] ?? '',
      database: env['COSMOS_DATABASE'] ?? 'leyyo_test',
      container: name,
    })
    .attach();
  await store.connect();
  const collection = store.collection(name);
  await collection.ensureCollection();
  const adapter = CosmosEntityStore.create(prefix).store(store).attach();
  await adapter.connect();
  return {
    collection: adapter.collection(name),
    dispose: async () => {
      await collection.native.delete();
      await store.close();
    },
  };
};

describe.skipIf(endpoint === undefined)(
  '[2] cosmos',
  () => {
    entityStoreSuite(2, create);
    // The store has no unique indexes: the suite checks that it refuses them.
    entityStoreUniqueSuite(2, 5, create);
  },
  120_000,
);
