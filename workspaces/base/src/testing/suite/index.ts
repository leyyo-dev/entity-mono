// The shared tests (they need Vitest); `@leyyo/entity/testing` loads without it, so a script or
// an example can take its memory drivers and helpers next to those of other packages.
export {
  entityStoreSuite,
  entityStoreUniqueSuite,
  type EntityStoreSuiteFactory,
  type EntityStoreSuiteTarget,
} from './suite.ts';
