import { describe } from 'vitest';
import { MemoryEntityStore } from '@leyyo/entity/testing';
import { entityStoreSuite, entityStoreUniqueSuite } from '@leyyo/entity/testing/suite';
import { entityStores } from '@leyyo/entity';

describe('memory store', () => {
  const create = async (name: string) => {
    entityStores.$testReset();
    const store = MemoryEntityStore.create(name.replaceAll('_', '-')).attach();
    await store.connect();
    return { collection: store.collection(name) };
  };
  entityStoreSuite(14, create);
  entityStoreUniqueSuite(14, 5, create);
});
