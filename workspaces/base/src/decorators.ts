import {
  ENTITY_TAG,
  builtin,
  DeveloperError,
  Field,
  isValidFqn,
  refType,
  registry,
  ServerSet,
  toNode,
  unionType,
  type TypeInput,
  classFqnOf,
  setFqn,
  type Namespace,
  type AnyClass,
  type DecoratorDef,
  type UniversalDecorator,
  stereotypes,
} from '@leyyo/core';
import { LookupKeyItems, type LookupKey } from '@leyyo/entity-types';
import './stereotypes.ts';
import { SysUserDto } from './sys-user.dto.ts';
import { SearchLevelItems, type SearchLevel } from '@leyyo/entity-types';
import { UnitKindItems, type UnitKind } from '@leyyo/entity-types';
import { DerivedWhenItems, type DerivedWhen } from './derived-when.ts';
import type { EntityTrait } from './entity-trait.ts';
import { ReportFnItems, type FilterCondition, type ReportFn } from '@leyyo/entity-types';
import { OnEraseItems, type OnErase } from './on-erase.ts';
import { OnDeleteItems, type OnDelete } from './on-delete.ts';
import { RefModeItems, type RefMode } from './ref-mode.ts';
import { entityParts } from './entity-parts.ts';
import { namedTargets } from './named-targets.ts';
import { listInfo } from './list-info.ts';
import { fileInfo } from './file-info.ts';
import { i18nInfo } from './i18n-info.ts';
import { relationInfo } from './relation-info.ts';
import { polymorphicInfo } from './polymorphic-info.ts';
import { RelationRoleItems, type RelationRole } from '@leyyo/entity-types';
import { UnknownFieldPolicyItems, type UnknownFieldPolicy } from './unknown-field-policy.ts';
import type { RecordHooks } from './record-hooks.ts';
import { FQN } from './leyyo/namespace.ts';

registry.defineCategory('entity');

/** A document as the upgrade functions and derived fields see it. */
export type EntityDocument = Record<string, unknown>;

/** Options of `@Entity`. */
/** A lookup key computed from the record: the fields it reads, and the function. */
export interface LookupCompute {
  /** The fields of the record `compute` reads; the lookup is read with only these. */
  readonly from: readonly string[];
  /** The value of the key; empty or `undefined` leaves it out. */
  readonly compute: (doc: EntityDocument) => string | undefined;
}

/**
 *
 */
export interface EntityOptions {
  /** Isolation dimensions, e.g. `['tenant']`; every query and key is limited to the caller's values. */
  readonly isolation?: readonly string[];
  /** Soft delete through the trash; `true` by default. */
  readonly softDelete?: boolean;
  /**
   * Verbs of a record that no route of the entity takes (`share`, `download`): `_actions` of an
   * answer offers them besides `update`, `delete` and the actions of its own routes (the leyyo
   * rule `pag.4.2`). Full verbs, kebab-case.
   */
  readonly actions?: readonly string[];
  /** The mode of the entity's relations that set none. */
  readonly mode?: RefMode;
  /** What a deleted source does to this entity, for relations that set none; `keep` by default. */
  readonly onDelete?: OnDelete;
  /** Stored fields the entity does not declare; `preserve` by default. */
  readonly unknownFields?: UnknownFieldPolicy;
  /** The schema version; documents of an older one are upgraded when read. */
  readonly schema?: number;
  /** The step to each version above 1, keyed by the version it produces. */
  readonly upgrades?: Readonly<Record<number, (doc: EntityDocument) => void>>;
  /**
   * Lookup keys computed from the document, each with the fields it reads:
   * `{ name: { from: ['first', 'last'], compute: (d) => \`${d.first} ${d.last}\`` } }` or a color
   * from a status; a key comes from a function here or from one `@InLookup` field, not both. A
   * display key (`icon`, `color`, `bgColor`, `url`) puts the entity on `DisplayLookup`. A lookup is
   * read with only its fields, so `from` names every field `compute` reads: stored fields of the
   * record itself, never a `@Rollup` or a `@Derived` of `when: 'read'` (entity-604).
   */
  readonly lookup?: Readonly<Partial<Record<LookupKey, LookupCompute>>>;
  /**
   * System dates whose parts are stored next to them, like `@DateParts` fields:
   * `['createdAt']` writes `createdAtParts`.
   */
  readonly dateParts?: readonly ('createdAt' | 'updatedAt')[];
  /**
   * Milliseconds a record marked deleted waits before `purgeTrash` removes it for good;
   * `TrashSettings.retentionMs` (300000, 5 minutes) when missing.
   */
  readonly trashRetentionMs?: number;
  /**
   * The writes of callers must name the revision they read: `PUT`, `PATCH` and `DELETE` of
   * `@leyyo/entity-http` without `If-Match` (other than `*`) or `?revision` are 428
   * (`RevisionRequiredError`), and so are `replace`, `patch` and `remove` of `@leyyo/entity-graphql`
   * without `revision`. `false` by default: an unconditional write is taken, and a revision
   * conflict it meets is tried again (`RevisionSettings`). The repository's own methods do not ask
   * it; jobs and listeners write without a revision.
   */
  readonly requireRevision?: boolean;
  /**
   * The traits that change what runs (entity-824); the others are derived from the fields and
   * shown by `entityMeta`. `immutable` (entity-825): records are never changed or deleted, so the
   * repository refuses `update`, `replace`, `upsert`, `trash` and `remove`, the entity has no trash
   * and `@leyyo/entity-http` serves no `PUT`, `PATCH`, `DELETE` or trash routes.
   */
  readonly traits?: readonly Extract<EntityTrait, 'immutable'>[];
}

/** Options of `@Relation`. */
export interface RelationOptions {
  /** Whether the embedded ref follows the source; the entity's `mode` when missing. */
  readonly mode?: RefMode;
  /** The field is part of this entity's own ref, so entities that embed it see it too. */
  readonly inRef?: boolean;
  /** The field holds many refs: `{ id }[]`. */
  readonly isMany?: boolean;
  /** How many levels of the same entity are expanded on a cycle before it stays `{ id }`; 0 by default. */
  readonly cycleDepth?: number;
  /**
   * What the deletion of the target does to this record; `cascade` for a `parent`, else the
   * entity's `onDelete`, when missing. `restrict` refuses the deletion instead (`RecordInUseError`,
   * 409) while a live record of this entity names the target; the target needs its repository in
   * the same service.
   */
  readonly onDelete?: OnDelete;
  /**
   * What the target is to this record, seen from it (the child): `parent` owns it (an order of its
   * lines), `peer` is an association; `peer` by default. A `parent` relation defaults `onDelete`
   * to `cascade` and `mode` to `current` (the options given win) and is single; a `parent`
   * relation to the same entity makes a tree.
   */
  readonly role?: RelationRole;
}

/** The stored options of `@Relation`. */
export interface RelationDefinition extends RelationOptions {
  /** The target entity; a function, so entities may refer to each other. */
  readonly target: () => AnyClass;
}

/** The stored options of `@Inverse`. */
export interface InverseDefinition {
  /** The entity whose relation this side mirrors; a function, so entities may refer to each other. */
  readonly target: () => AnyClass;
  /** The field of the target that holds the relation back to this entity. */
  readonly field: string;
}

/** Options of `@Enum`. */
export interface EnumOptions {
  /** Whether the value follows a renamed key; the entity's `mode` when missing. */
  readonly mode?: RefMode;
  /** The field is part of this entity's own ref. */
  readonly inRef?: boolean;
  /** The field holds many values: `{ id }[]`. */
  readonly isMany?: boolean;
}

/** The stored options of `@Enum`. */
export interface EnumDefinition extends EnumOptions {
  /** The keys of the enum, e.g. a literal's `*Items`. */
  readonly keys: readonly string[];
}

/** Options of `@Unique`. */
export interface UniqueOptions {
  /** Other fields that make the value unique together with this one. */
  readonly with?: readonly string[];
  /**
   * Callers may send the value instead of the id (a `code`): a related value that does not have
   * the form of the entity's id is read through this field. Unique on its own, a text, at most one
   * per entity; its values never have the form of the entity's id.
   */
  readonly isCode?: boolean;
}

/** Options of `@Polymorphic`. */
export interface PolymorphicOptions {
  /** The field holds many records: `{ entity, id }[]`; never on a `parent`. */
  readonly isMany?: boolean;
  /**
   * What the record is to this one, seen from it (the child), as on `@Relation`: `peer` (by
   * default) stores `{ entity, id }`; `parent` owns it (the comments of 20 tables) and stores its
   * URN as a text (`velo:shop:Order:42`, `urnTool.of` of `@leyyo/core`), single, so the children
   * of a parent are one equality on one indexed field; its deletion follows `onDelete`.
   */
  readonly role?: RelationRole;
  /**
   * The entities a record may be of: their classes, or the FQNs of entities known only through a
   * `@Remote`. Open when missing: every entity the service knows (its repositories and its
   * remotes, `lookupSources.entities()`). A write naming another entity fails with
   * `InvalidRefError`; the JSON Schema of the field lists them (`x-leyyo.polymorphic.targets`).
   */
  readonly targets?: () => readonly (AnyClass | string)[];
  /**
   * What the deletion of a `parent` does to this record: `cascade` (by default) trashes
   * and removes it with its parent, `keep` leaves it, `restrict` refuses the deletion of the
   * parent while the record is live. Only on a `parent`; `mark` is not taken: the
   * URN is a text with no place for the trash mark, and a view names a gone parent anyway.
   */
  readonly onDelete?: OnDelete;
}

/** Options of `@FileRelation`. */
export interface FileRelationOptions {
  /** The file hook of `@leyyo/file` the files belong to, by its name in `fileHooks`; `main`. */
  readonly hook?: string;
  /** The field holds many files: `FileRef[]` (or `FileRefWrap[]`). */
  readonly isMany?: boolean;
  /**
   * The file is wrapped with the values of its use in the record: `{ lookup: { id }, custom }`
   * (`FileRefWrap`); reads give `{ lookup: FileLookup, custom }` (`FileWrap`).
   */
  readonly isWrapped?: boolean;
  /**
   * The DTO of the values of the file's use (`custom`) of a wrapped file: `custom: () => Caption`.
   * The UI descriptor gives its FQN as `fileFields` and describes it, so a form shows its fields
   * (doc-209); needs `isWrapped`.
   */
  readonly custom?: () => AnyClass;
}

/** Options of `@Exchange`. */
export interface ExchangeOptions {
  /**
   * The date field whose day gives the rates (`saleDate`); the day of the write when missing.
   */
  readonly at?: string;
}

/** Options of `@Derived`. */
export interface DerivedOptions {
  /** The fields the value is computed from; a write of one of them computes it again. */
  readonly from: readonly string[];
  /** When it is computed; `always` by default; `read` is never stored. */
  readonly when?: DerivedWhen;
}

/** The stored options of `@Derived`. */
export interface DerivedDefinition extends DerivedOptions {
  /** Computes the value from the document. */
  readonly compute: (doc: EntityDocument) => unknown;
}

const NAME = /^[a-z][A-Za-z0-9]*$/;

function checkMode(mode: string | undefined): void {
  if (mode !== undefined && !(RefModeItems as readonly string[]).includes(mode)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-mode',
      `The mode is historical or current, not ${mode}`,
      {
        mode,
        hint: 'A ref either keeps the value it was written with (historical) or follows its source (current).',
        fix: "Set mode: 'historical' or mode: 'current', or leave it out to take the entity's mode.",
      },
    );
  }
}

function checkOnDelete(onDelete: string | undefined): void {
  if (onDelete !== undefined && !(OnDeleteItems as readonly string[]).includes(onDelete)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-on-delete',
      `onDelete is keep, mark, cascade or restrict, not ${onDelete}`,
      {
        onDelete,
        hint: 'onDelete says what a deleted source does to the records that embed it; only four behaviors exist.',
        fix: "Set onDelete: 'keep', 'mark', 'cascade' or 'restrict', or leave it out ('keep', or the entity's onDelete on a relation).",
      },
    );
  }
}

function checkEntity(options: EntityOptions): void {
  checkOnDelete(options.onDelete);
  const traits = options.traits ?? [];
  const problem = traits.some((t) => (t as string) !== 'immutable')
    ? `traits holds only immutable; ${traits.join(', ')} given (tree is derived from a parent relation)`
    : new Set(traits).size !== traits.length
      ? 'a trait is named once'
      : traits.includes('immutable') && options.softDelete === true
        ? 'an immutable entity has no trash: softDelete cannot be true'
        : undefined;
  if (problem !== undefined) {
    throw new DeveloperError('leyyo.entity.invalid-traits', problem, {
      traits,
      hint: 'Only a trait that changes what runs is written in @Entity; the others are derived from the fields. An immutable record is never deleted, so it has no trash.',
      fix: "@Entity(FQN, { traits: ['immutable'] }), without softDelete.",
    });
  }
  for (const [key, spec] of Object.entries(options.lookup ?? {})) {
    const given = spec as Partial<LookupCompute> | undefined;
    if (
      !(LookupKeyItems as readonly string[]).includes(key) ||
      typeof given?.compute !== 'function' ||
      !Array.isArray(given.from) ||
      given.from.length === 0 ||
      !given.from.every((f) => typeof f === 'string' && f !== '')
    ) {
      throw new DeveloperError(
        'leyyo.entity.invalid-lookup',
        `lookup maps name, icon, color, bgColor or url to { from, compute }; ${key} is not one`,
        {
          key,
          hint: 'A lookup has the fixed fields id and name, and a display lookup icon, color, bgColor and url; each computed one is a function of the document with the fields it reads, so the lookup is read with only those.',
          fix: "Use one of the keys with the fields it reads: @Entity(fqn, { lookup: { name: { from: ['first', 'last'], compute: (d) => `${d.first} ${d.last}` } } }).",
        },
      );
    }
  }
  const isolation = options.isolation ?? [];
  if (!isolation.every((n) => NAME.test(n)) || new Set(isolation).size !== isolation.length) {
    throw new DeveloperError(
      'leyyo.entity.invalid-isolation',
      'Isolation names are distinct camelCase field names',
      {
        isolation,
        hint: 'Isolation names are field names of every record and parts of its keys, so each is a camelCase name and appears once.',
        fix: "List distinct camelCase field names: @Entity(fqn, { isolation: ['tenant'] }).",
      },
    );
  }
  checkMode(options.mode);
  const policy = options.unknownFields;
  if (policy !== undefined && !(UnknownFieldPolicyItems as readonly string[]).includes(policy)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-unknown-fields',
      'unknownFields is preserve, strip or reject',
      {
        unknownFields: policy,
        hint: 'unknownFields says what happens to stored fields the entity does not declare; only three policies exist.',
        fix: "Set unknownFields: 'preserve', 'strip' or 'reject', or leave it out ('preserve').",
      },
    );
  }
  for (const name of options.dateParts ?? []) {
    if (!(['createdAt', 'updatedAt'] as readonly string[]).includes(name)) {
      throw new DeveloperError(
        'leyyo.entity.invalid-date-parts',
        `dateParts lists createdAt or updatedAt, not ${name}`,
        {
          name,
          hint: 'dateParts of @Entity covers only the system dates; a field of the entity takes @DateParts() itself.',
          fix: "Write dateParts: ['createdAt'] or ['createdAt', 'updatedAt']; put @DateParts() on your own date fields.",
        },
      );
    }
  }
  const waitMs = options.trashRetentionMs;
  if (waitMs !== undefined && (!Number.isSafeInteger(waitMs) || waitMs < 0)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-trash-retention',
      'trashRetentionMs is a non-negative integer',
      {
        trashRetentionMs: waitMs,
        hint: 'trashRetentionMs counts the milliseconds a record marked deleted waits before it is removed for good.',
        fix: 'Set a whole number of milliseconds, e.g. trashRetentionMs: 300000, or leave it out to take TrashSettings.retentionMs.',
      },
    );
  }
  const { schema, upgrades } = options;
  if (schema !== undefined && (!Number.isSafeInteger(schema) || schema < 1)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-schema',
      'The schema version is a positive integer',
      {
        schema,
        hint: 'Schema versions count up from 1; documents of an older version are upgraded step by step when read.',
        fix: 'Set schema: 2 (or higher) together with upgrades for every version above 1, or leave both out.',
      },
    );
  }
  const steps = Object.keys(upgrades ?? {}).map(Number);
  const expected = Array.from({ length: Math.max((schema ?? 1) - 1, 0) }, (_v, i) => i + 2);
  if (
    steps.length !== expected.length ||
    !expected.every((v) => steps.includes(v) && typeof upgrades?.[v] === 'function')
  ) {
    throw new DeveloperError(
      'leyyo.entity.invalid-upgrades',
      'upgrades has one function for every version from 2 to the schema version',
      {
        schema,
        upgrades: steps,
        hint: 'A document is upgraded one version at a time, so every version above 1 up to the schema needs its step.',
        fix: 'Give one function per version: @Entity(fqn, { schema: 3, upgrades: { 2: (d) => { ... }, 3: (d) => { ... } } }).',
      },
    );
  }
}

const entityDef = builtin(FQN.of('Entity'), () =>
  registry.define<EntityOptions, 'class'>({
    fqn: FQN.of('Entity'),
    targets: ['class'],
    category: 'entity',
    tags: [ENTITY_TAG],
    inherit: 'none',
    validate: checkEntity,
  }),
);

/**
 * Makes the class an entity with an FQN, from the namespace of the package:
 * `@Entity(FQN, { isolation: ['tenant'] })` adds the class name (`FQN.of('Other')` for another).
 * @throws {DeveloperError} `leyyo.entity.invalid-isolation`, `invalid-mode`, `invalid-unknown-fields`,
 * `invalid-schema`, `invalid-upgrades`, `invalid-date-parts`, `invalid-trash-retention`.
 */
export const Entity = entityDef.factory(
  (fqn: string | Namespace, options: EntityOptions = {}): UniversalDecorator<'class'> =>
    (value, context) => {
      entityDef.decorate(options)(value, context);
      const name = classFqnOf(fqn, context.name, '@Entity');
      context.addInitializer(function (this: unknown) {
        setFqn(this as object, name);
        stereotypes.$leyyo.mark(this as object, 'dto', { sub: 'entity' });
        declareSystemFields(this as AnyClass);
      });
    },
);

/**
 * The system fields every stored record carries (the leyyo rule `pag.3`), by their type; the
 * repository writes them, so they are `@ServerSet` and an input never sets them. `createdBy` and
 * `updatedBy` hold who wrote as stored, a `SysUserDto` (a named type in GraphQL and OpenAPI); the
 * routes of `@leyyo/entity-http` send them as lookups. The hidden ones (`_trashId`, `_schema`, `_auth`) are no field.
 */
const SYSTEM_FIELDS: readonly (readonly [string, TypeInput])[] = [
  ['createdAt', 'leyyo.core.PlainText | undefined'],
  ['createdBy', unionType(toNode(SysUserDto), refType('undefined'))],
  ['updatedAt', 'leyyo.core.PlainText | undefined'],
  ['updatedBy', unionType(toNode(SysUserDto), refType('undefined'))],
  ['_revision', 'leyyo.core.Integer | undefined'],
];

/**
 * Declares the system fields on an entity class that does not declare them itself, so a handler
 * that answers with a record (`repo.insert(...)`) sends them instead of dropping them with a
 * warning. Called once the class is defined, through the protocol of a TC39 field decorator.
 */
function declareSystemFields(cls: AnyClass): void {
  const added = new Set<string>();
  addedSystemFields.set(cls, added);
  const metadata = (cls as { [Symbol.metadata]?: DecoratorMetadataObject | null })[Symbol.metadata];
  if (metadata === undefined || metadata === null) {
    return;
  }
  for (const [name, type] of SYSTEM_FIELDS) {
    if (registry.decoratorsOf(cls, { def: Field, member: name }).length > 0) {
      continue;
    }
    const context = {
      kind: 'field',
      name,
      static: false,
      private: false,
      metadata,
      access: { has: () => false, get: () => undefined, set: () => undefined },
      addInitializer: () => undefined,
    } as unknown as ClassFieldDecoratorContext;
    ServerSet()(undefined, context);
    Field(type)(undefined, context);
    added.add(name);
  }
}

/** The system fields `@Entity` declared on each class (not the ones the class declares itself). */
const addedSystemFields = new WeakMap<AnyClass, ReadonlySet<string>>();

/**
 * Whether `name` is a system field `@Entity` declared on `cls` (`createdAt`, `_revision`, ...): a
 * field of every record, not of the entity, so the checks of the entity's own fields skip it.
 */
export function isSystemField(cls: AnyClass, name: string): boolean {
  return addedSystemFields.get(cls)?.has(name) === true;
}

/**
 * The system fields `@Entity` declared on `cls`, for the input DTOs made from an entity class,
 * which leave them out (the repository writes them).
 */
export function systemFieldsOf(cls: AnyClass): readonly string[] {
  return [...(addedSystemFields.get(cls) ?? [])];
}

/** Options of `@EntityPart`. */
export interface EntityPartOptions {
  /** The entity the part is added to. */
  readonly of: AnyClass;
  /**
   * Where the part is in the record: camelCase names joined with dots (`extensions.doorEng`). No
   * other part uses the path, nor a path inside it or above it.
   */
  readonly at: string;
  /** The mode of the part's relations and enums that set none; the entity's when missing. */
  readonly mode?: RefMode;
}

const entityPartDef = builtin(FQN.of('EntityPart'), () =>
  registry.define<EntityPartOptions, 'class'>({
    fqn: FQN.of('EntityPart'),
    targets: ['class'],
    category: 'entity',
    inherit: 'none',
    validate: (o) => {
      checkMode(o.mode);
    },
  }),
);

/**
 * Adds the fields of the class to an entity, under a path, without a change in the entity's code:
 * `@EntityPart(FQN, { of: Part, at: 'extensions.doorEng' })` on a class of another package. In it
 * `@Relation`, `@Enum`, `@Filterable`, `@Sortable`, `@Immutable`, `@Unique` and `@Derived` work as
 * on the entity itself; the field `widthCm` is filtered and sorted by as
 * `extensions.doorEng.widthCm`. The other decorators of an entity's fields are refused. The part
 * may be missing in a record; its required fields count only where it is there. `from` and `with`
 * name fields of the part, and `compute` gets the part, not the record.
 *
 * The module of the part is imported before anything reads the entity (its `EntityApi`, its
 * controllers, the first use of its repository).
 * @throws {DeveloperError} `leyyo.entity.invalid-part`, `leyyo.entity.late-part`,
 * `leyyo.entity.invalid-mode`.
 */
export const EntityPart = entityPartDef.factory(
  (fqn: string | Namespace, options: EntityPartOptions): UniversalDecorator<'class'> => {
    const decorate = entityPartDef.decorate(options);
    return (value, context) => {
      decorate(value, context);
      const name = classFqnOf(fqn, context.name, '@EntityPart');
      context.addInitializer(function (this: unknown) {
        setFqn(this as object, name);
        stereotypes.$leyyo.mark(this as object, 'dto');
        entityParts.add(options.of, registry.has(options.of, entityDef), {
          cls: this as AnyClass,
          path: options.at,
          ...(options.mode === undefined ? {} : { mode: options.mode }),
        });
      });
    };
  },
);

/** The field decorators that work in an entity part too (`@EntityPart`). */
const PART_FIELDS: readonly string[] = [
  'Derived',
  'Enum',
  'Filterable',
  'Immutable',
  'PlainId',
  'Relation',
  'Sortable',
  'Unique',
];

function fieldDef<O>(name: string, validate?: (options: O) => void): DecoratorDef<O, 'field'> {
  const fqn = `leyyo.entity.${name}`;
  return builtin(fqn, () =>
    registry.define<O, 'field'>({
      fqn,
      targets: ['field'],
      category: 'entity',
      requiresClass: PART_FIELDS.includes(name) ? [entityDef, entityPartDef] : [entityDef],
      ...(validate === undefined ? {} : { validate }),
    }),
  );
}

/** Options of `@Filterable`. */
export interface FilterableOptions {
  /**
   * `matches` takes a regular expression (`/.../`) on the field too, not only a `*` `?` pattern.
   * Off by default: an expression from a caller runs in the database (PostgreSQL `~`,
   * `REGEXP_LIKE`, `$regex` of MongoDB), most of them on a backtracking engine. So a caller's
   * expression has at most 100 characters and stays in a subset whose matching is linear in the
   * text on every engine, anything else being `InvalidFilterError`: literal characters, `.`,
   * `\d` `\w` `\s` (and `\D` `\W` `\S`), punctuation after a backslash, classes (`[a-z0-9_]`,
   * `[^,;]`), one repeat after a character (`?`, `*`, `+`, `{n}`, `{n,}`, `{n,m}`, numbers up to
   * 100), `^` as the first and `$` as the last character. No groups, alternatives,
   * backreferences, lookarounds, lazy or possessive repeats; at most one of `*`, `+` and `{n,}`,
   * and only after a leading `^`; the `?` and `{n,m}` repeats vary in at most 16 ways together; a
   * match takes at most 100 characters besides the `*` (`/^AB-\d{1,4}$/`, `/^al.*$/`, `/err/`).
   * In the process such an expression runs as a state machine, never on the engine of
   * JavaScript. The document stores take it because the repository allows it on the condition
   * (`isRegexAllowed`).
   */
  readonly isRegex?: boolean;
  /**
   * The field is in the filter row of its list by default; the others are offered to add. Only
   * for the front end: it is written into the JSON Schema (`x-leyyo.filter.isFavorite`).
   */
  readonly isFavorite?: boolean;
}

/** Options of `@DataSubject`. */
export interface DataSubjectOptions {
  /** What the erasure of the person does to the record. */
  readonly onErase: OnErase;
  /** Why the records stay; needed for `keep`. It stands in the report of every erasure. */
  readonly reason?: string;
  /**
   * The FQN of the person's entity, for a field that is no relation (`customerId: string`); a
   * relation says it by its target, and `id` is the person's own record.
   */
  readonly of?: string;
  /**
   * The values an anonymized record gets instead of the cleared ones, by field; needed for a
   * personal field that is required: `{ email: 'erased@example.invalid' }`.
   */
  readonly values?: Readonly<Record<string, unknown>>;
}

/** Options of `@KeepHistory`. */
export interface KeepHistoryOptions {
  /**
   * Why a history keeps the value: the developer's reason, for a review. It stands in the manifest
   * and in the announced model (`EntityModelInfo.history`), never in an event.
   */
  readonly reason: string;
}

const filterableDef = fieldDef<FilterableOptions | undefined>('Filterable');
const sortableDef = fieldDef<undefined>('Sortable');
const ignoreHistoryDef = fieldDef<undefined>('IgnoreHistory');
const maskHistoryDef = fieldDef<undefined>('MaskHistory');
const keepHistoryDef = fieldDef<KeepHistoryOptions>('KeepHistory', (o) => {
  if (typeof o.reason !== 'string' || o.reason.trim() === '') {
    throw new DeveloperError(
      'leyyo.entity.keep-history-without-reason',
      '@KeepHistory needs the reason why a history keeps the value',
      {
        hint: 'A secret in a history outlives the record and is read by more people than it; whoever reviews that must find why.',
        fix: "Say it in the mark: @KeepHistory({ reason: 'support proves which door code was valid on a day' }); without a reason leave the mark out, and a @Secret value is not written.",
      },
    );
  }
});
const dataSubjectDef = fieldDef<DataSubjectOptions>('DataSubject', (o) => {
  if (!(OnEraseItems as readonly string[]).includes(o.onErase)) {
    throw new DeveloperError(
      'leyyo.entity.data-subject',
      `@DataSubject takes onErase remove, anonymize or keep, not ${o.onErase}`,
      {
        hint: 'It says what the erasure of the person does to the record.',
        fix: "Write @DataSubject({ onErase: 'remove' }), 'anonymize', or 'keep' with a reason.",
      },
    );
  }
  if (o.onErase === 'keep' && (typeof o.reason !== 'string' || o.reason.trim() === '')) {
    throw new DeveloperError(
      'leyyo.entity.data-subject',
      '@DataSubject with keep needs the reason why the records stay',
      {
        hint: 'The person asked for their data to go; whoever answers them must say why this part stays.',
        fix: "Say it in the mark: @DataSubject({ onErase: 'keep', reason: 'invoices are kept for 10 years by law' }).",
      },
    );
  }
});
const inEventDef = fieldDef<undefined>('InEvent');
const inListDef = fieldDef<undefined>('InList');
const plainIdDef = fieldDef<undefined>('PlainId');
const clonableDef = fieldDef<undefined>('Clonable');
const immutableDef = fieldDef<undefined>('Immutable');
const searchDef = fieldDef<{ readonly level: SearchLevel }>('Search', (o) => {
  if (!(SearchLevelItems as readonly string[]).includes(o.level)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-search',
      `A search level is high or middle, not ${o.level}`,
      {
        level: o.level,
        hint: 'The search document has two levels: high (names, codes) and middle; the lookup search looks at both.',
        fix: "Write @Search('high') or @Search('middle').",
      },
    );
  }
});
const i18nDef = fieldDef<undefined>('I18n');
const inLookupDef = fieldDef<{ readonly key: LookupKey }>('InLookup', (o) => {
  if (!(LookupKeyItems as readonly string[]).includes(o.key)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-lookup',
      `A lookup field is name, icon, color, bgColor or url, not ${o.key}`,
      {
        key: o.key,
        hint: 'A lookup has the fixed fields id and name, and a display lookup icon, color, bgColor and url; @InLookup fills one of them.',
        fix: "Write @InLookup('name'), @InLookup('icon'), @InLookup('color'), @InLookup('bgColor') or @InLookup('url').",
      },
    );
  }
});

/**
 * The field may be used in the conditions of a list filter. A condition takes only the operators
 * and the values of the field's `@Field` type (the leyyo rule `pag.2.5`): a text `starts`, `gt` or
 * `in` with texts, a number `gt` or `in` with numbers, a boolean `true` or `false`, an array
 * `includes` or `intersects`, an object `exists`; others are `InvalidFilterError`. A field of
 * `unknown` or of a union of several types has its values checked only. `matches` takes a `*` `?`
 * pattern of at most 100 characters; a regular expression (`/.../`) only with
 * `@Filterable({ isRegex: true })`. The JSON Schema of the field says so, for the filter row of a
 * front end: `x-leyyo: { filter: { ops, isFavorite?, isRegex? } }`, `ops` the operators of its
 * type (left out when its type does not say them).
 */
export const Filterable = filterableDef.factory(
  (options?: FilterableOptions): UniversalDecorator<'field'> => {
    const decorate = filterableDef.decorate(options);
    return (value, context) => {
      decorate(value, context);
      listInfo.decorate(context);
    };
  },
);
/** The field may be used to sort a list; its JSON Schema says so (`x-leyyo.list.isSortable`). */
export const Sortable = sortableDef.factory((): UniversalDecorator<'field'> => {
  const decorate = sortableDef.decorate();
  return (value, context) => {
    decorate(value, context);
    listInfo.decorate(context);
  };
});
/**
 * The values of the field stay out of the lifecycle events of its record (`EntityEventData.values`),
 * so a reader that keeps a history (`entities.hook({ lifecycle: { hasValues: true } })`) never gets
 * them; the field is still named when it changed (`fields`). For a value no history needs: a
 * counter, a large text, an embedding. Without the mark every declared field goes there, a `@Pii`
 * or `@Encrypted` one protected; a `@Secret` one does not, it behaves as if it had this mark.
 */
export const IgnoreHistory = ignoreHistoryDef.factory(() => ignoreHistoryDef.decorate());
/**
 * A reader that keeps a history gets `***` in place of every value of the field, marked
 * `isMasked`, so it shows that a value was there and never writes the mask back when it restores a
 * record. For a `@Secret`, `@Pii` or `@Encrypted` field whose value no history may hold.
 */
export const MaskHistory = maskHistoryDef.factory(() => maskHistoryDef.decorate());
/**
 * The values of a `@Secret` field (or of a field whose DTO holds one) go to a reader that keeps a
 * history, protected (`isProtected`), for the reason given: `@KeepHistory({ reason: '...' })`.
 * Without it a secret is not written there. On a `@Pii` or `@Encrypted` field, which goes there
 * protected anyway, it only says why; refused on a field without any of them.
 */
export const KeepHistory = keepHistoryDef.factory((options: KeepHistoryOptions) =>
  keepHistoryDef.decorate(options),
);
/**
 * The value of the field goes in every lifecycle event of its record (`EntityEventData.current`),
 * also when it did not change, so a subscriber filters and decides without reading the record
 * back; a changed one goes with its old value too (`previous`). For the few plain fields others
 * decide by (a status, a type, a location); every other field sends only its name when it changed.
 * The mark alone writes no event: one is written when something reads it (`entities.hook({
 * lifecycle })`). Refused on a `@Pii`, `@Secret` or `@Encrypted` field, since the value goes in
 * clear, and on one that is not stored. Removing the mark breaks the subscribers that read it.
 */
export const InEvent = inEventDef.factory(() => inEventDef.decorate());
/**
 * The field is sent by a list that names no fields (`fields` of the leyyo rule `pag.2.3`): the
 * columns of the entity's list, with `id`. An entity without any sends whole records. Its JSON
 * Schema says so (`x-leyyo.list.isDefault`).
 */
export const InList = inListDef.factory((): UniversalDecorator<'field'> => {
  const decorate = inListDef.decorate();
  return (value, context) => {
    decorate(value, context);
    listInfo.decorate(context);
  };
});
/**
 * The field is an id of something that is no entity of this service (a payment provider's
 * customer id, a write of a journal, an id of another product): a plain text on purpose, so the
 * start leaves out its warning "a plain text field ends with Id; is it a relation?". A record of
 * an entity is referred to with `@Relation`, which keeps its ref current and its deletes.
 */
export const PlainId = plainIdDef.factory(() => plainIdDef.decorate());
/** The field is copied when a record is cloned. */
export const Clonable = clonableDef.factory(() => clonableDef.decorate());
/**
 * The field is written by `insert` and never changed after (an order number, a code): `update`,
 * `replace` and `upsert` refuse another value with `FieldNotWritableError`, unless the caller has
 * the permission `glo:set-immutable` or `<entity FQN>:set-immutable`.
 */
export const Immutable = immutableDef.factory(() => immutableDef.decorate());
/**
 * The field goes into the record's search document at a level: `@Search('high')` (names, codes),
 * `@Search('middle')`; the lookup search looks at these two, a list search at every text. On a
 * relation the target's name is searched (`brand.name`). An entity without such fields sends no
 * search documents and refuses a search text.
 */
export const Search = searchDef.factory((level: SearchLevel) => searchDef.decorate({ level }));
/** The value is an I18n map, flattened to the caller's language in views and lookups. */
export const I18n = i18nDef.factory((): UniversalDecorator<'field'> => {
  const decorate = i18nDef.decorate();
  return (value, context) => {
    decorate(value, context);
    i18nInfo.decorate(context);
  };
});
/**
 * The field fills a key of the entity's lookup (`{ id, name }`, with `icon`, `color`, `bgColor` and
 * `url` a `DisplayLookup`): a text, or an I18n text for `name`. Without a name the lookup takes the
 * `name` field, else the id. A display key puts the entity on `DisplayLookup`; without one its
 * lookup is a `BaseLookup`.
 */
export const InLookup = inLookupDef.factory((key: LookupKey) => inLookupDef.decorate({ key }));

const relationDef = fieldDef<RelationDefinition>('Relation', (o) => {
  checkMode(o.mode);
  checkOnDelete(o.onDelete);
  if (typeof o.target !== 'function') {
    throw new DeveloperError(
      'leyyo.entity.invalid-relation',
      'A relation takes its target as a function or as the FQN of an entity',
      {
        hint: 'The target is read later through a function, so entities may refer to each other before both classes exist.',
        fix: "Pass an arrow function that returns the class, @Relation(() => Brand), not @Relation(Brand); an entity of another service may be named by its FQN: @Relation('velo.tax.TaxCode').",
      },
    );
  }
  if (o.role !== undefined && !(RelationRoleItems as readonly string[]).includes(o.role)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-role',
      `The role of a relation is parent or peer, not ${o.role}`,
      {
        role: o.role,
        hint: 'The role says, seen from the record that holds the relation, whether its target owns it (parent) or is only associated (peer).',
        fix: "Set role: 'parent' or role: 'peer', or leave it out (peer).",
      },
    );
  }
  if (o.role === 'parent' && o.isMany === true) {
    throw new DeveloperError(
      'leyyo.entity.invalid-role',
      'A parent relation holds one parent, not many',
      {
        hint: 'A record has at most one owner; a record of many owners would go with any one of them.',
        fix: "Drop isMany from the parent relation, or make it role: 'peer'.",
      },
    );
  }
  const depth = o.cycleDepth;
  if (depth !== undefined && (!Number.isSafeInteger(depth) || depth < 0)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-cycle-depth',
      'cycleDepth is a non-negative integer',
      {
        cycleDepth: depth,
        hint: 'cycleDepth counts how many levels of the same entity are expanded on a cycle; it is a whole number from 0.',
        fix: 'Set a whole number, e.g. @Relation(() => Category, { cycleDepth: 2 }), or leave it out (0).',
      },
    );
  }
});

/**
 * A relation to another entity, stored as its ref: `@Relation(() => Brand, { mode: 'current' })`.
 * An entity of another service may be named by its FQN, `@Relation('velo.tax.TaxCode')`, so this
 * service needs no class of it: the ref holds the `id` and the nested refs of the interface
 * `velo.tax.TaxCodeRef` that `leyyo extract` recorded, and the entity is read through its `@Remote`
 * (`lookupSources.remote('velo.tax.TaxCode', ...)`). Once this process has loaded a class
 * with that FQN, the relation is to that class, as with a function.
 * Its kind follows from the options, never given: alone `many-to-one`, with `@Unique()` (without
 * `with`) `one-to-one`, with `isMany` `many-to-many`. The JSON Schema of the field says so:
 * `x-leyyo: { relation: { target, kind, role } }`.
 * @throws {DeveloperError} `leyyo.entity.invalid-mode`, `invalid-relation`, `invalid-cycle-depth`,
 * `invalid-role`.
 */
export const Relation = relationDef.factory(
  (
    target: (() => AnyClass) | string,
    options: RelationOptions = {},
  ): UniversalDecorator<'field'> => {
    if (typeof target === 'string' && !(target.includes('.') && isValidFqn(target))) {
      throw new DeveloperError(
        'leyyo.entity.invalid-relation',
        `A relation names its target by the full FQN, not by "${target}"`,
        {
          target,
          hint: 'A bare class name is not unique across services; the FQN is what the owner gives in @Entity.',
          fix: `Give the FQN of the owner: @Relation('velo.sales.${target}').`,
        },
      );
    }
    // Made at once, so wrong options fail when the factory is called.
    const decorate = relationDef.decorate({
      ...options,
      target: typeof target === 'string' ? (): AnyClass => namedTargets.of(target) : target,
    });
    return (value, context) => {
      decorate(value, context);
      relationInfo.decorate(context);
    };
  },
);

const inverseDef = fieldDef<InverseDefinition>('Inverse', (o) => {
  if (typeof o.target !== 'function' || typeof o.field !== 'string' || !NAME.test(o.field)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-inverse',
      'An inverse takes its target as a function and the name of the target field',
      {
        field: o.field,
        hint: 'The target is read later through a function, so entities may refer to each other; the field is the relation of the target back to this entity.',
        fix: "@Inverse(() => Order, 'company'), not @Inverse(Order, 'company').",
      },
    );
  }
});

/**
 * The side of a relation that is not stored: `@Inverse(() => Order, 'company') orders` on
 * `Company`, where `Order.company` holds the ref. It mirrors that relation's kind
 * (`one-to-many` for a `many-to-one`) and role, so documents, diagrams and computed fields know
 * it; nothing is written or read for it. It carries no `@Field` and no other entity decorator.
 * The start (`entityMeta.verify`) refuses an inverse whose target field is no relation back to
 * this entity.
 * @throws {DeveloperError} `leyyo.entity.invalid-inverse`.
 */
export const Inverse = inverseDef.factory((target: () => AnyClass, field: string) =>
  inverseDef.decorate({ target, field }),
);

const enumDef = fieldDef<EnumDefinition>('Enum', (o) => {
  checkMode(o.mode);
  if (o.keys.length === 0 || !o.keys.every((k) => typeof k === 'string' && k !== '')) {
    throw new DeveloperError(
      'leyyo.entity.invalid-enum',
      'An enum has at least one non-empty key',
      {
        hint: 'An enum value is stored as { id: key }, so the field needs the list of its keys, each a non-empty text.',
        fix: 'Pass the literal list of the values: @Enum(OrderStatusItems).',
      },
    );
  }
});

/**
 * An enum value, stored as `{ id: key }`: `@Enum(StatusItems)`.
 * @throws {DeveloperError} `leyyo.entity.invalid-mode`, `invalid-enum`.
 */
export const Enum = enumDef.factory((keys: readonly string[], options: EnumOptions = {}) =>
  enumDef.decorate({ ...options, keys }),
);

const uniqueDef = fieldDef<UniqueOptions>('Unique', (o) => {
  if (o.isCode === true && (o.with ?? []).length > 0) {
    throw new DeveloperError('leyyo.entity.invalid-code', 'A code is unique on its own', {
      with: o.with,
      hint: 'Callers send a code instead of the id, so the code alone must find one record.',
      fix: 'Use @Unique({ isCode: true }) without with, or drop isCode for a value unique only with other fields.',
    });
  }
});

/**
 * The value is unique within the isolation, alone or together with the fields in `with`;
 * `@Unique({ isCode: true })` lets callers send it instead of the id.
 * @throws {DeveloperError} `leyyo.entity.invalid-code`.
 */
export const Unique = uniqueDef.factory((options: UniqueOptions = {}) =>
  uniqueDef.decorate(options),
);

const polymorphicDef = fieldDef<PolymorphicOptions>('Polymorphic', (o) => {
  const invalid = (message: string, hint: string, fix: string): never => {
    throw new DeveloperError('leyyo.entity.invalid-polymorphic', message, {
      role: o.role,
      onDelete: o.onDelete,
      hint,
      fix,
    });
  };
  if (o.role !== undefined && !(RelationRoleItems as readonly string[]).includes(o.role)) {
    invalid(
      `The role of a polymorphic relation is parent or peer, not ${o.role}`,
      'The role says, seen from the record that holds the field, whether the record it names owns it (parent) or is only associated (peer).',
      "Set role: 'parent' or role: 'peer', or leave it out (peer).",
    );
  }
  checkOnDelete(o.onDelete);
  if (o.role === 'parent' && o.isMany === true) {
    invalid(
      'A polymorphic parent holds one parent, not many',
      'A record has at most one owner, stored as one URN text; a record of many owners would go with any one of them.',
      "Drop isMany from the parent, or make it role: 'peer'.",
    );
  }
  if (o.onDelete !== undefined && o.role !== 'parent') {
    invalid(
      'onDelete of a polymorphic relation is only for a parent',
      'A peer polymorphic relation follows nothing and keeps its value when the record goes; only a parent is trashed with its parent.',
      "Add role: 'parent', or drop onDelete.",
    );
  }
  if (o.onDelete === 'mark') {
    invalid(
      'A polymorphic parent is kept, cascaded or restricted, never marked',
      'A mark writes the trash id into the stored ref; a parent is stored as a URN text, which has no place for it, and a view names a gone parent ?{id} anyway.',
      "Use onDelete: 'cascade' (the default), 'keep' or 'restrict'.",
    );
  }
  if (o.targets !== undefined && typeof o.targets !== 'function') {
    invalid(
      'The targets of a polymorphic relation are given as a function',
      'The entities may be defined after the field, so the list is read when it is used, like the target of @Relation.',
      "@Polymorphic({ role: 'parent', targets: () => [Order, Product] }).",
    );
  }
});

/**
 * A relation to a record of any entity, e.g. what a notification is about: `@Polymorphic()`,
 * stored as `{ entity, id }` (`RecordRef`); going out it gets the lookup of its record. It follows
 * nothing (historical) and a deleted record leaves it as it is.
 *
 * With `role: 'parent'` the record is the owner of this one (a comment of an order, of a product,
 * ...): a text field holding the URN of the parent (`urnTool.of(fqn, id)` of `@leyyo/core`,
 * `velo:shop:Order:42`), so the children of a parent are found by one equality on one indexed
 * field (`where: [{ name: 'parent', op: 'eq', values: [urn] }]`). A write takes the URN of a
 * target entity (`targets`, else every entity the service knows) with exactly one part, its id or
 * code, and stores it with the id; the deletion of the parent cascades to it unless
 * `onDelete: 'keep'` or `'restrict'`. Going out it stays the URN.
 *
 * Either way the record is in the owner's isolation or global, so a URN carries the id only, never
 * the isolation values: the child's own isolation names the parent's.
 * @throws {DeveloperError} `leyyo.entity.invalid-polymorphic`, `invalid-on-delete`.
 */
export const Polymorphic = polymorphicDef.factory(
  (options: PolymorphicOptions = {}): UniversalDecorator<'field'> => {
    // Made at once, so wrong options fail when the factory is called.
    const decorate = polymorphicDef.decorate(options);
    return (value, context) => {
      decorate(value, context);
      const isShown = options.role === 'parent' || options.targets !== undefined;
      if (isShown) {
        polymorphicInfo.decorate(context, {
          role: options.role ?? 'peer',
          ...(options.targets === undefined ? {} : { targets: options.targets }),
        });
      }
    };
  },
);

const fileRelationDef = fieldDef<FileRelationOptions>('FileRelation', (o) => {
  if (o.custom !== undefined && (typeof o.custom !== 'function' || o.isWrapped !== true)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-file-relation',
      'The custom values of a file relation are of a wrapped file, given as a function of their DTO',
      {
        hint: 'Only a wrapped file ({ lookup, custom }) has values of its use; custom names their DTO lazily, like the target of @Relation.',
        fix: '@FileRelation({ isWrapped: true, custom: () => Caption }).',
      },
    );
  }
  if (o.hook !== undefined && !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(o.hook)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-file-relation',
      `A file relation names its file hook in kebab-case, not ${o.hook}`,
      {
        hook: o.hook,
        hint: 'The hook is looked up by its name in fileHooks of @leyyo/file, whose names are kebab-case.',
        fix: "@FileRelation({ hook: 'images' }), or leave hook out for main.",
      },
    );
  }
});

/**
 * A file of the file service behind a file hook of `@leyyo/file`, stored as its ref
 * (`FileRef`, `{ id }`), a list of them (`isMany`), or wrapped with the values of its use in the
 * record (`isWrapped`: `{ lookup: { id }, custom }`): `@FileRelation()`. A write checks that the
 * files it gains exist and claims them, the ones it loses are released, a removed record releases
 * them all (`entity.files-changed` through the outbox); reads give the file's `FileLookup`. The
 * entity's service needs the hook attached at its start.
 * @throws {DeveloperError} `leyyo.entity.invalid-file-relation`.
 */
export const FileRelation = fileRelationDef.factory(
  (options: FileRelationOptions = {}): UniversalDecorator<'field'> => {
    // Made at once, so wrong options fail when the factory is called.
    const decorate = fileRelationDef.decorate(options);
    return (value, context) => {
      decorate(value, context);
      fileInfo.decorate(context, {
        isMany: options.isMany === true,
        isWrapped: options.isWrapped === true,
        ...(options.custom === undefined ? {} : { custom: options.custom }),
      });
    };
  },
);

const derivedDef = fieldDef<DerivedDefinition>('Derived', (o) => {
  if (o.from.length === 0) {
    throw new DeveloperError(
      'leyyo.entity.invalid-derived',
      'A derived field names the fields it comes from',
      {
        hint: 'A write of one of the from fields computes the value again; without them it would never be computed.',
        fix: "List the source fields: @Derived((d) => slug(d.name), { from: ['name'] }).",
      },
    );
  }
  if (o.when !== undefined && !(DerivedWhenItems as readonly string[]).includes(o.when)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-derived',
      `when is insert, always, if-empty or read, not ${o.when}`,
      {
        when: o.when,
        hint: 'when says on which writes the value is computed and stored, or read for one computed while an answer is made; only four choices exist.',
        fix: "Set when: 'insert', 'always', 'if-empty' or 'read', or leave it out ('always').",
      },
    );
  }
});

/**
 * A value computed from other fields: `@Derived((d) => slug(d.name), { from: ['name'], when: 'insert' })`.
 * With `when: 'read'` it is never stored: it is computed while an answer is made, only when the
 * answer holds it (the whole record, or `fields` naming it; its `from` fields are read for it), a
 * value in a write body is ignored, and it can be neither filtered nor sorted by
 * (`@Derived((d) => yearsSince(d.birthDate), { from: ['birthDate'], when: 'read' })` for `age`).
 * On a developer machine and in tests a field `compute` reads but `from` does not name is
 * `leyyo.entity.derived-undeclared` (`derivedCheck`, entity-870).
 * @throws {DeveloperError} `leyyo.entity.invalid-derived`.
 */
export const Derived = derivedDef.factory(
  (
    compute: (doc: EntityDocument) => unknown,
    options: DerivedOptions,
  ): UniversalDecorator<'field'> => {
    // Checked when called, before it is applied.
    const decorate = derivedDef.decorate({ ...options, compute });
    return (value, context) => {
      decorate(value, context);
      // Never stored: a write body never sets it, and documents mark it read-only (entity-828).
      if (options.when === 'read') {
        ServerSet()(value, context);
      }
    };
  },
);

/** Options of `@Encrypted`. */
export interface EncryptedOptions {
  /**
   * The field is found by equality (protect-45): every write keeps a blind index of its value next
   * to the payload (`_blind.<field>`, an HMAC-SHA256 of the value's JSON text under a key of the
   * ring, `Protector.blind` of `@leyyo/protect`, narrowed by the entity, the field and the
   * isolation, never the record id), and a list filter of the field with `eq`, `in`, `not-eq` or
   * `not-in` looks for the indexes of the given values under every key not revoked
   * (`Protector.blindAll`); `null` and `undefined` filters read the field itself, every other
   * operator is refused (`FilterFieldError`), and so is a filter across isolations. Equal values
   * have equal indexes, so the store shows which records share a value; a field of few possible
   * values (a flag, a year) is not made searchable. Off by default. Records written before the
   * option get their index from `encryptStored`.
   */
  readonly isSearchable?: boolean;
  /**
   * Reads a stored value that is not encrypted as it is, instead of refusing it: only for the time
   * between the deploy that makes a field with stored values `@Encrypted` and the end of
   * `encryptStored`. Until it is removed, whoever can write to the store can plant a value of the
   * field unauthenticated, so the application warns at every start and with the count of the clear
   * values it reads (at most once a minute per field). A payload that does not open is refused all
   * the same, every write encrypts, and a record with a clear value is not cached. Off by default.
   */
  readonly acceptsClear?: boolean;
}

const encryptedDef = fieldDef<EncryptedOptions | undefined>('Encrypted');

/**
 * The value is stored encrypted and authenticated by `@leyyo/protect` (an optional peer, set up
 * with `ProtectEntity` of `@leyyo/protect-entity`): protected on every write with the nested
 * purposes `entity`, `record`, the entity FQN and the field, for an isolated entity one more per
 * isolation value (`tenant=t1`; a value too long for a purpose as its SHA-256, `tenant#sha256=...`)
 * and last the record id (`id=42`, or `id#sha256=...`), so a value copied to another field,
 * entity, tenant or record cannot be read; unprotected on every read. An older payload is still
 * read and gets the full chain at the record's next write or from `encryptStored`: one without
 * the record id (2026-12-02 to 2026-12-18); until then such a payload can still be moved
 * between records of the same tenant. With `isSearchable` it is found by equality through a blind
 * index (`EncryptedOptions`). A computed lookup key (`@Entity(fqn, { lookup })`)
 * reads the record without its `@Encrypted` and `@Secret` fields. Records in memory, views and hooks hold the clear value; the store and the cache hold
 * the payload. The field cannot be found, sorted, unique, searched, in the lookup or in a ref
 * (`@Filterable`, `@Sortable`, `@Unique`, `@Search`, `@InLookup`, `@Relation`, `@Enum`,
 * `@Polymorphic`, `@Exchange`, `@DateParts`): `leyyo.entity.encrypted-field` when the entity is
 * verified. An entity with such a field needs data protection
 * (`leyyo.entity.encrypted-without-protection`).
 */
export const Encrypted = encryptedDef.factory((options?: EncryptedOptions) =>
  encryptedDef.decorate(options),
);

const datePartsDef = fieldDef<undefined>('DateParts');

/**
 * The parts of the date (an ISO 8601 text) are stored next to it as a `DateDimension`: `saleDate` →
 * `saleDateParts: { dateKey, year, quarter, month, week, weekYear, day, dayOfWeek, hour }`, always
 * UTC. The repository writes them on every write; input for them is ignored.
 * @see ISO 8601
 */
export const DateParts = datePartsDef.factory(() => datePartsDef.decorate());

const exchangeDef = fieldDef<ExchangeOptions>('Exchange');

/**
 * An amount stored with its value in every exchange currency, as an `MoneyDimension`: clients
 * write `{ currency: { id }, amount }`, the repository adds `values` and `rateAt` at the rates of the
 * day of `at` (or of the write) and keeps them until the amount, the currency or that date changes:
 * `@Exchange({ at: 'saleDate' })`. The currencies and rates come from `entityContext.use({ exchange })`.
 */
export const Exchange = exchangeDef.factory((options: ExchangeOptions = {}) =>
  exchangeDef.decorate(options),
);

/** Options of `@Units`. */
export interface UnitsOptions {
  /** The kind of the units: `weight`, `length`, `volume` or `area`. */
  readonly kind: UnitKind;
}

const unitsDef = fieldDef<UnitsOptions>('Units', (options) => {
  if (!(UnitKindItems as readonly string[]).includes(options.kind)) {
    throw new DeveloperError(
      'leyyo.entity.invalid-units',
      `@Units takes a kind of ${UnitKindItems.join(', ')}, not ${options.kind}`,
      {
        kind: options.kind,
        hint: 'The units of a kind convert at fixed factors; the kinds are the literal UnitKind of @leyyo/entity-types.',
        fix: "Name one of the kinds: @Units('weight').",
      },
    );
  }
});

/**
 * A quantity stored with its value in every unit of its kind, as a `UnitDimension` (entity-654):
 * clients write `{ unit: { id: 'kg' }, quantity: 2 }`, the repository adds `values`, the quantity
 * in every unit of the kind at their fixed factors (`unitTable` of `@leyyo/entity`), so lists and
 * reports filter, sort and sum one unit (`weight.values.kg`) whatever unit each record was written
 * in: `@Units('weight')`. Like `@Exchange` without a day of rates.
 * @throws {DeveloperError} `leyyo.entity.invalid-units` for a kind that is not a `UnitKind`.
 */
export const Units = unitsDef.factory((kind: UnitKind) => unitsDef.decorate({ kind }));

/** Options of `@Rollup`. */
export interface RollupOptions {
  /**
   * The relation field of the counted entity that points to this one (`catalog` of `Product`);
   * `@Filterable`, as the records of a page are found by it.
   */
  readonly via: string;
  /** Which records count, as a filter's conditions (no sort); every record of `via` without it. */
  readonly where?: readonly FilterCondition[];
  /** How the records become one value, as a report's (`count`, `sum`, `avg`, `min`, `max`). */
  readonly fn: ReportFn;
  /** The `@Filterable` field of the counted entity `fn` works on; none for `count`. */
  readonly name?: string;
  /**
   * When it is computed: `read` (the default), while an answer is made, never stored; `always`,
   * stored in the record and computed again after every write of a counted record that moves its
   * `via`, its `name` or a field of `where` (entity-830). `insert` and `if-empty` of `@Derived`
   * mean nothing for a rollup.
   */
  readonly when?: 'read' | 'always';
}

/** The stored options of `@Rollup`. */
export interface RollupDefinition extends RollupOptions {
  /** The counted entity, lazily (it may be defined after this one). */
  readonly target: () => AnyClass;
}

const rollupDef = fieldDef<RollupDefinition>('Rollup', (o) => {
  const problem = !(ReportFnItems as readonly string[]).includes(o.fn)
    ? `fn is one of ${ReportFnItems.join(', ')}, not ${o.fn as string}`
    : o.fn !== 'count' && (o.name === undefined || o.name === '')
      ? `${o.fn} works on a field: name is required`
      : o.fn === 'count' && o.name !== undefined
        ? 'count counts records: it takes no name'
        : o.via === ''
          ? 'via names the relation of the counted entity'
          : !['read', 'always', undefined].includes(o.when)
            ? `when is read or always, not ${String(o.when)}`
            : undefined;
  if (problem !== undefined) {
    throw new DeveloperError('leyyo.entity.invalid-rollup', problem, {
      fn: o.fn,
      ...(o.name === undefined ? {} : { name: o.name }),
      via: o.via,
      hint: 'A rollup is one value of the records of another entity that point to this one: how many, or the sum, average, least or most of one of their fields.',
      fix: "@Rollup(() => Product, { via: 'catalog', where: [{ name: 'isActive', op: 'true' }], fn: 'avg', name: 'price' }), or { via: 'catalog', fn: 'count' }.",
    });
  }
});

/**
 * One value of the records of another entity that point to this one, computed while an answer is
 * made and never stored (entity-829; Airtable's rollup and count fields):
 * `@Rollup(() => Product, { via: 'catalog', where: [{ name: 'isActive', op: 'true' }], fn: 'avg', name: 'price' })`
 * gives a catalog the average price of its active products. A page of records is computed with one
 * report per rollup field (grouped by `via`, over the page's ids), through the counted entity's
 * repository, so its field and record rules hold. A list computes it only when asked (`fields`,
 * a view); a read by id and a whole record answer it. It can be neither filtered nor sorted by.
 *
 * With `when: 'always'` the value is a field of the record (entity-830): an insert writes `0` for
 * `count` and `null` otherwise, a write body never sets it, and after every insert, update and
 * delete of a counted record `EntityWorker` computes the rollups of the records it points to again
 * (the whole aggregate, of the old and the new `via`), through the counted entity's lifecycle
 * events; two writes at once end with the last count. A stored rollup may be filtered and sorted
 * by. The counted entity may be in another service: its remote in `lookupSources` answers
 * (`POST .../rollups` of `@leyyo/entity-http`), like a relation's (entity-t868).
 * @throws {DeveloperError} `leyyo.entity.invalid-rollup`.
 */
export const Rollup = rollupDef.factory(
  (target: () => AnyClass, options: RollupOptions): UniversalDecorator<'field'> => {
    // Checked when called, before it is applied.
    const decorate = rollupDef.decorate({ ...options, target });
    return (value, context) => {
      decorate(value, context);
      // Only the repository writes it: a write body never sets it, and documents mark it
      // read-only (entity-828).
      ServerSet()(value, context);
    };
  },
);

/** Options of `@EntityObserver` as stored. */
export interface EntityObserverOptions {
  /** The entity class whose records the observer hears. */
  readonly entity: AnyClass;
}

const observerDef = builtin(FQN.of('EntityObserver'), () =>
  registry.define<EntityObserverOptions, 'class'>({
    fqn: FQN.of('EntityObserver'),
    targets: ['class'],
    // A host class: the container makes it (one instance), like a `@Subscriber`; no `@Injectable`.
    category: 'host',
    inherit: 'none',
    validate: ({ entity }) => {
      if (typeof entity !== 'function' || !registry.has(entity, entityDef)) {
        const name = typeof entity === 'function' ? entity.name : String(entity);
        throw new DeveloperError(
          'leyyo.entity.observer-not-entity',
          `@EntityObserver(${name}) names a class that is not an @Entity`,
          {
            entity: name,
            hint: 'An observer hears the writes of the repository of an entity class; a class without @Entity has no repository.',
            fix: 'Give the entity class itself: @EntityObserver(Order), with Order marked @Entity(FQN).',
          },
        );
      }
    },
  }),
);

/**
 * Makes the class an observer of the records of an entity: its methods named after the hooks
 * (`beforeInsert(record, ctx)`, `afterTrash(record, ctx)`, ..., `RecordHooks`) run on every write
 * of the entity's repository, after the repository's own hooks. The container makes it, once, so
 * it injects services (`readonly mailer = inject(Mailer)`); no `@Injectable` is needed. Several
 * observers of one entity run in the order they were defined.
 * ```ts
 * @EntityObserver(Order)
 * class OrderObserver implements RecordHooks<Order> {
 *   readonly stock = inject(StockService);
 *   async beforeInsert(order: Order, ctx: RecordWriteHookContext): Promise<void> {
 *     if (!(await this.stock.has(order.sku))) ctx.issues.add('$.sku', new OutOfStockError());
 *   }
 * }
 * ```
 * @throws {DeveloperError} `leyyo.entity.observer-not-entity`.
 */
export const EntityObserver = observerDef.factory(
  <C extends AnyClass>(
    entity: C,
  ): ((
    value: abstract new (...args: never[]) => RecordHooks<InstanceType<C> & object>,
    context: ClassDecoratorContext,
  ) => void) => observerDef.decorate({ entity }),
);

/**
 * The field that names the person the record is about, and what happens to the record when that
 * person asks to be erased (`erasure`): `remove` deletes it for good, `anonymize` clears the field
 * and every `@Pii` one, `keep` leaves it, for the reason given. One field per entity: the relation
 * to the person, a field with their id (`of`), or `id` on the person's own entity.
 * ```ts
 * class Order {
 *   @Relation(() => Customer) @DataSubject({ onErase: 'anonymize' }) customer?: { id: string };
 *   @Field('leyyo.core.PlainText | undefined') @Pii() address?: string;
 * }
 * ```
 * @throws {DeveloperError} `leyyo.entity.data-subject`, for what cannot be done at the start.
 * @see GDPR 17
 */
export const DataSubject = dataSubjectDef.factory((options: DataSubjectOptions) =>
  dataSubjectDef.decorate(options),
);

/** The definitions, for reading the metadata back; not exported from the package. */
export const defs = {
  entity: entityDef,
  entityPart: entityPartDef,
  observer: observerDef,
  filterable: filterableDef,
  sortable: sortableDef,
  ignoreHistory: ignoreHistoryDef,
  maskHistory: maskHistoryDef,
  keepHistory: keepHistoryDef,
  dataSubject: dataSubjectDef,
  inEvent: inEventDef,
  inList: inListDef,
  clonable: clonableDef,
  immutable: immutableDef,
  search: searchDef,
  i18n: i18nDef,
  inLookup: inLookupDef,
  relation: relationDef,
  inverse: inverseDef,
  enum: enumDef,
  unique: uniqueDef,
  polymorphic: polymorphicDef,
  fileRelation: fileRelationDef,
  derived: derivedDef,
  rollup: rollupDef,
  dateParts: datePartsDef,
  exchange: exchangeDef,
  units: unitsDef,
  encrypted: encryptedDef,
} as const;
