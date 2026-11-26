import { describe } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { DocumentFirestore } from '@leyyo/document-firestore';
import { entityStoreSuite, type EntityStoreSuiteFactory } from '@leyyo/entity/testing/suite';
import { FirestoreEntityStore } from '@leyyo/entity-firestore';

// Runs against the emulator when FIRESTORE_EMULATOR_HOST is set; skipped otherwise. Each run uses a
// project id of its own.
const host = testTool.envOf('FIRESTORE_EMULATOR')['host'];

const create: EntityStoreSuiteFactory = async (name) => {
  const prefix = name.replaceAll('_', '-');
  const store = DocumentFirestore.create(`${prefix}-doc`)
    .configure({ projectId: `leyyo-test-${prefix}`, emulatorHost: host ?? '' })
    .attach();
  await store.connect();
  const adapter = FirestoreEntityStore.create(prefix).store(store).attach();
  await adapter.connect();
  return {
    collection: adapter.collection(name),
    dispose: async () => {
      await store.native.recursiveDelete(store.collection(name).native);
      await store.close();
    },
  };
};

describe.skipIf(host === undefined)(
  'firestore',
  () => {
    entityStoreSuite(2, create);
  },
  120_000,
);
