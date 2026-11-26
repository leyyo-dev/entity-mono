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
import { texts } from '@leyyo/common-i18n';
import { entityContext } from './context.ts';
import {
  defs,
  isSystemField,
  PlainId,
  type DerivedDefinition,
  type EntityOptions,
} from './decorators.ts';
import type { PairKey } from '@leyyo/entity-types';
import type { DerivedWhen } from './derived-when.ts';
import type { SearchLevel } from '@leyyo/entity-types';
import { EntityGraph } from './graph.ts';
import type { OnDelete } from './on-delete.ts';
import type { PortionMode } from './portion-mode.ts';
import type { UnknownFieldPolicy } from './unknown-field-policy.ts';

/** The flags of a field. */
export interface FieldFlags {
  readonly isFilterable: boolean;
  /** `matches` takes a regular expression on it (`@Filterable({ isRegex: true })`). */
  readonly isRegexFilterable: boolean;
  readonly isSortable: boolean;
  readonly isInHistory: boolean;
  /** Sent by a list that names no fields (`@InList`). */
  readonly isInList: boolean;
  readonly isClonable: boolean;
  readonly isI18n: boolean;
  /** Written by `insert` only (`@Immutable`). */
  readonly isImmutable: boolean;
  /** Stored encrypted by `@leyyo/protect` (`@Encrypted`). */
  readonly isEncrypted: boolean;
}

/** A relation field, resolved. */
export interface RelationField {
  readonly target: AnyClass;
  readonly mode: PortionMode;
  readonly isInPortion: boolean;
  readonly isMany: boolean;
  readonly cycleDepth: number;
  readonly onDelete: OnDelete;
}

/** An enum field, resolved. */
export interface EnumField {
  readonly keys: readonly string[];
  readonly mode: PortionMode;
  readonly isInPortion: boolean;
  readonly isMany: boolean;
}

/** A file field (`@FileRelation`), resolved. */
export interface FileField {
  /** The name of its file hook in `fileHooks` of `@leyyo/file`. */
  readonly hook: string;
  readonly isMany: boolean;
  /** Stored as `{ pair: { id }, custom }`. */
  readonly isWrapped: boolean;
}

/** A derived field. */
export interface DerivedField {
  readonly from: readonly string[];
  readonly when: DerivedWhen;
  readonly compute: DerivedDefinition['compute'];
}

/** A field of an entity with everything its decorators say. */
export interface EntityField {
  readonly name: string;
  readonly flags: FieldFlags;
  readonly unique?: { readonly with: readonly string[]; readonly isCode: boolean };
  readonly relation?: RelationField;
  /** A relation to a record of any entity, `{ entity, id }` (`@Polymorphic`). */
  readonly polymorphic?: { readonly isMany: boolean };
  /** A file of the file service (`@FileRelation`). */
  readonly file?: FileField;
  readonly enum?: EnumField;
  readonly derived?: DerivedField;
  /** The pair key the field fills (`@InPair`). */
  readonly pairKey?: PairKey;
  /** Its level in the search document (`@Search`). */
  readonly search?: SearchLevel;
  /** Its parts are stored next to it (`@DateParts`). */
  readonly hasDateParts: boolean;
  /** An exchange amount (`@Exchange`). */
  readonly exchange?: { readonly at?: string };
}

/**
 * The pair of an entity, the same keys for every entity; each key comes from a field or a function.
 * A missing name falls back to the `name` field, else the id.
 */
interface PairSpec {
  /** The field of each pair key that comes from a field. */
  readonly fields: Readonly<Partial<Record<PairKey, string>>>;
  /** The function of each pair key that is computed. */
  readonly computed: NonNullable<EntityOptions['pair']>;
}

/** An entity with its options (defaults applied) and its fields. */
export interface EntityDefinition {
  readonly cls: AnyClass;
  readonly fqn: string;
  readonly isolation: readonly string[];
  readonly hasSoftDelete: boolean;
  /** The verbs of a record without a route of their own (`@Entity({ actions })`). */
  readonly actions: readonly string[];
  readonly mode: PortionMode | undefined;
  readonly onDelete: OnDelete;
  readonly unknownFields: UnknownFieldPolicy;
  readonly schema: number | undefined;
  readonly upgrades: EntityOptions['upgrades'];
  /** What the entity's pair holds besides `id`. */
  readonly pair: PairSpec;
  /** The decorated fields, by name. */
  readonly fields: ReadonlyMap<string, EntityField>;
  /** The unique field callers may send instead of the id (`@Unique({ isCode: true })`). */
  readonly code: string | undefined;
  /** The date fields whose parts are stored, `@DateParts` fields and system dates. */
  readonly dateParts: readonly string[];
  /** Days a trashed record waits before it is removed; `undefined` for the settings' value. */
  readonly trashRetentionDays: number | undefined;
  /**
   * The paths of the search document by level (`name`, `brand.name` for a relation); both empty for
   * an entity that is not searched.
   */
  readonly search: { readonly high: readonly string[]; readonly middle: readonly string[] };
}

/**
 * One field of a portion: a relation or an enum, stored as `{ id }` (or `{ id }[]`) plus the
 * nested fields of `shape`; an empty shape is a basic portion.
 */
export interface PortionNode {
  readonly kind: 'relation' | 'enum';
  readonly target?: AnyClass;
  readonly mode: PortionMode;
  readonly isMany: boolean;
  readonly shape: PortionShape;
  /** The allowed values of an enum; their texts are under the FQN of the list (`defineLiteral`). */
  readonly keys?: readonly string[];
}

/** The fields of a portion besides `id`, by name. */
export type PortionShape = Readonly<Record<string, PortionNode>>;

const FLAG_DEFS = {
  isFilterable: defs.filterable,
  isSortable: defs.sortable,
  isInHistory: defs.inHistory,
  isInList: defs.inList,
  isClonable: defs.clonable,
  isI18n: defs.i18n,
  isImmutable: defs.immutable,
  isEncrypted: defs.encrypted,
} as const;

/**
 * Fields the repository writes. They are never relations or enums of the entity, so no source
 * change ever rewrites them; isolation fields stay `{ id }` as written.
 */
const SYSTEM_FIELDS = ['id', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];

/** Nesting deeper than this is allowed but warned about. */
const DEEP = 3;

const log = logger.named('leyyo.entity.EntityMeta');

/** The texts of an entity by group, each by key (`title`, `title#hint`); see `entityMeta.texts`. */
export interface EntityTexts {
  readonly meta: Readonly<Record<string, string>>;
  readonly property: Readonly<Record<string, string>>;
  readonly actions: Readonly<Record<string, string>>;
}
/** Reads entity definitions and the shapes of their portions. */
export interface EntityMeta {
  /** Whether the class carries `@Entity`. */
  isEntity(cls: AnyClass): boolean;
  /**
   * The definition of an entity class.
   * @throws {DeveloperError} `leyyo.entity.not-entity`, `leyyo.entity.missing-mode`.
   */
  of(cls: AnyClass): EntityDefinition;
  /**
   * The portion of an entity: the fields besides `id` that other entities embed. A target that is
   * already on the path stays `{ id }` once its relation's `cycleDepth` is used up.
   */
  portion(cls: AnyClass): PortionShape;
  /**
   * The dependency graph of the entities (all defined so far by default): relations and every
   * place each entity is stored, nested portions included.
   */
  graph(classes?: readonly AnyClass[]): EntityGraph;
  /**
   * The texts of an entity from the files of `@leyyo/common-i18n`, under its FQN: `meta` (its own
   * texts, `title`, `title#plural`), `property` (field labels, `title#hint`) and `actions` (action
   * labels). The language is the entity context's, else the call's; a missing text is left out.
   */
  texts(cls: AnyClass, options?: { readonly language?: string }): EntityTexts;
  /** The depth of a shape: 0 for a basic portion. */
  depth(shape: PortionShape): number;
  /**
   * Checks every entity defined so far: targets are entities, isolations fit, derived and unique
   * fields name existing fields, no field starts with `_`. Warns about plain `...Id` text fields and
   * portions deeper than three levels. The repository calls it before the first use.
   * @throws {DeveloperError} `leyyo.entity.reserved-field`, `invalid-relation`, `isolation-mismatch`,
   * `missing-mode`, `invalid-derived`, `invalid-unique`, `invalid-exchange`, `invalid-date-parts`,
   * `invalid-code`.
   */
  verify(classes?: readonly AnyClass[]): void;
}

class EntityMetaImpl implements EntityMeta {
  private readonly _cache = new WeakMap<AnyClass, EntityDefinition>();

  isEntity(cls: AnyClass): boolean {
    return registry.has(cls, defs.entity);
  }

  of(cls: AnyClass): EntityDefinition {
    const cached = this._cache.get(cls);
    if (cached !== undefined) {
      return cached;
    }
    const [entry] = registry.decoratorsOf(cls, { def: defs.entity });
    if (entry === undefined) {
      throw new DeveloperError('leyyo.entity.not-entity', `${cls.name} is not an entity`, {
        cls: cls.name,
        hint: 'Repositories, relations and views read the definition that @Entity puts on the class.',
        fix: `Decorate the class with its FQN: @Entity('velo.sales.${cls.name}') class ${cls.name} { ... }, or pass an entity class instead.`,
      });
    }
    const options = entry.options as EntityOptions;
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
    const definition: EntityDefinition = {
      cls,
      fqn: getFqn(cls) ?? cls.name,
      isolation: options.isolation ?? [],
      hasSoftDelete: options.softDelete ?? true,
      actions: [...(options.actions ?? [])],
      mode: options.mode,
      onDelete: options.onDelete ?? 'keep',
      unknownFields: options.unknownFields ?? 'preserve',
      schema: options.schema,
      upgrades: options.upgrades,
      pair: this._pair(cls, fields, options),
      fields,
      code: this._code(fields),
      dateParts: [
        ...[...fields.values()].filter((f) => f.hasDateParts).map((f) => f.name),
        ...(options.dateParts ?? []),
      ],
      trashRetentionDays: options.trashRetentionDays,
      search: this._search(fields),
    };
    this._cache.set(cls, definition);
    return definition;
  }

  portion(cls: AnyClass): PortionShape {
    return this._shape(cls, [cls]);
  }

  graph(classes: readonly AnyClass[] = registry.classesBy(defs.entity)): EntityGraph {
    return new EntityGraph(classes, this);
  }

  texts(cls: AnyClass, options: { readonly language?: string } = {}): EntityTexts {
    const language = options.language ?? entityContext.language();
    const all = texts.entries(this.of(cls).fqn, language === undefined ? {} : { language });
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

  depth(shape: PortionShape): number {
    return Math.max(0, ...Object.values(shape).map((n) => 1 + this.depth(n.shape)));
  }

  verify(classes: readonly AnyClass[] = registry.classesBy(defs.entity)): void {
    for (const cls of classes) {
      this._verify(cls);
    }
  }

  private _verify(cls: AnyClass): void {
    const def = this.of(cls);
    const declared = new Set([
      ...fieldsOf(cls)
        .map((f) => f.name)
        .filter((name) => !isSystemField(cls, name)),
      ...def.fields.keys(),
      ...def.isolation,
    ]);
    for (const name of declared) {
      if (name.startsWith('_')) {
        throw new DeveloperError(
          'leyyo.entity.reserved-field',
          `${def.fqn}.${name}: fields starting with _ belong to the repository`,
          {
            entity: def.fqn,
            field: name,
            hint: 'The repository keeps its own fields (_portion, _trash, ...) in every record; a field of the entity would clash with them.',
            fix: `Rename the field without the leading underscore, e.g. ${name.replace(/^_+/, '')}.`,
          },
        );
      }
    }
    this._verifyEncrypted(def);
    for (const field of def.fields.values()) {
      const params = { entity: def.fqn, field: field.name };
      const isSystem = SYSTEM_FIELDS.includes(field.name) || def.isolation.includes(field.name);
      const isPortion =
        field.relation !== undefined ||
        field.enum !== undefined ||
        field.polymorphic !== undefined ||
        field.file !== undefined;
      if (isSystem && isPortion) {
        throw new DeveloperError(
          'leyyo.entity.system-portion',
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
              hint: 'A relation stores the portion of its target, which only an @Entity class defines.',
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
    for (const [key, name] of Object.entries(def.pair.fields)) {
      const field = def.fields.get(name);
      const node = fieldsOf(cls).find((f) => f.name === name)?.node;
      const isText = node !== undefined && this._isText(node);
      const ok = key === 'name' ? isText || field?.flags.isI18n === true : isText;
      if (!ok) {
        throw new DeveloperError(
          'leyyo.entity.invalid-pair-field',
          `${def.fqn}.${name}: a pair field is a text (or an I18n text for name)`,
          {
            entity: def.fqn,
            field: name,
            key,
            hint: 'A pair is shown as a label, so its fields are texts; only name may be an I18n map, flattened to the language.',
            fix: `Declare ${name} as a string (name may also be an @I18n() field), or compute the ${key} with @Entity(fqn, { pair: { ${key}: (d) => ... } }).`,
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
    const depth = this.depth(this.portion(cls));
    if (depth > DEEP) {
      log.warn('a portion is nested deeper than three levels', { entity: def.fqn, depth });
    }
  }

  private _shape(cls: AnyClass, path: readonly AnyClass[]): PortionShape {
    const shape: Record<string, PortionNode> = {};
    for (const field of this.of(cls).fields.values()) {
      if (field.enum?.isInPortion === true) {
        const { mode, isMany, keys } = field.enum;
        shape[field.name] = { kind: 'enum', mode, isMany, keys, shape: {} };
      }
      const relation = field.relation;
      if (relation?.isInPortion === true) {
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
   * sorted, unique, searched, in the pair or in a portion, and never a system or isolation field.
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
        // The pair source also by default (a field named `name`), not only by @InPair.
        ...(field.pairKey !== undefined || Object.values(def.pair.fields).includes(field.name)
          ? ['@InPair']
          : []),
        ...(field.relation === undefined ? [] : ['@Relation']),
        ...(field.enum === undefined ? [] : ['@Enum']),
        ...(field.polymorphic === undefined ? [] : ['@Polymorphic']),
        ...(field.file === undefined ? [] : ['@FileRelation']),
        ...(field.exchange === undefined ? [] : ['@Exchange']),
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
            hint: 'An encrypted value is a different payload on every write; a store cannot compare, sort, index or search it, and pairs and portions are copied to other records and caches in clear.',
            fix: `Remove ${clashes.join(', ')} from ${field.name}, or keep a separate field that is not secret (a masked copy such as the last four digits) for finding and showing it.`,
          },
        );
      }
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
    } as unknown as FieldFlags;
    const mode = (given: PortionMode | undefined): PortionMode => {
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
    const enumDef = options(defs.enum);
    const unique = options(defs.unique);
    const polymorphic = options(defs.polymorphic);
    const file = options(defs.fileRelation);
    const derived = options(defs.derived);
    const inPair = options(defs.inPair);
    const search = options(defs.search);
    const exchange = options(defs.exchange);
    if ([relation, enumDef, polymorphic, file].filter((o) => o !== undefined).length > 1) {
      throw new DeveloperError(
        'leyyo.entity.invalid-relation',
        `${getFqn(cls) ?? cls.name}.${name}: a field is one of a relation, an enum, a polymorphic relation or a file`,
        {
          entity: getFqn(cls) ?? cls.name,
          field: name,
          hint: 'Each of them stores the field in its own shape ({ id }, { id: key }, { entity, id }, a file portion), so a field takes only one.',
          fix: `Keep one of @Relation, @Enum, @Polymorphic and @FileRelation on ${name}; use another field for the other.`,
        },
      );
    }
    return {
      name,
      flags,
      ...(unique === undefined
        ? {}
        : { unique: { with: unique.with ?? [], isCode: unique.isCode === true } }),
      ...(polymorphic === undefined
        ? {}
        : { polymorphic: { isMany: polymorphic.isMany === true } }),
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
              target: relation.target(),
              mode: mode(relation.mode),
              isInPortion: relation.inPortion ?? false,
              isMany: relation.isMany ?? false,
              cycleDepth: relation.cycleDepth ?? 0,
              onDelete: this._onDelete(cls, name, relation, entityOptions),
            },
          }),
      ...(enumDef === undefined
        ? {}
        : {
            enum: {
              keys: enumDef.keys,
              mode: mode(enumDef.mode),
              isInPortion: enumDef.inPortion ?? false,
              isMany: enumDef.isMany ?? false,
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
      ...(inPair === undefined ? {} : { pairKey: inPair.key }),
      ...(search === undefined ? {} : { search: search.level }),
      hasDateParts: has(defs.dateParts),
      ...(exchange === undefined
        ? {}
        : { exchange: exchange.at === undefined ? {} : { at: exchange.at } }),
    };
  }

  /**
   * The pair spec: each key from one field or one function; `name` from the `name` field when
   * nothing else gives it.
   * @throws {DeveloperError} `leyyo.entity.invalid-pair` for a key given twice.
   */
  private _pair(
    cls: AnyClass,
    fields: ReadonlyMap<string, EntityField>,
    options: EntityOptions,
  ): PairSpec {
    const computed = options.pair ?? {};
    const byKey: Partial<Record<PairKey, string>> = {};
    for (const field of fields.values()) {
      const key = field.pairKey;
      if (key === undefined) {
        continue;
      }
      if (byKey[key] !== undefined || computed[key] !== undefined) {
        throw new DeveloperError(
          'leyyo.entity.invalid-pair',
          `${getFqn(cls) ?? cls.name}: the pair key ${key} comes from one field or one function`,
          {
            entity: getFqn(cls) ?? cls.name,
            key,
            field: field.name,
            hint: 'Each pair field has one source; two would leave it unclear which value the pair shows.',
            fix: `Keep @InPair('${key}') on one field, or the ${key} function of @Entity(fqn, { pair }), not both.`,
          },
        );
      }
      byKey[key] = field.name;
    }
    const hasName = fields.has('name') || fieldsOf(cls).some((f) => f.name === 'name');
    if (byKey.name === undefined && computed.name === undefined && hasName) {
      byKey.name = 'name';
    }
    return { fields: byKey, computed };
  }

  /** The code field of an entity: the first one; `verify` refuses a second. */
  private _code(fields: ReadonlyMap<string, EntityField>): string | undefined {
    return [...fields.values()].find((f) => f.unique?.isCode === true)?.name;
  }

  /**
   * The resolved `onDelete` of a relation.
   * @throws {DeveloperError} `leyyo.entity.mark-needs-current`: a mark is written only into
   * portions that follow their source; `leyyo.entity.cascade-needs-trash`: cascaded owners go to
   * the trash; `leyyo.entity.cascade-many`: `cascade` works on single relations only.
   */
  private _onDelete(
    cls: AnyClass,
    name: string,
    relation: {
      readonly onDelete?: OnDelete;
      readonly mode?: PortionMode;
      readonly isMany?: boolean;
    },
    entityOptions: EntityOptions,
  ): OnDelete {
    // An entity's default of cascade reaches single relations only; a many relation keeps then.
    const byEntity =
      relation.isMany === true && entityOptions.onDelete === 'cascade'
        ? 'keep'
        : entityOptions.onDelete;
    const onDelete = relation.onDelete ?? byEntity ?? 'keep';
    const mode = relation.mode ?? entityOptions.mode;
    const params = { entity: getFqn(cls) ?? cls.name, field: name };
    if (onDelete === 'cascade' && relation.isMany === true) {
      // An owner of many sources would go to the trash with any one of them.
      throw new DeveloperError(
        'leyyo.entity.cascade-many',
        `${params.entity}.${name}: onDelete cascade works on single relations only`,
        {
          ...params,
          hint: 'An owner of many sources would go to the trash with any one of them.',
          fix: "Use onDelete: 'keep' or 'mark' on the isMany relation, or make it a single relation.",
        },
      );
    }
    if (onDelete === 'cascade' && entityOptions.softDelete === false) {
      throw new DeveloperError(
        'leyyo.entity.cascade-needs-trash',
        `${params.entity}.${name}: onDelete cascade moves owners to the trash; the owner entity needs softDelete`,
        {
          ...params,
          hint: 'A cascade only trashes owners, so they can be restored with their source; an entity without trash cannot take them.',
          fix: "Remove softDelete: false from the owner's @Entity, or use onDelete: 'keep' or 'mark'.",
        },
      );
    }
    if (onDelete === 'mark' && mode !== 'current') {
      throw new DeveloperError(
        'leyyo.entity.mark-needs-current',
        `${params.entity}.${name}: onDelete mark is written only into portions that follow their source (mode current)`,
        {
          ...params,
          hint: 'A historical portion never changes after it is written, so a deletion mark could not reach it.',
          fix: "Set mode: 'current' on the relation (or the entity), or use onDelete: 'keep'.",
        },
      );
    }
    return onDelete;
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

/** Reads entity definitions and the shapes of their portions. */
export const entityMeta: EntityMeta = new EntityMetaImpl();
