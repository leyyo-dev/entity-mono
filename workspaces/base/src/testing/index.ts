// A memory store for tests of code that uses repositories, and the shared tests of entity store
// adapters (the suite needs Vitest).
export { MemoryEntityStore, MemoryStoreCollection, MemoryStoreSetup } from './memory.ts';
export {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
  type EntityStoreSuiteTarget,
} from './suite.ts';
