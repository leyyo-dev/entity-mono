import { testResets } from '@leyyo/core';
import type { Repo } from '@leyyo/entity';

/** How a record is named in a lineage and in the caller's parents: `(repo, id) => 'do.42'`. */
export type RecordRefOf = (repo: Repo, id: string) => string;

/**
 * The name of a record in the ACLs (`parent`, `lineage`, `inheritLineage`) and in the parents of a
 * caller (`allowParents`, `denyParents` of `RecordSubject`): both sides must name a record alike.
 * `{entity FQN}:{id}` by default; an application whose ids are unique across its entities names
 * them its own way (`recordRefs.use((repo, id) => \`do.${id}\`)`), once, at startup.
 */
export interface RecordRefs {
  /** The name of a record. */
  of(repo: Repo, id: string): string;
  /** Names records the application's way; the last call wins. */
  use(refOf: RecordRefOf): void;
  /** Goes back to the default. Only for tests. */
  $testReset(): void;
}

const DEFAULT: RecordRefOf = (repo, id) => `${repo.definition.fqn}:${id}`;

class RecordRefsImpl implements RecordRefs {
  private _refOf: RecordRefOf = DEFAULT;

  constructor() {
    testResets.register('leyyo.security.entity.record-refs', () => {
      this.$testReset();
    });
  }

  of(repo: Repo, id: string): string {
    return this._refOf(repo, id);
  }

  use(refOf: RecordRefOf): void {
    this._refOf = refOf;
  }

  $testReset(): void {
    this._refOf = DEFAULT;
  }
}

/** The names of the records in the ACLs of the application. */
export const recordRefs: RecordRefs = new RecordRefsImpl();
