import { stereotypes } from '@leyyo/core';

declare module '@leyyo/core' {
  interface StereotypeMap {
    /** A repository of an entity (`Repo`). */
    repository: true;
  }
}

// The registry of stereotypes is global, and tests import the package again.
if (stereotypes.subsOf('dto')?.includes('entity') !== true) {
  stereotypes.defineSub('dto', 'entity');
}
if (!stereotypes.has('repository')) {
  stereotypes.define('repository', {
    description: 'Reads and writes the records of an entity, with their cache',
    suffix: 'repo',
    overrides: ['service'],
  });
}
