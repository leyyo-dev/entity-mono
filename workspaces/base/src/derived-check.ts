import { deployment, DeveloperError, developerTodos, testResets } from '@leyyo/core';
import type { EntityDocument } from './decorators.ts';

/** The field of a `@Derived` as the check needs it. */
interface DerivedSubject {
  /** The FQN of the entity. */
  readonly entity: string;
  /** The derived field. */
  readonly field: string;
  /** Its `from` fields. */
  readonly from: readonly string[];
  /** Every field of the entity. */
  readonly fields: ReadonlySet<string>;
}

/**
 * Checks that a `@Derived` reads only the fields it names in `from` (entity-870): a field read but
 * not named never computes the value again when it changes, so the stored value goes stale without
 * an error. The developer names the fields; this check proves the list while the code runs, on a
 * developer machine and in tests, where `compute` runs on a proxy that records the fields it reads.
 * Elsewhere `compute` runs on the record as it is, at no cost.
 */
export interface DerivedCheck {
  /**
   * Runs `compute` on `doc`; on a developer machine or in tests it checks the fields it read. A
   * field of the entity read but not in `from` (other than `id` and the field itself) is reported
   * once per field and process: written to `.TODO.md` and logged on a developer machine, and the
   * value is still computed; thrown in tests.
   * @throws {DeveloperError} `leyyo.entity.derived-undeclared` in tests.
   */
  run(
    subject: DerivedSubject,
    doc: EntityDocument,
    compute: (doc: EntityDocument) => unknown,
  ): unknown;
  /** Only for tests: forgets the fields reported. */
  $testReset(): void;
}

class DerivedCheckImpl implements DerivedCheck {
  /** The `entity.field>read` triples reported in this process. */
  private readonly _reported = new Set<string>();

  run(
    subject: DerivedSubject,
    doc: EntityDocument,
    compute: (doc: EntityDocument) => unknown,
  ): unknown {
    if (!this._isOn()) {
      return compute(doc);
    }
    const read = new Set<string>();
    const proxy = new Proxy(doc, {
      get: (target, key, receiver) => {
        if (typeof key === 'string') {
          read.add(key);
        }
        return Reflect.get(target, key, receiver) as unknown;
      },
      has: (target, key) => {
        if (typeof key === 'string') {
          read.add(key);
        }
        return Reflect.has(target, key);
      },
    });
    const value = compute(proxy);
    const undeclared = [...read].filter(
      (n) =>
        subject.fields.has(n) && n !== 'id' && n !== subject.field && !subject.from.includes(n),
    );
    for (const name of undeclared) {
      const key = `${subject.entity}.${subject.field}>${name}`;
      if (this._reported.has(key)) {
        continue;
      }
      this._reported.add(key);
      const problem = new DeveloperError(
        'leyyo.entity.derived-undeclared',
        `${subject.entity}.${subject.field} reads ${name}, which its from does not name`,
        {
          entity: subject.entity,
          field: subject.field,
          read: name,
          from: [...subject.from],
          hint: 'A derived value is computed again only when a field of its from changes; a field it reads but does not name leaves the stored value stale when that field changes.',
          fix: `Add '${name}' to from: @Derived(..., { from: [${[...subject.from, name].map((n) => `'${n}'`).join(', ')}] }).`,
        },
      );
      if (!developerTodos.report(problem)) {
        throw problem;
      }
    }
    return value;
  }

  $testReset(): void {
    this._reported.clear();
  }

  /** Whether the reads are checked: on a developer machine and in tests, never on a server. */
  private _isOn(): boolean {
    return developerTodos.isOn || deployment.environment === 'test';
  }
}

/** The check of the `from` fields of `@Derived` (entity-870). */
export const derivedCheck: DerivedCheck = new DerivedCheckImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.derived-check', () => {
  derivedCheck.$testReset();
});
