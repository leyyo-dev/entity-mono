import { describe } from 'vitest';
import { recordStores } from '@leyyo/record';
import { entityRepoSuite } from '@leyyo/entity-testing';
import { openStores, useStoreRun } from './stores.ts';

useStoreRun();

describe('repositories on the store of the run', () => {
  entityRepoSuite(async (name) => {
    const close = await openStores([name], 'entity-repo-suite');
    return { collection: recordStores.get().collection(name), dispose: close };
  });
});
