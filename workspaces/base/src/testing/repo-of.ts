import type { AnyClass } from '@leyyo/core';
import { Repo, type EntityDocument, type RepoOptions } from '../index.ts';

/**
 * A repository of `cls` for a test. `Repo` is abstract (an application declares its own class);
 * a test that needs no methods of its own takes this one. Its name in `/infra/ready` is
 * `Repo(<entity FQN>)`.
 * @param cls The entity class.
 * @param options Where the repository keeps its records.
 */
export function repoOf<T extends EntityDocument = EntityDocument>(
  cls: AnyClass,
  options: RepoOptions,
): Repo<T> {
  return new (class extends Repo<T> {
    constructor() {
      super(cls, options);
    }
  })();
}
