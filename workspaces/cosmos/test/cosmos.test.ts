import { afterEach, describe, expect, it } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import { DocumentCosmos } from '@leyyo/document-cosmos';
import {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
} from '@leyyo/entity/testing';
import { entityStores } from '@leyyo/entity';
import { cosmosEntityPartitions, CosmosEntityStore } from '@leyyo/entity-cosmos';

// Runs against an account or the emulator when DOCUMENT_COSMOS_ENDPOINT is set, with
// DOCUMENT_COSMOS_KEY and DOCUMENT_COSMOS_DATABASE (`leyyo_test` by default); skipped otherwise.
// Each run uses a container of its own and deletes it at the end. The Linux emulator (vnext-preview) runs it locally:
// DOCUMENT_COSMOS_ENDPOINT=http://localhost:8081 and its well-known key.
const env = testTool.envOf('DOCUMENT_COSMOS');
const endpoint = env['endpoint'];

const create: EntityStoreSuiteFactory = async (name) => {
  const prefix = name.replaceAll('_', '-');
  const store = DocumentCosmos.create(`${prefix}-doc`)
    .configure({
      endpoint: endpoint ?? '',
      key: env['key'] ?? '',
      database: env['database'] ?? 'leyyo_test',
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

describe('[3.1] partitions per isolation, without an account', () => {
  afterEach(() => {
    entityStores.$testReset();
  });

  it('[3.1.1] keys start with the isolation only with isolationKeys(true)', () => {
    expect(CosmosEntityStore.create('plain').attach().hasIsolationKeys).toBe(false);
    expect(CosmosEntityStore.create('iso').isolationKeys(true).attach().hasIsolationKeys).toBe(
      true,
    );
  });

  it('[3.1.2] the partition is the first segment of the key: the first isolation value', () => {
    const of = (key: string): string => cosmosEntityPartitions.of(key);
    expect(of('t1::eu::42')).toBe('t1');
    expect(of('t1::eu::unique::code::A')).toBe('t1');
    expect(of('t1::counter')).toBe('t1');
    expect(of('_::TR')).toBe('_');
    expect(of('plain')).toBe('plain');
    expect(of('')).toBe('_');
    expect(cosmosEntityPartitions.partitioner('items', 't2::9')).toBe('t2');
  });
});
