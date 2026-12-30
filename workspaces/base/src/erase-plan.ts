import {
  catalog,
  DeveloperError,
  fieldsOf,
  getFqn,
  lifecycleExtensions,
  type AnyClass,
} from '@leyyo/core';
import { encryptedFields } from './encrypted-fields.ts';
import { entityMeta, type EntityDefinition, type EntityField } from './meta.ts';
import { nodeTakes } from './node-takes.ts';
import type { OnErase } from './on-erase.ts';
import { repositories } from './repositories.ts';

/** What the erasure of a person does to the records of one entity (`@DataSubject`). */
export interface ErasePlan {
  /** The entity's FQN. */
  readonly entity: string;
  /** The field that names the person. */
  readonly field: string;
  /** The FQN of the person's entity. */
  readonly of: string;
  readonly onErase: OnErase;
  /** Why it keeps them. */
  readonly reason?: string;
  /** The fields an anonymized record loses, or gets a stand-in for (`values`). */
  readonly clears: readonly string[];
}

/** The plan with what the repository needs to do it. */
export interface EraseWork extends ErasePlan {
  /** The path the person's id is found at. */
  readonly path: string;
  /** What is written: the stand-ins, and `null` where a field takes no `undefined`. */
  readonly set: Readonly<Record<string, unknown>>;
  /** What is removed. */
  readonly unset: readonly string[];
}

/** What the entities say about persons. */
export interface ErasePlans {
  /**
   * The plan of an entity; `undefined` without `@DataSubject`.
   * @throws {DeveloperError} `leyyo.entity.data-subject` for a mark that cannot be done.
   */
  of(cls: AnyClass): EraseWork | undefined;
  /**
   * The entities of this service that hold personal values (`@Pii`) or, with `person`, a relation
   * to that entity, and do not say whose record it is: an erasure cannot reach them.
   */
  unlinked(person?: string): readonly string[];
}

const PII = '@Pii';

class ErasePlansImpl implements ErasePlans {
  private readonly _plans = new WeakMap<AnyClass, EraseWork>();

  of(cls: AnyClass): EraseWork | undefined {
    const found = this._plans.get(cls);
    if (found !== undefined) {
      return found;
    }
    const def = entityMeta.of(cls);
    const marked = [...def.fields.values()].filter((f) => f.dataSubject !== undefined);
    const [field] = marked;
    if (field === undefined) {
      return undefined;
    }
    if (marked.length > 1) {
      this._fail(def, field, {
        problem: `${String(marked.length)} fields have @DataSubject`,
        hint: 'The personal fields of a record would belong to one of the persons, and nothing says to which.',
        fix: 'Mark one field. Put the values of the other person into an entity of its own.',
      });
    }
    const plan = this._planOf(cls, def, field);
    this._plans.set(cls, plan);
    return plan;
  }

  unlinked(person?: string): readonly string[] {
    return repositories
      .list()
      .filter(({ cls, definition }) => {
        const fields = [...definition.fields.values()];
        return (
          !fields.some((f) => f.dataSubject !== undefined) &&
          (this._personalOf(cls).length > 0 ||
            (person !== undefined && fields.some((f) => this._targetOf(f) === person)))
        );
      })
      .map((r) => r.definition.fqn)
      .sort();
  }

  private _planOf(cls: AnyClass, def: EntityDefinition, field: EntityField): EraseWork {
    const options = field.dataSubject;
    const onErase = options?.onErase ?? 'keep';
    const isOwn = field.name === 'id';
    const of = isOwn ? def.fqn : (this._targetOf(field) ?? options?.of);
    if (of === undefined) {
      this._fail(def, field, {
        problem: 'it does not say whose id it is',
        hint: 'A person is the record of an entity; a relation names it, a plain field does not.',
        fix: `Give the FQN of the person's entity: @DataSubject({ onErase: '${onErase}', of: 'velo.sales.Customer' }), or make the field a relation.`,
      });
    }
    if (field.relation?.isMany === true || field.flags.isEncrypted) {
      this._fail(def, field, {
        problem: field.flags.isEncrypted ? 'it is encrypted' : 'it names several persons',
        hint: 'The records of a person are found by this field, and the record belongs to that person alone.',
        fix: 'Mark a field that holds the id of one person in clear.',
      });
    }
    if (onErase !== 'keep' && def.isImmutable) {
      this._fail(def, field, {
        problem: `an immutable entity cannot ${onErase} its records`,
        hint: "An entity with traits: ['immutable'] keeps every record as it was inserted.",
        fix: "Say why it keeps them: @DataSubject({ onErase: 'keep', reason: '...' }), or remove immutable from its traits.",
      });
    }
    const values = options?.values ?? {};
    const clears =
      onErase === 'anonymize'
        ? [...new Set([...(isOwn ? [] : [field.name]), ...this._personalOf(cls)])].sort()
        : [];
    const nodes = new Map(fieldsOf(cls).map((f) => [f.name, f.node]));
    const set: Record<string, unknown> = {};
    const unset: string[] = [];
    for (const name of clears) {
      const node = nodes.get(name);
      if (Object.hasOwn(values, name)) {
        set[name] = values[name];
      } else if (node === undefined || nodeTakes(node, 'undefined')) {
        unset.push(name);
      } else if (nodeTakes(node, 'null')) {
        set[name] = null;
      } else {
        this._fail(def, field, {
          problem: `${name} is personal and required, so it cannot be cleared`,
          hint: 'An anonymized record must still be a valid one, or its next update fails.',
          fix: `Give the value it gets instead: @DataSubject({ onErase: 'anonymize', values: { ${name}: ... } }), or make ${name} optional.`,
        });
      }
    }
    return {
      entity: def.fqn,
      field: field.name,
      of,
      onErase,
      ...(options?.reason === undefined ? {} : { reason: options.reason }),
      clears,
      path: field.relation === undefined ? field.name : `${field.name}.id`,
      set,
      unset,
    };
  }

  /** The fields that are, or hold, a `@Pii` value. */
  private _personalOf(cls: AnyClass): readonly string[] {
    // Every declared field, not those of the definition: that has only the ones with a mark of here.
    return fieldsOf(cls)
      .map((f) => f.name)
      .filter((name) => name !== 'id' && encryptedFields.personalMarksOf(cls, name).includes(PII));
  }

  private _targetOf(field: EntityField): string | undefined {
    return field.relation === undefined ? undefined : getFqn(field.relation.target);
  }

  private _fail(
    def: EntityDefinition,
    field: EntityField,
    why: { readonly problem: string; readonly hint: string; readonly fix: string },
  ): never {
    throw new DeveloperError(
      'leyyo.entity.data-subject',
      `@DataSubject on ${def.fqn}.${field.name}: ${why.problem}`,
      { entity: def.fqn, field: field.name, hint: why.hint, fix: why.fix },
    );
  }
}

/** What the entities say about persons (`@DataSubject`). */
export const erasePlans: ErasePlans = new ErasePlansImpl();

function verify(): void {
  for (const repo of repositories.list()) {
    erasePlans.of(repo.cls);
  }
}

// At start, and for the classes of a unit loaded later: a mark that cannot be done is found then,
// not on the day somebody asks to be forgotten.
lifecycleExtensions.add({
  name: 'leyyo.entity.DataSubject',
  attach: () => {
    verify();
    return catalog.onLoaded(verify);
  },
});
