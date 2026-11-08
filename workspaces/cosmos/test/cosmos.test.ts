import { describe } from 'vitest';
import { DocumentCosmos } from '@leyyo/document-cosmos';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { CosmosEntityStore } from '@leyyo/entity-cosmos';

// Runs against an account or the emulator when DOCUMENT_COSMOS_ENDPOINT is set, with
// DOCUMENT_COSMOS_KEY and DOCUMENT_COSMOS_DATABASE (`leyyo_test` by default); skipped otherwise.
// Each run uses a container of its own and deletes it at the end. The Linux emulator (vnext-preview) runs it locally:
// DOCUMENT_COSMOS_ENDPOINT=http://localhost:8081 and its well-known key.
const env = process.env;
const endpoint = env['DOCUMENT_COSMOS_ENDPOINT'];

const create: EntityStoreSuiteFactory = async (name) => {
  const prefix = name.replaceAll('_', '-');
  const store = DocumentCosmos.create(`${prefix}-doc`)
    .configure({
      endpoint: endpoint ?? '',
      key: env['DOCUMENT_COSMOS_KEY'] ?? '',
      database: env['DOCUMENT_COSMOS_DATABASE'] ?? 'leyyo_test',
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
