// The shared tests of the entity packages. They need Vitest, so they live in this test-only
// package (a dev dependency); the fakes that need no Vitest stay in `@leyyo/entity/testing`.
import './guard.ts';

export {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
  type EntityStoreSuiteTarget,
} from './suite.ts';
