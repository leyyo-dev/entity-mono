import {
  DeveloperError,
  fieldsOf,
  getFqn,
  logger,
  registry,
  type AnyClass,
  type DecoratorDef,
  type DecoratorEntry,
  type TypeNode,
} from '@leyyo/core';
import { i18n } from '@leyyo/common-i18n';
import { entityContext } from './context.ts';
import {
  type DataSubjectOptions,
  defs,
  isSystemField,
  PlainId,
  type DerivedDefinition,
  type EntityOptions,
} from './decorators.ts';
import { LookupKeyItems, type LookupKey } from '@leyyo/entity-types';
import { encryptedFields } from './encrypted-fields.ts';
import { SYSTEM_FIELDS } from './system-fields.ts';
import { entityParts, type EntityPartSpec } from './entity-parts.ts';
import { markerFields } from './marker-fields.ts';
import { namedTargets, type NamedRefField } from './named-targets.ts';
import type { DerivedWhen } from './derived-when.ts';
import type { FilterCondition, ReportFn } from '@leyyo/entity-types';
import type { SearchLevel, UnitKind } from '@leyyo/entity-types';
import { EntityGraph } from './graph.ts';
import type { OnDelete } from './on-delete.ts';
import type { RefMode } from './ref-mode.ts';
import { relationInfo } from './relation-info.ts';
import type { RelationKind } from '@leyyo/entity-types';
import type { RelationRole } from '@leyyo/entity-types';
import type { UnknownFieldPolicy } from './unknown-field-policy.ts';
import type { EntityTrait } from './entity-trait.ts';
import { FQN } from './leyyo/namespace.ts';

/** The flags of a field. */
export interface FieldFlags {
  readonly isFilterable: boolean;
  /** `matches` takes a regular expression on it (`@Filterable({ isRegex: true })`). */
  readonly isRegexFilterable: boolean;
  /** In the filter row of its list by default (`@Filterable({ isFavorite: true })`). */
  readonly isFavoriteFilter: boolean;
  readonly isSortable: boolean;
  /** Its values stay out of the lifecycle events (`@IgnoreHistory`). */
  readonly isHistoryIgnored: boolean;
  /** A history gets a mask in place of its values (`@MaskHistory`). */
  readonly isHistoryMasked: boolean;
  /** Its value goes in every lifecycle event (`@InEvent`). */
  readonly isInEvent: boolean;
  /** Sent by a list that names no fields (`@InList`). */
  readonly isInList: boolean;
  readonly isClonable: boolean;
  readonly isI18n: boolean;
  /** Written by `insert` only (`@Immutable`). */
  readonly isImmutable: boolean;
  /** Stored encrypted by `@leyyo/protect` (`@Encrypted`). */
  readonly isEncrypted: boolean;
  /** Found by equality through a blind index (`@Encrypted({ isSearchable: true })`). */
  readonly isEncryptedSearchable: boolean;
  /** Stored clear values are read too (`@Encrypted({ acceptsClear: true })`). */
  readonly isEncryptedClearAccepted: boolean;
}

/** A relation field, resolved. */
export interface RelationField {
  readonly target: AnyClass;
  readonly mode: RefMode;
  readonly isInRef: boolean;
  readonly isMany: boolean;
  readonly cycleDepth: number;
  readonly onDelete: OnDelete;
  /** Derived from the options: `many-to-one`, `one-to-one` (`@Unique` alone) or `many-to-many` (`isMany`). */
  readonly kind: RelationKind;
  /** What the target is to this record: `parent` or `peer`. */
  readonly role: RelationRole;
}

/** The side of a relation that is not stored (`@Inverse`), resolved. */
export interface InverseField {
  /** The entity whose field holds the relation. */
  readonly target: AnyClass;
  /** That field. */
  readonly field: string;
  /**
   * The kind seen from this side: `one-to-many` for a `many-to-one`, the same for the others.
   * @throws {DeveloperError} `leyyo.entity.invalid-inverse` when the target field is no relation back.
   */
  readonly kind: RelationKind;
  /**
   * The role of the relation it mirrors: `parent` when this entity owns the records of the target.
   * @throws {DeveloperError} `leyyo.entity.invalid-inverse` when the target field is no relation back.
   */
  readonly role: RelationRole;
}

/** An enum field, resolved. */
export interface EnumField {
  readonly keys: readonly string[];
  readonly mode: RefMode;
  readonly isInRef: boolean;
  readonly isMany: boolean;
}

/** A file field (`@FileRelation`), resolved. */
export interface FileField {
  /** The name of its file hook in `fileHooks` of `@leyyo/file`. */
  readonly hook: string;
  readonly isMany: boolean;
  /** Stored as `{ lookup: { id }, custom }`. */
  readonly isWrapped: boolean;
}

/** A derived field. */
export interface DerivedField {
  readonly from: readonly string[];
  readonly when: DerivedWhen;
  readonly compute: DerivedDefinition['compute'];
}

/** A rollup field (`@Rollup`): one value of the records of another entity that point here. */
export interface RollupField {
  /** The counted entity. */
  readonly target: AnyClass;
  readonly via: string;
  readonly where: readonly FilterCondition[];
  readonly fn: ReportFn;
  readonly name?: string;
  /** `read`: computed while an answer is made; `always`: stored, computed after the counted writes. */
  readonly when: 'read' | 'always';
}

/** A polymorphic field (`@Polymorphic`), resolved. */
export interface PolymorphicField {
  readonly isMany: boolean;
  /** `parent`: the field stores the URN of its owner as a text; `peer`: `{ entity, id }`. */
  readonly role: RelationRole;
  /** The closed list of the entities a record may be of; open (every known entity) when missing. */
  readonly targets?: () => readonly (AnyClass | string)[];
  /** What the deletion of a parent does here: `cascade` or `keep`; `keep` for a peer. */
  readonly onDelete: OnDelete;
}

/** Where a field of an entity part (`@EntityPart`) is declared. */
export interface EntityFieldPart {
  /** The class of the part. */
  readonly cls: AnyClass;
  /** The path of the part in the record. */
  readonly path: string;
  /** The name of the field in the part. */
  readonly name: string;
}

/** A field of an entity with everything its decorators say. */
export interface EntityField {
  /** Its name; the dotted path in the record for a field of a part. */
  readonly name: string;
  /** Only for a field of a part (`@EntityPart`); `from` and `with` are dotted paths then too. */
  readonly part?: EntityFieldPart;
  readonly flags: FieldFlags;
  readonly unique?: { readonly with: readonly string[]; readonly isCode: boolean };
  readonly relation?: RelationField;
  /** The side of a relation of another entity that is not stored (`@Inverse`). */
  readonly inverse?: InverseField;
  /** A relation to a record of any entity: `{ entity, id }`, or a parent's URN (`@Polymorphic`). */
  readonly polymorphic?: PolymorphicField;
  /** A file of the file service (`@FileRelation`). */
  readonly file?: FileField;
  readonly enum?: EnumField;
  readonly derived?: DerivedField;
  /** One value of the records of another entity (`@Rollup`). */
  readonly rollup?: RollupField;
  /** The lookup key the field fills (`@InLookup`). */
  readonly lookupKey?: LookupKey;
  /** Its level in the search document (`@Search`). */
  readonly search?: SearchLevel;
  /** Why a history keeps its secret (`@KeepHistory`). */
  readonly historyReason?: string;
  /** Whose record it is, and what an erasure does to it (`@DataSubject`). */
  readonly dataSubject?: DataSubjectOptions;
  /** Its parts are stored next to it (`@DateParts`). */
  readonly hasDateParts: boolean;
  /** An exchange amount (`@Exchange`). */
  readonly exchange?: { readonly at?: string };
  /** A quantity in every unit of its kind (`@Units`). */
  readonly units?: { readonly kind: UnitKind };
}

/**
 * The lookup of an entity, the same keys for every entity; each key comes from a field or a function.
 * The entity is on `DisplayLookup` when a display key (`icon`, `color`, `bgColor`, `url`) has a
 * source, else on `BaseLookup` (`id` and `name` only).
 * A missing name falls back to the `name` field, else the id.
 */
interface LookupSpec {
  /** The field of each lookup key that comes from a field. */
  readonly fields: Readonly<Partial<Record<LookupKey, string>>>;
  /** The function of each lookup key that is computed. */
  readonly computed: NonNullable<EntityOptions['lookup']>;
  /** Whether a display key has a source: the entity's lookup is a `DisplayLookup`. */
  readonly isDisplay: boolean;
}

/** An entity with its options (defaults applied) and its fields. */
export interface EntityDefinition {
  readonly cls: AnyClass;
  readonly fqn: string;
  readonly isolation: readonly string[];
  readonly hasSoftDelete: boolean;
  /** The verbs of a record without a route of their own (`@Entity({ actions })`). */
  readonly actions: readonly string[];
  readonly mode: RefMode | undefined;
  readonly onDelete: OnDelete;
  readonly unknownFields: UnknownFieldPolicy;
  readonly schema: number | undefined;
  readonly upgrades: EntityOptions['upgrades'];
  /** What the entity's lookup holds besides `id`. */
  readonly lookup: LookupSpec;
  /** The decorated fields, by name. */
  readonly fields: ReadonlyMap<string, EntityField>;
  /** The unique field callers may send instead of the id (`@Unique({ isCode: true })`). */
  readonly code: string | undefined;
  /** The date fields whose parts are stored, `@DateParts` fields and system dates. */
  readonly dateParts: readonly string[];
  /** Milliseconds a marked record waits before it is removed; `undefined` for the settings' value. */
  readonly trashRetentionMs: number | undefined;
  /** The writes of callers must name the revision they read (`@Entity({ requireRevision })`). */
  readonly isRevisionRequired: boolean;
  /**
   * What kind of model it is (entity-824): the traits written in `@Entity` and those derived from
   * the fields (`tree` for a `parent` relation to itself); empty for a plain entity.
   */
  readonly traits: readonly EntityTrait[];
  /** Records are never changed or deleted (`traits: ['immutable']`, entity-825). */
  readonly isImmutable: boolean;
  /**
   * The paths of the search document by level (`name`, `brand.name` for a relation); both empty for
   * an entity that is not searched.
   */
  readonly search: { readonly high: readonly string[]; readonly middle: readonly string[] };
}

/**
 * One field of a ref: a relation or an enum, stored as `{ id }` (or `{ id }[]`) plus the
 * nested fields of `shape`; an empty shape is a basic ref.
 */
export interface RefFieldNode {
  readonly kind: 'relation' | 'enum';
  readonly target?: AnyClass;
  readonly mode: RefMode;
  readonly isMany: boolean;
  readonly shape: RefShape;
  /** The allowed values of an enum; their texts are under the FQN of the list (`defineLiteral`). */
  readonly keys?: readonly string[];
}

/** The fields of a ref besides `id`, by name. */
export type RefShape = Readonly<Record<string, RefFieldNode>>;

const FLAG_DEFS = {
  isFilterable: defs.filterable,
  isSortable: defs.sortable,
  isHistoryIgnored: defs.ignoreHistory,
  isHistoryMasked: defs.maskHistory,
  isInEvent: defs.inEvent,
  isInList: defs.inList,
  isClonable: defs.clonable,
  isI18n: defs.i18n,
  isImmutable: defs.immutable,
  isEncrypted: defs.encrypted,
} as const;

/** Nesting deeper than this is allowed but warned about. */
const DEEP = 3;

const log = logger.named(FQN.of('EntityMeta'));

/** The texts of an entity by group, each by key (`title`, `title#hint`); see `entityMeta.texts`. */
export interface EntityTexts {
  readonly meta: Readonly<Record<string, string>>;
  readonly property: Readonly<Record<string, string>>;
  readonly actions: Readonly<Record<string, string>>;
}
/** Reads entity definitions and the shapes of their refs. */
export interface EntityMeta {
  /** Whether the class carries `@Entity`. */
  isEntity(cls: AnyClass): boolean;
  /**
   * The entity a field of `owner` belongs to: `owner` when it is an entity, else the entity class
   * whose decorator metadata is `metadata` (a DTO mapped from it, `PartialType(Brand)`).
   */
  entityOf(owner: AnyClass, metadata: DecoratorMetadataObject): AnyClass | undefined;
  /**
   * The field `name` of `owner` as its entity knows it: of the entity itself or a DTO mapped from
   * it (`entityOf`), or of a part (`@EntityPart`), then under its dotted path.
   */
  fieldIn(
    owner: AnyClass,
    metadata: DecoratorMetadataObject,
    name: string,
  ): { readonly cls: AnyClass; readonly field: EntityField } | undefined;
  /**
   * The definition of an entity class.
   * @throws {DeveloperError} `leyyo.entity.not-entity`, `leyyo.entity.missing-mode`,
   * `leyyo.entity.late-part`, `leyyo.entity.invalid-part`.
   */
  of(cls: AnyClass): EntityDefinition;
  /**
   * The ref of an entity: the fields besides `id` that other entities embed. A target that is
   * already on the path stays `{ id }` once its relation's `cycleDepth` is used up.
   */
  ref(cls: AnyClass): RefShape;
  /**
   * The dependency graph of the entities (all defined so far by default): relations and every
   * place each entity is stored, nested refs included.
   */
  graph(classes?: readonly AnyClass[]): EntityGraph;
  /**
   * The texts of an entity from the files of `@leyyo/common-i18n`, under its FQN: `meta` (its own
   * texts, `title`, `title#plural`), `property` (field labels, `title#hint`) and `actions` (action
   * labels). The language is the entity context's, else the call's; a missing text is left out.
   */
  texts(cls: AnyClass, options?: { readonly language?: string }): EntityTexts;
  /** The depth of a shape: 0 for a basic ref. */
  depth(shape: RefShape): number;
  /**
   * Checks every entity defined so far: targets are entities, isolations fit, derived and unique
   * fields name existing fields, no field starts with `_`. Warns about plain `...Id` text fields and
   * refs deeper than three levels. The repository calls it before the first use.
   * @throws {DeveloperError} `leyyo.entity.reserved-field`, `invalid-relation`, `isolation-mismatch`,
   * `missing-mode`, `invalid-derived`, `invalid-unique`, `invalid-exchange`, `invalid-date-parts`,
   * `invalid-code`, `invalid-inverse`, `in-event-field`, `history-marks`.
   */
  verify(classes?: readonly AnyClass[]): void;
}

class EntityMetaImpl implements EntityMeta {
  private readonly _cache = new WeakMap<AnyClass, EntityDefinition>();

  /**
   * Checks a rollup: its target is an entity whose `via` is a `@Filterable` relation to `cls`, and
   * its `name` a `@Filterable` field of the target (a report works only on those); one computed on
   * read is neither filterable nor sortable, and an immutable entity stores none.
   * @throws {DeveloperError} `leyyo.entity.invalid-rollup`.
   */
  private _verifyRollup(
    fqn: string,
    cls: AnyClass,
    name: string,
    rollup: RollupField,
    flags: FieldFlags,
  ): void {
    const fail = (problem: string, fix: string): never => {
      throw new DeveloperError('leyyo.entity.invalid-rollup', `${fqn}.${name}: ${problem}`, {
        entity: fqn,
        field: name,
        hint: "A rollup is one value of the records of another entity that point to this one through a relation; with when: 'read' it is computed while an answer is made, with 'always' it is stored.",
        fix,
      });
    };
    if (rollup.when === 'read' && (flags.isFilterable || flags.isSortable)) {
      fail(
        'a rollup can be neither filtered nor sorted by',
        `Remove @Filterable/@Sortable from ${name}: the store has no value of it, or store it (when: 'always').`,
      );
    }
    if (rollup.when === 'always' && this.of(cls).isImmutable) {
      fail(
        'an immutable record is never changed, so it cannot store a rollup',
        `Compute ${name} on read (when: 'read'), or remove immutable from the traits.`,
      );
    }
    if (!this.isEntity(rollup.target)) {
      fail(
        `a rollup counts the records of an entity, not of ${rollup.target.name}`,
        `Decorate ${rollup.target.name} with @Entity(fqn), or point the rollup at an entity.`,
      );
    }
    const target = this.of(rollup.target);
    const via = target.fields.get(rollup.via);
    if (via?.relation?.target !== cls || via.relation.isMany || !via.flags.isFilterable) {
      fail(
        `${target.fqn}.${rollup.via} is no @Filterable relation of one ${fqn}`,
        `Give ${target.fqn} a relation to this entity, @Filterable() @Relation(() => ${cls.name}) ${rollup.via}, or name that relation in via.`,
      );
    }
    if (rollup.name !== undefined && target.fields.get(rollup.name)?.flags.isFilterable !== true) {
      fail(
        `${target.fqn}.${rollup.name} is no @Filterable field`,
        `Add @Filterable() to ${rollup.name} of ${target.fqn} (a report reads only the fields a caller may filter by), or count the records (fn: 'count').`,
      );
    }
  }

  isEntity(cls: AnyClass): boolean {
    return registry.has(cls, defs.entity) || namedTargets.fqnOf(cls) !== undefined;
  }

  entityOf(owner: AnyClass, metadata: DecoratorMetadataObject): AnyClass | undefined {
    if (this.isEntity(owner)) {
      return owner;
    }
    return registry.classesBy(defs.entity).find((c) => {
      const own = (c as { [Symbol.metadata]?: DecoratorMetadataObject | null })[Symbol.metadata];
      return (
        own === metadata || (own != null && Object.prototype.isPrototypeOf.call(metadata, own))
      );
    });
  }

  fieldIn(
    owner: AnyClass,
    metadata: DecoratorMetadataObject,
    name: string,
  ): { readonly cls: AnyClass; readonly field: EntityField } | undefined {
    const part = entityParts.ownerOf(owner);
    const cls = part === undefined ? this.entityOf(owner, metadata) : part.target;
    if (cls === undefined) {
      return undefined;
    }
    const field = this.of(cls).fields.get(part === undefined ? name : `${part.path}.${name}`);
    return field === undefined ? undefined : { cls, field };
  }

  of(cls: AnyClass): EntityDefinition {
    const cached = this._cache.get(cls);
    if (cached !== undefined) {
      return cached;
    }
    const [entry] = registry.decoratorsOf(cls, { def: defs.entity });
    const standInFor = namedTargets.fqnOf(cls);
    if (entry === undefined && standInFor === undefined) {
      throw new DeveloperError('leyyo.entity.not-entity', `${cls.name} is not an entity`, {
        cls: cls.name,
        hint: 'Repositories, relations and views read the definition that @Entity puts on the class.',
        fix: `Decorate the class with its FQN: @Entity('velo.sales.${cls.name}') class ${cls.name} { ... }, or pass an entity class instead.`,
      });
    }
    const options = (entry?.options ?? {}) as EntityOptions;
    const entries = registry
      .decoratorsOf(cls, { category: 'entity' })
      .filter((e) => e.member !== undefined);
    const fields = new Map<string, EntityField>();
    for (const name of new Set(
      entries.flatMap((e) => (e.member === undefined ? [] : [e.member])),
    )) {
      fields.set(
        name,
        this._field(
          cls,
          name,
          entries.filter((e) => e.member === name),
          options,
        ),
      );
    }
    for (const field of standInFor === undefined ? [] : namedTargets.refOf(standInFor)) {
      fields.set(field.name, this._field(cls, field.name, [this._refEntry(field)], options));
    }
    for (const part of entityParts.read(cls)) {
      for (const field of this._partFields(cls, part, options)) {
        fields.set(field.name, field);
      }
    }
    const isImmutable = options.traits?.includes('immutable') === true;
    const isTree = [...fields.values()].some(
      (f) => f.relation?.role === 'parent' && f.relation.target === cls,
    );
    const traits: EntityTrait[] = [
      ...(isImmutable ? (['immutable'] as const) : []),
      ...(isTree ? (['tree'] as const) : []),
    ];
    const definition: EntityDefinition = {
      cls,
      fqn: standInFor ?? getFqn(cls) ?? cls.name,
      isolation: options.isolation ?? [],
      // An immutable record is never deleted, so it has no trash.
      hasSoftDelete: !isImmutable && (options.softDelete ?? true),
      traits,
      isImmutable,
      actions: [...(options.actions ?? [])],
      mode: options.mode,
      onDelete: options.onDelete ?? 'keep',
      unknownFields: options.unknownFields ?? 'preserve',
      schema: options.schema,
      upgrades: options.upgrades,
      lookup: this._lookup(cls, fields, options),
      fields,
      code: this._code(fields),
      dateParts: [
        ...[...fields.values()].filter((f) => f.hasDateParts).map((f) => f.name),
        ...(options.dateParts ?? []),
      ],
      trashRetentionMs: options.trashRetentionMs,
      isRevisionRequired: options.requireRevision === true,
      search: this._search(fields),
    };
    this._cache.set(cls, definition);
    return definition;
  }

  ref(cls: AnyClass): RefShape {
    return this._shape(cls, [cls]);
  }

  graph(classes: readonly AnyClass[] = registry.classesBy(defs.entity)): EntityGraph {
    return new EntityGraph(classes, this);
  }

  texts(cls: AnyClass, options: { readonly language?: string } = {}): EntityTexts {
    const language = options.language ?? entityContext.language();
    const all = i18n.entries(this.of(cls).fqn, language === undefined ? {} : { language });
    const out = { meta: {}, property: {}, actions: {} } as Record<
      keyof EntityTexts,
      Record<string, string>
    >;
    for (const [key, text] of Object.entries(all)) {
      const at = key.indexOf('.');
      const group = key.slice(0, at);
      if (at > 0 && (group === 'meta' || group === 'property' || group === 'actions')) {
        out[group][key.slice(at + 1)] = text;
      }
    }
    return out;
  }

  depth(shape: RefShape): number {
    return Math.max(0, ...Object.values(shape).map((n) => 1 + this.depth(n.shape)));
  }

  verify(classes: readonly AnyClass[] = registry.classesBy(defs.entity)): void {
    for (const cls of classes) {
      this._verify(cls);
    }
  }

  /**
   * An `@InEvent` field goes to every subscriber in clear and is read from the stored record: never
   * a personal, secret or encrypted one, at any depth of its DTO, nor one that is not stored.
   * @throws {DeveloperError} `leyyo.entity.in-event-field`.
   */
  private _verifyInEvent(cls: AnyClass, def: EntityDefinition): void {
    for (const field of def.fields.values()) {
      if (!field.flags.isInEvent) {
        continue;
      }
      const clashes = [
        ...encryptedFields.personalMarksOf(cls, field.name),
        ...(field.flags.isEncrypted ? ['@Encrypted'] : []),
        ...(field.inverse === undefined ? [] : ['@Inverse']),
        ...(field.derived?.when === 'read' ? ["@Derived({ when: 'read' })"] : []),
        ...(field.rollup?.when === 'read' ? ["@Rollup({ when: 'read' })"] : []),
      ];
      if (clashes.length > 0) {
        throw new DeveloperError(
          'leyyo.entity.in-event-field',
          `${def.fqn}.${field.name}: an @InEvent field cannot also be ${clashes.join(', ')}`,
          {
            entity: def.fqn,
            field: field.name,
            clashes,
            hint: 'The value goes in clear to every subscriber of the lifecycle events, from the record as stored; a personal, secret or encrypted value must not, and a value computed on read is not there.',
            fix: `Remove @InEvent from ${field.name}: its name still goes in fields when it changed, and a subscriber that may see the value reads the record.`,
          },
        );
      }
    }
  }

  /**
   * A field says one thing about the history: never, masked or kept with a reason; the last only
   * where there is something to keep on purpose.
   * @throws {DeveloperError} `leyyo.entity.history-marks`.
   */
  private _verifyHistory(cls: AnyClass, def: EntityDefinition): void {
    for (const field of def.fields.values()) {
      const marks = [
        ...(field.flags.isHistoryIgnored ? ['@IgnoreHistory'] : []),
        ...(field.flags.isHistoryMasked ? ['@MaskHistory'] : []),
        ...(field.historyReason === undefined ? [] : ['@KeepHistory']),
      ];
      const isPlain =
        !field.flags.isEncrypted && encryptedFields.personalMarksOf(cls, field.name).length === 0;
      if (marks.length < 2 && (field.historyReason === undefined || !isPlain)) {
        continue;
      }
      throw new DeveloperError(
        'leyyo.entity.history-marks',
        marks.length > 1
          ? `${def.fqn}.${field.name} says ${marks.join(' and ')}; a field says one of them`
          : `${def.fqn}.${field.name}: @KeepHistory is for a @Secret, @Pii or @Encrypted value`,
        {
          entity: def.fqn,
          field: field.name,
          marks,
          hint: 'A history never gets the value (@IgnoreHistory, and a @Secret without a mark), gets *** (@MaskHistory), or gets it protected for a stated reason (@KeepHistory); the value of any other field goes there by itself.',
          fix:
            marks.length > 1
              ? `Keep one of the marks on ${field.name}.`
              : `Remove @KeepHistory from ${field.name}: its value is in the history already. If it is a secret, mark it @Secret() too.`,
        },
      );
    }
  }

  /**
   * The decorated fields of a part, named by their paths in the record.
   * @throws {DeveloperError} `leyyo.entity.invalid-part` for what speaks of the whole record.
   */
  private _partFields(
    cls: AnyClass,
    part: EntityPartSpec,
    entityOptions: EntityOptions,
  ): EntityField[] {
    const entries = registry
      .decoratorsOf(part.cls, { category: 'entity' })
      .filter((e) => e.member !== undefined);
    const typed = new Map(fieldsOf(part.cls).map((f) => [f.name, f.node]));
    const options = part.mode === undefined ? entityOptions : { ...entityOptions, mode: part.mode };
    const at = (name: string): string => `${part.path}.${name}`;
    const fail = (name: string, problem: string, fix: string): never => {
      throw new DeveloperError(
        'leyyo.entity.invalid-part',
        `${getFqn(part.cls) ?? part.cls.name}.${name}: ${problem}`,
        {
          entity: getFqn(cls) ?? cls.name,
          part: getFqn(part.cls) ?? part.cls.name,
          field: name,
          hint: 'A part adds fields to a record; what names, owns or guards the whole record stays on the entity itself.',
          fix,
        },
      );
    };
    const [marked] = markerFields.of(part.cls).all;
    if (marked !== undefined) {
      fail(
        marked,
        'a record marker is a field of the entity itself',
        `Remove the marker of ${marked}, or move the field to ${cls.name}.`,
      );
    }
    return [...new Set(entries.map((e) => String(e.member)))].map((name): EntityField => {
      const field = this._field(
        part.cls,
        name,
        entries.filter((e) => e.member === name),
        options,
      );
      if (field.unique?.isCode === true) {
        fail(name, 'a part gives no code', `Drop isCode from the @Unique of ${name}.`);
      }
      if (field.relation?.role === 'parent') {
        fail(name, 'a part has no parent', `Drop role: 'parent' from the @Relation of ${name}.`);
      }
      if (field.relation?.isInRef === true || field.enum?.isInRef === true) {
        fail(name, 'a part adds nothing to the ref of the entity', `Drop inRef from ${name}.`);
      }
      const node = typed.get(name);
      if (node === undefined) {
        return fail(
          name,
          'a field of a part carries @Field',
          `Add @Field next to the decorators of ${name}, e.g. @Field('object') for a relation or an enum.`,
        );
      }
      if (field.derived !== undefined && !this._takesUndefined(node)) {
        fail(
          name,
          'a derived field is written by the repository, so a body leaves it out',
          `Let its type take undefined: @Field('leyyo.core.Integer | undefined') ${name}?: number.`,
        );
      }
      const { unique, derived } = field;
      return {
        ...field,
        name: at(name),
        part: { cls: part.cls, path: part.path, name },
        ...(unique === undefined ? {} : { unique: { ...unique, with: unique.with.map(at) } }),
        ...(derived === undefined ? {} : { derived: { ...derived, from: derived.from.map(at) } }),
      };
    });
  }

  private _takesUndefined(node: TypeNode): boolean {
    return node.kind === 'union'
      ? node.items.some((n) => this._takesUndefined(n))
      : node.kind === 'ref' && node.name === 'undefined';
  }

  private _verify(cls: AnyClass): void {
    const def = this.of(cls);
    const declared = new Set([
      ...fieldsOf(cls)
        .map((f) => f.name)
        .filter((name) => !isSystemField(cls, name)),
      ...def.fields.keys(),
      ...def.isolation,
      ...entityParts.read(cls).flatMap((p) => fieldsOf(p.cls).map((f) => `${p.path}.${f.name}`)),
    ]);
    for (const name of declared) {
      if (name.startsWith('_')) {
        throw new DeveloperError(
          'leyyo.entity.reserved-field',
          `${def.fqn}.${name}: fields starting with _ belong to the repository`,
          {
            entity: def.fqn,
            field: name,
            hint: 'The repository keeps its own fields (_revision, _trashId, _schema, ...) in every record; a field of the entity would clash with them.',
            fix: `Rename the field without the leading underscore, e.g. ${name.replace(/^_+/, '')}.`,
          },
        );
      }
    }
    this._verifyEncrypted(def);
    this._verifyInEvent(cls, def);
    this._verifyHistory(cls, def);
    for (const field of def.fields.values()) {
      const params = { entity: def.fqn, field: field.name };
      const isSystem = SYSTEM_FIELDS.includes(field.name) || def.isolation.includes(field.name);
      const isRef =
        field.relation !== undefined ||
        field.enum !== undefined ||
        field.polymorphic !== undefined ||
        field.file !== undefined;
      if (isSystem && isRef) {
        throw new DeveloperError(
          'leyyo.entity.system-ref',
          `${def.fqn}.${field.name}: system and isolation fields are written by the repository and never follow a source`,
          {
            ...params,
            hint: 'id, the system dates, createdBy/updatedBy and the isolation fields are set by the repository, never by a relation, enum or polymorphic.',
            fix: `Remove @Relation, @Enum or @Polymorphic from ${field.name}, or give the relation a field of another name.`,
          },
        );
      }
      if (field.relation !== undefined) {
        const target = field.relation.target;
        if (!this.isEntity(target)) {
          throw new DeveloperError(
            'leyyo.entity.invalid-relation',
            `${def.fqn}.${field.name}: a relation targets an entity, not ${target.name}`,
            {
              ...params,
              target: target.name,
              hint: 'A relation stores the ref of its target, which only an @Entity class defines.',
              fix: `Decorate ${target.name} with @Entity(fqn), or point the relation at an entity: @Relation(() => Brand).`,
            },
          );
        }
        const targetIsolation = this.of(target).isolation;
        const fits =
          targetIsolation.length === 0 ||
          (targetIsolation.length === def.isolation.length &&
            targetIsolation.every((n) => def.isolation.includes(n)));
        if (!fits) {
          throw new DeveloperError(
            'leyyo.entity.isolation-mismatch',
            `${def.fqn}.${field.name}: an entity embeds only global entities or entities of its own isolation`,
            {
              ...params,
              isolation: def.isolation,
              targetIsolation,
              hint: 'A record reads its relations within its own isolation; a target isolated by other fields could not be found from it.',
              fix: `Give both entities the same isolation (e.g. isolation: ['tenant'] on both), make the target global, or store a @Polymorphic() reference instead.`,
            },
          );
        }
      }
      if (field.inverse !== undefined) {
        this._mirrored(def, field.name, field.inverse);
        if (fieldsOf(cls).some((f) => f.name === field.name)) {
          throw new DeveloperError(
            'leyyo.entity.invalid-inverse',
            `${def.fqn}.${field.name}: an inverse side is not stored, so it carries no @Field`,
            {
              ...params,
              hint: 'The records of the other entity hold the refs; a @Field would make the repository read and store a value of its own.',
              fix: `Remove @Field from ${field.name}; read the other side through its repository (filter ${field.inverse.field}.id).`,
            },
          );
        }
      }
      const at = field.exchange?.at;
      if (at !== undefined && (!declared.has(at) || at === field.name)) {
        throw new DeveloperError(
          'leyyo.entity.invalid-exchange',
          `${def.fqn}.${field.name}: the at of an exchange field names another declared field, not ${at}`,
          {
            ...params,
            at,
            hint: 'at names the date field whose day gives the exchange rates, so it is another field of the same entity.',
            fix: "Name a declared date field: @Exchange({ at: 'saleDate' }), or leave at out to use the day of the write.",
          },
        );
      }
      if (field.hasDateParts && declared.has(`${field.name}Parts`)) {
        throw new DeveloperError(
          'leyyo.entity.invalid-date-parts',
          `${def.fqn}.${field.name}Parts: the parts of a date are written by the repository; the entity does not declare them`,
          {
            ...params,
            parts: `${field.name}Parts`,
            hint: '@DateParts makes the repository write {field}Parts on every write; a declared field of that name would clash.',
            fix: `Remove the ${field.name}Parts field from the class, or drop @DateParts() from ${field.name}.`,
          },
        );
      }
      if (field.derived?.when === 'read' && (field.flags.isFilterable || field.flags.isSortable)) {
        throw new DeveloperError(
          'leyyo.entity.invalid-derived',
          `${def.fqn}.${field.name}: a field computed on read can be neither filtered nor sorted by`,
          {
            ...params,
            hint: "@Derived with when: 'read' is computed while an answer is made and never stored, so the store has no value to filter or sort by.",
            fix: `Remove @Filterable/@Sortable from ${field.name}, or store it (when: 'always') to filter or sort by it.`,
          },
        );
      }
      if (field.rollup !== undefined) {
        this._verifyRollup(def.fqn, cls, field.name, field.rollup, field.flags);
      }
      if (field.polymorphic !== undefined) {
        this._verifyPolymorphic(def, cls, field.name, field.polymorphic);
      }
      const relation = field.relation;
      if (
        def.isImmutable &&
        relation !== undefined &&
        (relation.mode === 'current' ||
          relation.onDelete === 'mark' ||
          relation.onDelete === 'cascade')
      ) {
        throw new DeveloperError(
          'leyyo.entity.invalid-traits',
          `${def.fqn}.${field.name}: a relation of an immutable entity keeps its ref as written (historical) and its record when the target goes (keep or restrict)`,
          {
            ...params,
            mode: relation.mode,
            onDelete: relation.onDelete,
            hint: 'A current ref is rewritten when its source changes, and cascade or mark change or delete the record when the target is deleted; an immutable record is never changed or deleted.',
            fix: `@Relation(() => Target, { mode: 'historical', onDelete: 'keep' }) on ${field.name} (or 'restrict', which refuses the delete of the target), or remove immutable from the traits.`,
          },
        );
      }
      for (const name of field.derived?.from ?? []) {
        if (!declared.has(name) || name === field.name) {
          throw new DeveloperError(
            'leyyo.entity.invalid-derived',
            `${def.fqn}.${field.name}: a derived field is computed from other declared fields, not ${name}`,
            {
              ...params,
              refers: name,
              hint: 'from of @Derived lists the other fields the value is computed from; a write of one of them computes it again, so each must exist on the entity.',
              fix: `Fix the name in from to a declared field of ${def.fqn} other than ${field.name}, or declare that field.`,
            },
          );
        }
      }
      for (const name of field.unique?.with ?? []) {
        if (!declared.has(name) || name === field.name) {
          throw new DeveloperError(
            'leyyo.entity.invalid-unique',
            `${def.fqn}.${field.name}: a unique field is unique together with other declared fields, not ${name}`,
            {
              ...params,
              refers: name,
              hint: 'with of @Unique lists the other fields the value is unique together with; each must exist on the entity.',
              fix: `Fix the name in with to a declared field of ${def.fqn} other than ${field.name}, or declare that field.`,
            },
          );
        }
      }
    }
    const codes = [...def.fields.values()].filter((f) => f.unique?.isCode === true);
    if (codes.length > 1) {
      throw new DeveloperError(
        'leyyo.entity.invalid-code',
        `${def.fqn} has at most one code: ${codes.map((f) => f.name).join(', ')}`,
        {
          entity: def.fqn,
          fields: codes.map((f) => f.name),
          hint: 'A related value that is not an id is read through the code field, so there is exactly one place to look.',
          fix: 'Keep @Unique({ isCode: true }) on one field; mark the others with @Unique() only.',
        },
      );
    }
    if (def.code !== undefined) {
      const node = fieldsOf(cls).find((f) => f.name === def.code)?.node;
      if (node !== undefined && !this._isText(node)) {
        throw new DeveloperError(
          'leyyo.entity.invalid-code',
          `${def.fqn}.${def.code}: a code is a text, so it never has the form of an integer id`,
          {
            entity: def.fqn,
            field: def.code,
            hint: 'A related value with the form of an id is read as an id; only a text code can be told apart from it.',
            fix: `Declare ${def.code} as a string, or drop isCode from its @Unique.`,
          },
        );
      }
    }
    for (const [key, name] of Object.entries(def.lookup.fields)) {
      const field = def.fields.get(name);
      const node = fieldsOf(cls).find((f) => f.name === name)?.node;
      const isText = node !== undefined && this._isText(node);
      const ok = key === 'name' ? isText || field?.flags.isI18n === true : isText;
      if (!ok) {
        throw new DeveloperError(
          'leyyo.entity.invalid-lookup-field',
          `${def.fqn}.${name}: a lookup field is a text (or an I18n text for name)`,
          {
            entity: def.fqn,
            field: name,
            key,
            hint: 'A lookup is shown as a label, so its fields are texts; only name may be an I18n map, flattened to the language.',
            fix: `Declare ${name} as a string (name may also be an @I18n() field), or compute the ${key} with @Entity(fqn, { lookup: { ${key}: (d) => ... } }).`,
          },
        );
      }
    }
    for (const spec of fieldsOf(cls)) {
      const field = def.fields.get(spec.name);
      if (
        spec.name.endsWith('Id') &&
        field?.relation === undefined &&
        this._isText(spec.node) &&
        registry.decoratorsOf(cls, { def: PlainId, member: spec.name }).length === 0
      ) {
        log.warn('a plain text field ends with Id; is it a relation?', {
          entity: def.fqn,
          field: spec.name,
        });
      }
    }
    const depth = this.depth(this.ref(cls));
    if (depth > DEEP) {
      log.warn('a ref is nested deeper than three levels', { entity: def.fqn, depth });
    }
  }

  /** A nested ref of another service's entity, as if `@Relation` were written on a class of it. */
  private _refEntry(field: NamedRefField): DecoratorEntry {
    return {
      def: defs.relation,
      kind: 'field',
      member: field.name,
      isStatic: false,
      isPrivate: false,
      // `current`: the owner of the entity keeps its ref up to date; whether a copy follows it is
      // said by the relation of this service.
      options: {
        target: () => namedTargets.of(field.target),
        inRef: true,
        isMany: field.isMany,
        mode: 'current',
      },
      origin: 'direct',
    };
  }

  private _shape(cls: AnyClass, path: readonly AnyClass[]): RefShape {
    const shape: Record<string, RefFieldNode> = {};
    for (const field of this.of(cls).fields.values()) {
      if (field.enum?.isInRef === true) {
        const { mode, isMany, keys } = field.enum;
        shape[field.name] = { kind: 'enum', mode, isMany, keys, shape: {} };
      }
      const relation = field.relation;
      if (relation?.isInRef === true) {
        const seen = path.filter((c) => c === relation.target).length;
        const nested =
          seen > relation.cycleDepth
            ? {}
            : this._shape(relation.target, [...path, relation.target]);
        shape[field.name] = {
          kind: 'relation',
          target: relation.target,
          mode: relation.mode,
          isMany: relation.isMany,
          shape: nested,
        };
      }
    }
    return shape;
  }

  /**
   * An `@Encrypted` field is stored as a payload no store can compare, so it is never found,
   * sorted, unique, searched, in the lookup or in a ref, and never a system or isolation field.
   * @throws {DeveloperError} `leyyo.entity.encrypted-field`.
   */
  private _verifyEncrypted(def: EntityDefinition): void {
    const uniqueWith = new Set(
      [...def.fields.values()].flatMap((f) => (f.unique === undefined ? [] : f.unique.with)),
    );
    for (const field of def.fields.values()) {
      if (!field.flags.isEncrypted) {
        continue;
      }
      const clashes = [
        ...(field.flags.isFilterable ? ['@Filterable'] : []),
        ...(field.flags.isSortable ? ['@Sortable'] : []),
        ...(field.unique !== undefined || uniqueWith.has(field.name) ? ['@Unique'] : []),
        ...(field.search === undefined ? [] : ['@Search']),
        // The lookup source also by default (a field named `name`), not only by @InLookup.
        ...(field.lookupKey !== undefined || Object.values(def.lookup.fields).includes(field.name)
          ? ['@InLookup']
          : []),
        ...(field.relation === undefined ? [] : ['@Relation']),
        ...(field.enum === undefined ? [] : ['@Enum']),
        ...(field.polymorphic === undefined ? [] : ['@Polymorphic']),
        ...(field.file === undefined ? [] : ['@FileRelation']),
        ...(field.exchange === undefined ? [] : ['@Exchange']),
        ...(field.units === undefined ? [] : ['@Units']),
        ...(field.hasDateParts ? ['@DateParts'] : []),
        ...(SYSTEM_FIELDS.includes(field.name) || def.isolation.includes(field.name)
          ? ['a system or isolation field']
          : []),
      ];
      if (clashes.length > 0) {
        throw new DeveloperError(
          'leyyo.entity.encrypted-field',
          `${def.fqn}.${field.name}: an @Encrypted field cannot also be ${clashes.join(', ')}`,
          {
            entity: def.fqn,
            field: field.name,
            clashes,
            hint: 'An encrypted value is a different payload on every write; a store cannot compare, sort, index or search it, and lookups and refs are copied to other records and caches in clear.',
            fix: `Remove ${clashes.join(', ')} from ${field.name}, or keep a separate field that is not secret (a masked copy such as the last four digits) for finding and showing it.`,
          },
        );
      }
    }
  }

  /**
   * A polymorphic field (entity-827): its closed targets are entities of its isolation or global
   * ones (an FQN of a remote is taken as it is); a parent is a text field (its URN), and on an
   * immutable entity it keeps its record when the parent goes.
   * @throws {DeveloperError} `leyyo.entity.invalid-polymorphic`, `isolation-mismatch`,
   * `invalid-traits`.
   */
  private _verifyPolymorphic(
    def: EntityDefinition,
    cls: AnyClass,
    name: string,
    polymorphic: PolymorphicField,
  ): void {
    const params = { entity: def.fqn, field: name };
    for (const target of polymorphic.targets?.() ?? []) {
      if (typeof target === 'string') {
        continue;
      }
      if (!this.isEntity(target)) {
        throw new DeveloperError(
          'leyyo.entity.invalid-polymorphic',
          `${def.fqn}.${name}: the targets of a polymorphic relation are entities, not ${target.name}`,
          {
            ...params,
            target: target.name,
            hint: 'A polymorphic value names a record of an entity, which only an @Entity class (or the FQN of a remote entity) defines.',
            fix: `Decorate ${target.name} with @Entity(fqn), or list entities only: targets: () => [Order, Product].`,
          },
        );
      }
      const isolation = this.of(target).isolation;
      const fits =
        isolation.length === 0 ||
        (isolation.length === def.isolation.length &&
          isolation.every((n) => def.isolation.includes(n)));
      if (!fits) {
        throw new DeveloperError(
          'leyyo.entity.isolation-mismatch',
          `${def.fqn}.${name}: a polymorphic relation names only global entities or entities of its own isolation`,
          {
            ...params,
            isolation: def.isolation,
            targetIsolation: isolation,
            hint: 'The value carries no isolation: the record is read in the isolation of the record that holds it, or is global.',
            fix: `Remove ${this.of(target).fqn} from the targets, or give both entities the same isolation.`,
          },
        );
      }
    }
    if (polymorphic.role !== 'parent') {
      return;
    }
    const node = fieldsOf(cls).find((f) => f.name === name)?.node;
    if (node === undefined || !this._isText(node)) {
      throw new DeveloperError(
        'leyyo.entity.invalid-polymorphic',
        `${def.fqn}.${name}: a polymorphic parent is stored as the URN of its parent, a text`,
        {
          ...params,
          hint: 'A parent is one text (velo:shop:Order:42), so the children of a parent are found by one equality on one indexed field.',
          fix: `Declare ${name} as a text: @Field('leyyo.core.PlainText') (or 'leyyo.core.PlainText | undefined').`,
        },
      );
    }
    if (def.isImmutable && polymorphic.onDelete === 'cascade') {
      throw new DeveloperError(
        'leyyo.entity.invalid-traits',
        `${def.fqn}.${name}: a polymorphic parent of an immutable entity keeps its record when the parent goes (keep or restrict)`,
        {
          ...params,
          onDelete: polymorphic.onDelete,
          hint: 'A cascade trashes and removes the children of a deleted parent; an immutable record is never changed or deleted.',
          fix: `@Polymorphic({ role: 'parent', onDelete: 'keep' }) on ${name} (or 'restrict', which refuses the delete of the parent), or remove immutable from the traits.`,
        },
      );
    }
  }

  /** The search paths by level: a relation is searched by its target's name. */
  private _search(fields: ReadonlyMap<string, EntityField>): EntityDefinition['search'] {
    const paths = { high: [] as string[], middle: [] as string[] };
    for (const field of fields.values()) {
      if (field.search !== undefined) {
        paths[field.search].push(field.relation === undefined ? field.name : `${field.name}.name`);
      }
    }
    return paths;
  }

  private _field(
    cls: AnyClass,
    name: string,
    entries: readonly DecoratorEntry[],
    entityOptions: EntityOptions,
  ): EntityField {
    const entityMode = entityOptions.mode;
    const options = <O>(def: DecoratorDef<O>): O | undefined =>
      entries.find((e) => e.def.fqn === def.fqn)?.options as O | undefined;
    const has = (def: { readonly fqn: string }): boolean =>
      entries.some((e) => e.def.fqn === def.fqn);
    const flags = {
      ...Object.fromEntries(Object.entries(FLAG_DEFS).map(([flag, def]) => [flag, has(def)])),
      isRegexFilterable: options(defs.filterable)?.isRegex === true,
      isFavoriteFilter: options(defs.filterable)?.isFavorite === true,
      isEncryptedSearchable: options(defs.encrypted)?.isSearchable === true,
      isEncryptedClearAccepted: options(defs.encrypted)?.acceptsClear === true,
    } as unknown as FieldFlags;
    const mode = (given: RefMode | undefined): RefMode => {
      const resolved = given ?? entityMode;
      if (resolved === undefined) {
        throw new DeveloperError(
          'leyyo.entity.missing-mode',
          `${getFqn(cls) ?? cls.name}.${name}: a relation or enum needs a mode, on the field or on the entity`,
          {
            entity: getFqn(cls) ?? cls.name,
            field: name,
            hint: 'The mode decides whether the embedded value keeps what it was written with (historical) or follows its source (current).',
            fix: "Set it on the field: @Relation(() => Brand, { mode: 'current' }) / @Enum(StatusItems, { mode: 'historical' }), or once on the entity: @Entity(fqn, { mode: 'current' }).",
          },
        );
      }
      return resolved;
    };
    const relation = options(defs.relation);
    const inverse = options(defs.inverse);
    const enumDef = options(defs.enum);
    const unique = options(defs.unique);
    const polymorphic = options(defs.polymorphic);
    const file = options(defs.fileRelation);
    const derived = options(defs.derived);
    const rollup = options(defs.rollup);
    const inLookup = options(defs.inLookup);
    const search = options(defs.search);
    const keepHistory = options(defs.keepHistory);
    const dataSubject = options(defs.dataSubject);
    const exchange = options(defs.exchange);
    const units = options(defs.units);
    if (
      units !== undefined &&
      (exchange !== undefined ||
        relation !== undefined ||
        enumDef !== undefined ||
        polymorphic !== undefined ||
        file !== undefined)
    ) {
      throw new DeveloperError(
        'leyyo.entity.invalid-units',
        `${getFqn(cls) ?? cls.name}.${name}: a quantity of @Units is not also an exchange amount, a relation, an enum or a file`,
        {
          entity: getFqn(cls) ?? cls.name,
          field: name,
          hint: 'The repository writes the values of every unit into the field; it holds { unit, quantity, values } and nothing else.',
          fix: `Keep @Units alone on ${name}, or move the other decorator to a field of its own.`,
        },
      );
    }
    if ([relation, enumDef, polymorphic, file].filter((o) => o !== undefined).length > 1) {
      throw new DeveloperError(
        'leyyo.entity.invalid-relation',
        `${getFqn(cls) ?? cls.name}.${name}: a field is one of a relation, an enum, a polymorphic relation or a file`,
        {
          entity: getFqn(cls) ?? cls.name,
          field: name,
          hint: 'Each of them stores the field in its own shape ({ id }, { id: key }, { entity, id }, a file ref), so a field takes only one.',
          fix: `Keep one of @Relation, @Enum, @Polymorphic and @FileRelation on ${name}; use another field for the other.`,
        },
      );
    }
    if (inverse !== undefined && entries.length > 1) {
      throw new DeveloperError(
        'leyyo.entity.invalid-inverse',
        `${getFqn(cls) ?? cls.name}.${name}: an inverse side carries no other entity decorator`,
        {
          entity: getFqn(cls) ?? cls.name,
          field: name,
          decorators: entries.map((e) => e.def.fqn),
          hint: 'An inverse side is not stored: nothing filters, sorts, searches or embeds it, and it is no relation of its own.',
          fix: `Keep only @Inverse on ${name}; put the other decorators on the relation of the other entity.`,
        },
      );
    }
    const role = relation?.role ?? 'peer';
    return {
      name,
      flags,
      ...(inverse === undefined
        ? {}
        : { inverse: this._inverse(cls, name, inverse.target, inverse.field) }),
      ...(unique === undefined
        ? {}
        : { unique: { with: unique.with ?? [], isCode: unique.isCode === true } }),
      ...(polymorphic === undefined
        ? {}
        : {
            polymorphic: {
              isMany: polymorphic.isMany === true,
              role: polymorphic.role ?? 'peer',
              ...(polymorphic.targets === undefined ? {} : { targets: polymorphic.targets }),
              // A parent is cascaded by default, as a parent relation is; a peer follows nothing.
              onDelete:
                polymorphic.role === 'parent'
                  ? this._onDelete(
                      cls,
                      name,
                      {
                        ...(polymorphic.onDelete === undefined
                          ? {}
                          : { onDelete: polymorphic.onDelete }),
                        mode: 'current',
                        role: 'parent',
                      },
                      entityOptions,
                    )
                  : 'keep',
            },
          }),
      ...(file === undefined
        ? {}
        : {
            file: {
              hook: file.hook ?? 'main',
              isMany: file.isMany === true,
              isWrapped: file.isWrapped === true,
            },
          }),
      ...(relation === undefined
        ? {}
        : {
            relation: {
              // Asked for on every read: a target named by its FQN may load later.
              get target(): AnyClass {
                return relation.target();
              },
              // A parent is followed: its child changes with it.
              mode: mode(relation.mode ?? (role === 'parent' ? 'current' : undefined)),
              isInRef: relation.inRef ?? false,
              isMany: relation.isMany ?? false,
              cycleDepth: relation.cycleDepth ?? 0,
              onDelete: this._onDelete(cls, name, relation, entityOptions),
              kind:
                relation.isMany === true
                  ? 'many-to-many'
                  : unique !== undefined && (unique.with ?? []).length === 0
                    ? 'one-to-one'
                    : 'many-to-one',
              role,
            },
          }),
      ...(enumDef === undefined
        ? {}
        : {
            enum: {
              keys: enumDef.keys,
              mode: mode(enumDef.mode),
              isInRef: enumDef.inRef ?? false,
              isMany: enumDef.isMany ?? false,
            },
          }),
      ...(rollup === undefined
        ? {}
        : {
            rollup: {
              target: rollup.target(),
              via: rollup.via,
              where: rollup.where ?? [],
              fn: rollup.fn,
              ...(rollup.name === undefined ? {} : { name: rollup.name }),
              when: rollup.when ?? 'read',
            },
          }),
      ...(derived === undefined
        ? {}
        : {
            derived: {
              from: derived.from,
              when: derived.when ?? 'always',
              compute: derived.compute,
            },
          }),
      ...(inLookup === undefined ? {} : { lookupKey: inLookup.key }),
      ...(search === undefined ? {} : { search: search.level }),
      ...(keepHistory === undefined ? {} : { historyReason: keepHistory.reason }),
      ...(dataSubject === undefined ? {} : { dataSubject }),
      hasDateParts: has(defs.dateParts),
      ...(exchange === undefined
        ? {}
        : { exchange: exchange.at === undefined ? {} : { at: exchange.at } }),
      ...(units === undefined ? {} : { units: { kind: units.kind } }),
    };
  }

  /**
   * The lookup spec: each key from one field or one function; `name` from the `name` field when
   * nothing else gives it. A lookup holds only stored fields of the record itself, which change
   * only when the record is written: the lookup caches and the refs embedded in other services
   * are cleared by that write, and a lookup is read with only its fields (entity-604).
   * @throws {DeveloperError} `leyyo.entity.invalid-lookup` for a key given twice, and for an
   * `@InLookup` field or a `from` field that is a `@Rollup`, a `@Derived` of `when: 'read'` or no
   * field of the entity.
   */
  private _lookup(
    cls: AnyClass,
    fields: ReadonlyMap<string, EntityField>,
    options: EntityOptions,
  ): LookupSpec {
    const computed = options.lookup ?? {};
    const byKey: Partial<Record<LookupKey, string>> = {};
    const entity = getFqn(cls) ?? cls.name;
    for (const [key, spec] of Object.entries(computed)) {
      for (const name of spec.from) {
        this._checkLookupSource(entity, key, name, fields, cls);
      }
    }
    for (const field of fields.values()) {
      const key = field.lookupKey;
      if (key === undefined) {
        continue;
      }
      this._checkLookupSource(entity, key, field.name, fields, cls);
      if (byKey[key] !== undefined || computed[key] !== undefined) {
        throw new DeveloperError(
          'leyyo.entity.invalid-lookup',
          `${getFqn(cls) ?? cls.name}: the lookup key ${key} comes from one field or one function`,
          {
            entity: getFqn(cls) ?? cls.name,
            key,
            field: field.name,
            hint: 'Each lookup field has one source; two would leave it unclear which value the lookup shows.',
            fix: `Keep @InLookup('${key}') on one field, or the ${key} function of @Entity(fqn, { lookup }), not both.`,
          },
        );
      }
      byKey[key] = field.name;
    }
    const hasName = fields.has('name') || fieldsOf(cls).some((f) => f.name === 'name');
    if (byKey.name === undefined && computed.name === undefined && hasName) {
      byKey.name = 'name';
    }
    const isDisplay = LookupKeyItems.some(
      (key) => key !== 'name' && (byKey[key] !== undefined || computed[key] !== undefined),
    );
    return { fields: byKey, computed, isDisplay };
  }

  /**
   * A field a lookup key reads: `id`, or a field of the entity (its first segment for a dotted
   * path) that is stored as the record is written: no `@Rollup` (it changes with the records of
   * another entity, so the lookups cached and embedded elsewhere would go stale) and no `@Derived`
   * of `when: 'read'` (never stored; it would need its sources read too).
   * @throws {DeveloperError} `leyyo.entity.invalid-lookup`.
   */
  private _checkLookupSource(
    entity: string,
    key: string,
    path: string,
    fields: ReadonlyMap<string, EntityField>,
    cls: AnyClass,
  ): void {
    const name = path.split('.')[0] ?? path;
    if (name === 'id') {
      return;
    }
    const field = fields.get(name);
    const problem =
      field?.rollup !== undefined
        ? 'is a @Rollup: it changes with the records of another entity'
        : field?.derived?.when === 'read'
          ? "is a @Derived of when: 'read': it is never stored"
          : field === undefined && !fieldsOf(cls).some((f) => f.name === name)
            ? 'is no field of the entity'
            : undefined;
    if (problem === undefined) {
      return;
    }
    throw new DeveloperError(
      'leyyo.entity.invalid-lookup',
      `${entity}: the lookup key ${key} reads ${path}, which ${problem}`,
      {
        entity,
        key,
        field: path,
        hint: 'A lookup is cached and embedded in other records and services, and cleared only when its record is written; it is read with only its own fields. So it holds stored fields of the record itself.',
        fix: `Show ${path} in the record or a view instead, or take the lookup key from a stored field of the record (a @Derived of when 'always' stores a computed value).`,
      },
    );
  }

  /** The code field of an entity: the first one; `verify` refuses a second. */
  private _code(fields: ReadonlyMap<string, EntityField>): string | undefined {
    return [...fields.values()].find((f) => f.unique?.isCode === true)?.name;
  }

  /**
   * The resolved `onDelete` of a relation.
   * @throws {DeveloperError} `leyyo.entity.mark-needs-current`: a mark is written only into
   * refs that follow their source; `leyyo.entity.cascade-needs-trash`: cascaded owners go to
   * the trash; `leyyo.entity.cascade-many`: `cascade` works on single relations only.
   */
  private _onDelete(
    cls: AnyClass,
    name: string,
    relation: {
      readonly onDelete?: OnDelete;
      readonly mode?: RefMode;
      readonly isMany?: boolean;
      readonly role?: RelationRole;
    },
    entityOptions: EntityOptions,
  ): OnDelete {
    const isParent = relation.role === 'parent';
    // An entity's default of cascade reaches single relations only; a many relation keeps then.
    const byEntity =
      relation.isMany === true && entityOptions.onDelete === 'cascade'
        ? 'keep'
        : entityOptions.onDelete;
    // A parent's defaults win over the entity's: the field says more than the entity.
    const onDelete = relation.onDelete ?? (isParent ? 'cascade' : byEntity) ?? 'keep';
    const mode = relation.mode ?? (isParent ? 'current' : entityOptions.mode);
    const params = { entity: getFqn(cls) ?? cls.name, field: name };
    if (onDelete === 'cascade' && relation.isMany === true) {
      // An owner of many sources would go to the trash with any one of them.
      throw new DeveloperError(
        'leyyo.entity.cascade-many',
        `${params.entity}.${name}: onDelete cascade works on single relations only`,
        {
          ...params,
          hint: 'An owner of many sources would go to the trash with any one of them.',
          fix: "Use onDelete: 'keep', 'mark' or 'restrict' on the isMany relation, or make it a single relation.",
        },
      );
    }
    if (onDelete === 'cascade' && entityOptions.softDelete === false) {
      throw new DeveloperError(
        'leyyo.entity.cascade-needs-trash',
        `${params.entity}.${name}: onDelete cascade moves owners to the trash; the owner entity needs softDelete`,
        {
          ...params,
          hint: 'A cascade marks the owners deleted with their source, as one delete; an entity without soft delete cannot take the mark.',
          fix: "Remove softDelete: false from the owner's @Entity, or use onDelete: 'keep', 'mark' or 'restrict'.",
        },
      );
    }
    if (onDelete === 'mark' && mode !== 'current') {
      throw new DeveloperError(
        'leyyo.entity.mark-needs-current',
        `${params.entity}.${name}: onDelete mark is written only into refs that follow their source (mode current)`,
        {
          ...params,
          hint: 'A historical ref never changes after it is written, so a deletion mark could not reach it.',
          fix: "Set mode: 'current' on the relation (or the entity), or use onDelete: 'keep' or 'restrict'.",
        },
      );
    }
    return onDelete;
  }

  /**
   * The resolved inverse side; its kind and role are read from the target when asked, since the
   * target's definition may need this one first (two entities with inverses of each other).
   */
  private _inverse(
    cls: AnyClass,
    name: string,
    target: () => AnyClass,
    field: string,
  ): InverseField {
    const resolved = target();
    const mirrored = (): RelationField =>
      this._mirrored(this.of(cls), name, { target: resolved, field });
    return {
      target: resolved,
      field,
      get kind(): RelationKind {
        const kind = mirrored().kind;
        return kind === 'many-to-one' ? 'one-to-many' : kind;
      },
      get role(): RelationRole {
        return mirrored().role;
      },
    };
  }

  /**
   * The relation an inverse side mirrors.
   * @throws {DeveloperError} `leyyo.entity.invalid-inverse` when the target is no entity, or its
   * field is no relation back to this entity.
   */
  private _mirrored(
    def: EntityDefinition,
    name: string,
    inverse: { readonly target: AnyClass; readonly field: string },
  ): RelationField {
    const { target, field } = inverse;
    const relation = this.isEntity(target)
      ? this.of(target).fields.get(field)?.relation
      : undefined;
    if (relation?.target !== def.cls) {
      throw new DeveloperError(
        'leyyo.entity.invalid-inverse',
        `${def.fqn}.${name}: the inverse names ${target.name}.${field}, which is no relation to ${def.fqn}`,
        {
          entity: def.fqn,
          field: name,
          target: target.name,
          targetField: field,
          hint: 'An inverse side mirrors a relation of the other entity that targets this one; that relation holds the refs.',
          fix: `Point the inverse at the relation back: @Inverse(() => ${target.name}, '<field>') where ${target.name}.<field> is @Relation(() => ${def.cls.name}).`,
        },
      );
    }
    return relation;
  }

  private _isText(node: TypeNode): boolean {
    if (node.kind === 'ref') {
      return node.name === 'leyyo.core.PlainText' || node.name === 'string';
    }
    if (node.kind === 'union') {
      return node.items.some((n) => this._isText(n));
    }
    return false;
  }
}

/** Reads entity definitions and the shapes of their refs. */
export const entityMeta: EntityMeta = new EntityMetaImpl();

// The JSON Schema of a relation field reads its definition here (`x-leyyo.relation`): of the
// entity itself, or of the entity whose class declared the field (a DTO mapped from it).
relationInfo.use((owner, metadata, field) => {
  const relation = entityMeta.fieldIn(owner, metadata, field)?.field.relation;
  return relation === undefined
    ? undefined
    : { target: entityMeta.of(relation.target).fqn, kind: relation.kind, role: relation.role };
});
