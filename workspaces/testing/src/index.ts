// The shared tests of the entity packages. They need Vitest, so they live in this test-only
// package (a dev dependency); the shared tests of the record stores are in `@leyyo/record-testing`.
import './leyyo/guard.ts';

export {
  entityRepoSuite,
  type EntityRepoSuiteFactory,
  type EntityRepoSuiteTarget,
} from './suite.ts';
