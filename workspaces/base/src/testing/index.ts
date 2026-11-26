// A memory store for tests of code that uses repositories; the shared tests of entity store
// adapters (they need Vitest) are in `@leyyo/entity/testing/suite`.
export { MemoryEntityStore, MemoryStoreCollection, MemoryStoreSetup } from './memory.ts';
export { repoOf } from './repo-of.ts';
export { drainOutbox } from './drain-outbox.ts';
