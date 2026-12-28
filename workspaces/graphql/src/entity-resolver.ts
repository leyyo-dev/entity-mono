import {
  arrayType,
  builtin,
  defineValidator,
  DeveloperError,
  Field,
  fieldsOf,
  generic,
  getFqn,
  Input,
  NoInput,
  OmitType,
  Output,
  MergePatchType,
  PartialType,
  refType,
  registry,
  toNode,
  unionType,
  type AnyClass,
  type DtoClass,
  type HandlerContext,
  type UniversalDecorator,
} from '@leyyo/core';
import { HttpList, PageQuery } from '@leyyo/common-http';
import {
  mergePatch,
  entityMeta,
  entityNames,
  repositories,
  RevisionRequiredError,
  systemFieldsOf,
  type EntityDocument,
  type EntityField,
  type Repo,
} from '@leyyo/entity';
import type { FilterCondition, FilterOrder, DisplayLookup, Pagination } from '@leyyo/entity-types';
import { graphqlEngine, GraphqlField, GraphqlMutation, GraphqlQuery } from '@leyyo/graphql';
import { FilterConditionDto } from './filter-condition.dto.ts';
import { FilterOrderDto } from './filter-order.dto.ts';
import { lookupTypes } from './lookup-types.ts';
import { FQN } from './leyyo/namespace.ts';

/** The id of a record. */
export interface IdInput {
  id: string;
}

/** The ids whose lookups are wanted (at most 1000). */
export interface IdsInput {
  ids: string[];
}

/** The id and the revision the caller read. */
export interface RevisionInput extends IdInput {
  revision?: number;
}

/** A page: `limit` and `offset`, corrected to 1–100 and a non-negative offset. */
export interface PageInput {
  limit: number;
  offset: number;
}

/**
 * How a list is paged by page tokens (Google AIP-158, the leyyo rule `pag.7`; entity-943), as
 * `?pageToken` and `?count` of the HTTP lists: `pageToken` takes the `pagination.nextPageToken` of
 * the page before and reads the page after it by keyset over the sort and the id, never counted,
 * with no offset; `count: false` leaves the count out (`pagination.more` in place of `total`). A
 * token that is not one, or one of another sort, other filters or another search, is
 * `InvalidPageTokenError` (400).
 * @see Google AIP-158
 */
export interface PageTokenInput {
  pageToken?: string;
  count?: boolean;
}

/** A page of lookups; `query` is the search text (refused until search exists). */
export interface LookupSearchInput extends PageInput {
  query?: string;
}

/** The search, the conditions and the sort of `<plural>Filter`, and its page. */
export interface FilterInput extends PageInput, PageTokenInput {
  query?: string;
  where?: FilterCondition[];
  orderBy?: FilterOrder[];
}

/** The most ids of one `<name>LookupsOf`, as `POST .../lookups` of `@leyyo/entity-http`. */
const MAX_IDS = 1000;

/** A list has at most this many items; more is a `ValidationError` of the input. */
const MaxItems = defineValidator<number>({
  fqn: FQN.of('MaxItems'),
  message: 'Must have at most {{max}} items',
  check: (value, max) => (Array.isArray(value) && value.length > max ? { max } : undefined),
  properties: { 'json-schema': (max) => ({ maxItems: max }) },
});

/** Names of an entity's fields: the entity's own, in camelCase, and its plural. */
export interface EntityResolverOptions {
  /** `product` by default: the entity class's name in camelCase. */
  readonly name?: string;
  /** `products` by default: the name with an English plural ending. */
  readonly plural?: string;
  /**
   * The relations that get a record field (`brandRecord`, the whole view of the brand): none by
   * default, the names of the relation fields (`['brand']`), or `true` for every one. A record
   * field reads the target with the caller's query filter, but not with the guards and permissions
   * of the target's own resolver or controller: name only relations whose target every caller of
   * this resolver may read.
   */
  readonly records?: boolean | readonly string[];
}

/**
 * The standard fields of an entity (for `Product`):
 *
 * | Method | Field | Does |
 * | --- | --- | --- |
 * | `one` | `product(id)` | one view |
 * | `list` | `products(limit, offset, pageToken, count)` | a page of views |
 * | `filter` | `productsFilter(query, where, orderBy, limit, offset, pageToken, count)` | a page of the views that match |
 * | `lookups` | `productLookups(query, limit, offset)` | a page of lookups |
 * | `lookupsOf` | `productLookupsOf(ids)` | the lookups of the ids (at most 1000), in their order |
 * | `lookup` | `productLookup(id)` | one lookup |
 * | `create` | `createProduct(...)` | inserts |
 * | `replace` | `replaceProduct(id, revision, ...)` | replaces the declared fields |
 * | `patch` | `patchProduct(id, revision, ...)` | a JSON Merge Patch (RFC 7396): `null` clears a field, an object merges |
 * | `remove` | `removeProduct(id, revision)` | to the trash (for good without one); `true` |
 * | `clone` | `cloneProduct(id, ...)` | the clonable fields and the given ones |
 */
export interface EntityResolverShape {
  one(input: IdInput): Promise<EntityDocument>;
  list(input: PageInput & PageTokenInput): Promise<HttpList<EntityDocument>>;
  filter(input: FilterInput): Promise<HttpList<EntityDocument>>;
  lookups(input: LookupSearchInput): Promise<HttpList<DisplayLookup>>;
  /** The display lookups of the given ids, in one call (`productLookupsOf(ids)`). */
  lookupsOf(input: IdsInput): Promise<HttpList<DisplayLookup>>;
  lookup(input: IdInput): Promise<DisplayLookup>;
  create(input: EntityDocument): Promise<EntityDocument>;
  replace(input: RevisionInput & EntityDocument): Promise<EntityDocument>;
  patch(input: RevisionInput & EntityDocument, ctx?: HandlerContext): Promise<EntityDocument>;
  remove(input: RevisionInput): Promise<boolean>;
  clone(input: IdInput & EntityDocument): Promise<EntityDocument>;
}

/** A class with the standard fields of an entity. */
export type EntityResolverClass = new () => EntityResolverShape;

/** The fields of an input DTO as a plain record, without the ones named. */
function recordOf(input: object, drop: readonly string[]): EntityDocument {
  return Object.fromEntries(
    Object.entries(input).filter(([k, v]) => !drop.includes(k) && v !== undefined),
  );
}

/**
 * The paging of the lookups, which page by offset only (`pag.5`, as `GET .../lookups`): without
 * the token of the next page, which they do not take back.
 */
function offsetPaging(pagination: Pagination): Pagination {
  const paging: Pagination = { ...pagination };
  delete paging.nextPageToken;
  return paging;
}

/**
 * The page token of a list and whether it is counted (`pageToken`, `count: false`; AIP-158, the
 * leyyo rule `pag.7`), as the window of the repository takes them.
 */
function tokenWindow(input: PageTokenInput): { pageToken?: string; shouldCount?: boolean } {
  return {
    ...(input.pageToken === undefined || input.pageToken === ''
      ? {}
      : { pageToken: input.pageToken }),
    ...(input.count === false ? { shouldCount: false } : {}),
  };
}

/** `product` → `products`, `category` → `categories`, `box` → `boxes`. */
function pluralOf(name: string): string {
  if (/[^aeiou]y$/.test(name)) {
    return `${name.slice(0, -1)}ies`;
  }
  return /(s|x|z|ch|sh)$/.test(name) ? `${name}es` : `${name}s`;
}

/**
 * The input DTOs of the mutations, made from the entity class: its `@Field`s are the
 * arguments, so values are checked against their types before the repository sees them.
 * @throws {DeveloperError} `leyyo.entity.graphql.missing-field-type` for a relation or an enum
 * without `@Field`.
 */
function inputsOf(entity: AnyClass): Record<'create' | 'replace' | 'patch' | 'clone', DtoClass> {
  const fqn = getFqn(entity) ?? entity.name;
  const declared = new Set(fieldsOf(entity).map((f) => f.name));
  for (const field of entityMeta.of(entity).fields.values()) {
    // A field of a part (`@EntityPart`) always has its @Field; the definition checks it.
    const isRelated = field.relation !== undefined || field.enum !== undefined;
    if (isRelated && field.part === undefined && !declared.has(field.name)) {
      throw new DeveloperError(
        'leyyo.entity.graphql.missing-field-type',
        `${fqn}.${field.name}: relations and enums of an entity served over GraphQL carry @Field, e.g. @Field('object')`,
        {
          entity: fqn,
          field: field.name,
          hint: 'The input types of the mutations are made from the @Field types of the entity; a field without one has no input type.',
          fix: `Add @Field next to the relation or enum: @Field('object') @Relation(() => Brand) ${field.name}!: { id: string };`,
        },
      );
    }
  }
  const record = entity as DtoClass<EntityDocument>;
  // The repository writes the id of a new record and the system fields of every one.
  const omitted = [...(declared.has('id') ? ['id'] : []), ...systemFieldsOf(entity)];
  const body = omitted.length > 0 ? OmitType(record, omitted) : record;

  class Create extends body {
    @Field('leyyo.core.PlainText | leyyo.core.Integer | undefined')
    id?: string | number;
  }

  class Replace extends body {
    @Field('leyyo.core.PlainText')
    id!: string;
    @Field('leyyo.core.Integer | undefined')
    revision?: number;
  }

  class Change extends MergePatchType(body) {
    @Field('leyyo.core.PlainText')
    id!: string;
    @Field('leyyo.core.Integer | undefined')
    revision?: number;
  }

  class Clone extends PartialType(body) {
    @Field('leyyo.core.PlainText')
    id!: string;
  }

  // Named after the entity in documents: `velo.orders.OrderCreate`, never `Create_2`.
  entityNames.nameType(Create, entity, 'Create', 'EntityResolver');
  entityNames.nameType(Replace, entity, 'Replace', 'EntityResolver');
  entityNames.nameType(Change, entity, 'Patch', 'EntityResolver');
  entityNames.nameType(Clone, entity, 'Clone', 'EntityResolver');
  return { create: Create, replace: Replace, patch: Change, clone: Clone };
}

/**
 * Marks a generated lookup field (`brand`, `category`) as one that follows the access of its
 * parent (finding graphql-229): it only hands on what the parent's view already holds, and the
 * parent was allowed when its own resolver ran. Tagged `opens-security`, so the handler compiler
 * of leyyo/core drops the security middleware of the app and of the class for it, as `@Public` of
 * a security package does; the field rules of the parent's DTO (`@CanView`, `@DenyView`) still
 * hide it. The class guard keeps covering the resolver's own operations and the record fields
 * (`brandRecord`), which read the related records with the caller's query filter.
 */
const followsParentDef = builtin(FQN.of('FollowsParent'), () =>
  registry.define({
    fqn: FQN.of('FollowsParent'),
    targets: ['method'],
    tags: ['opens-security'],
  }),
);
const FollowsParent = followsParentDef.factory(() => followsParentDef.decorate());

/** The ids of the related records a parent holds in a relation field (`{ id }` or `{ id }[]`). */
function idsOf(value: unknown): string[] {
  const refs = Array.isArray(value) ? (value as unknown[]) : [value];
  return refs.flatMap((p) => {
    const id = typeof p === 'object' && p !== null ? (p as { id?: unknown }).id : undefined;
    return typeof id === 'string' || typeof id === 'number' ? [String(id)] : [];
  });
}

/**
 * Adds a batch field that loads the records of a relation: `customer` (`{ id }` as stored) gets
 * `customerRecord`, the view of the customer, loaded with one `getMany` for every parent of the
 * operation; `null` for a missing one, and a list without the missing ones for a relation of many.
 */
function withRelation(base: EntityResolverClass, field: EntityField): EntityResolverClass {
  if (field.relation === undefined) {
    return base;
  }
  const relation: NonNullable<EntityField['relation']> = field.relation;
  const name = `${field.name}Record`;
  const target = toNode(relation.target);
  const item = relation.isMany ? arrayType(target) : unionType(target, refType('undefined'));

  class WithRelation extends base {
    /** The records of the relation of every parent of the operation, in their order. */
    @GraphqlField({ name, isBatch: true })
    @Output(arrayType(item))
    @NoInput()
    async [name](_input: undefined, ctx: HandlerContext): Promise<unknown[]> {
      const parents = (graphqlEngine.parentsOf(ctx) ?? []) as EntityDocument[];
      const ids = [...new Set(parents.flatMap((p) => idsOf(p[field.name])))];
      const r: Repo = repositories.of(relation.target);
      const found = (await r.getMany(ids)).filter((d) => d !== undefined);
      const views = await r.views(found);
      const byId = new Map(views.map((v) => [String(v['id']), v]));
      return parents.map((p) => {
        const own = idsOf(p[field.name]).flatMap((id) => {
          const view = byId.get(id);
          return view === undefined ? [] : [view];
        });
        return relation.isMany ? own : own[0];
      });
    }
  }

  return WithRelation;
}

/**
 * Types a relation field as the lookup it carries: `brand` (`{ id }` as stored, `JSON` as the
 * entity's `@Field('object')` declares it) is `brand: BrandLookup`, a relation of many
 * `[BrandLookup!]`. The views fill the lookups already (`repo.views`: one read per target entity
 * through its lookup source and the lookup cache), so the field only hands them on, once for every
 * parent of the operation, and reads nothing.
 */
function withLookup(base: EntityResolverClass, field: EntityField): EntityResolverClass {
  if (field.relation === undefined) {
    return base;
  }
  const lookup = toNode(lookupTypes.of(field.relation.target));
  const item = unionType(field.relation.isMany ? arrayType(lookup) : lookup, refType('undefined'));
  const name = field.name;

  class WithLookup extends base {
    /** The lookups the views filled the relation with, of every parent of the operation. */
    @GraphqlField({ name, isBatch: true })
    @FollowsParent()
    @Output(arrayType(item))
    @NoInput()
    [`${name}Lookup`](_input: undefined, ctx: HandlerContext): Promise<unknown[]> {
      const parents = (graphqlEngine.parentsOf(ctx) ?? []) as EntityDocument[];
      return Promise.resolve(parents.map((p) => p[name]));
    }
  }

  return WithLookup;
}

/**
 * Types an enum field as the lookup of its list: `category` (`{ id }` as stored, `JSON` as the
 * entity's `@Field('object')` declares it) is `category: BikeCategoryLookup`, an enum of many
 * `[BikeCategoryLookup!]`; `id` is the key, `name` its text. The views fill the lookups already, so the
 * field only hands them on, once for every parent of the operation.
 */
function withEnumLookup(base: EntityResolverClass, field: EntityField): EntityResolverClass {
  if (field.enum === undefined) {
    return base;
  }
  const lookup = toNode(lookupTypes.ofEnum(field.enum.keys));
  const item = unionType(field.enum.isMany ? arrayType(lookup) : lookup, refType('undefined'));
  const name = field.name;

  class WithEnumLookup extends base {
    /** The lookups the views filled the enum with, of every parent of the operation. */
    @GraphqlField({ name, isBatch: true })
    @FollowsParent()
    @Output(arrayType(item))
    @NoInput()
    [`${name}Lookup`](_input: undefined, ctx: HandlerContext): Promise<unknown[]> {
      const parents = (graphqlEngine.parentsOf(ctx) ?? []) as EntityDocument[];
      return Promise.resolve(parents.map((p) => p[name]));
    }
  }

  return WithEnumLookup;
}

/**
 * The standard GraphQL fields of an entity, served from its repository; per relation its field
 * typed as the target's lookup (`customer: CustomerLookup`, filled by the views) and a batch field
 * that loads the related records (`customerRecord`); per enum its field typed as the lookup of its
 * list (`category: BikeCategoryLookup`). The resolver's type is the entity:
 *
 * ```ts
 * @GraphqlResolver(Product)
 * export class ProductResolver extends EntityResolver(Product) {}
 * ```
 *
 * Own fields are added to the subclass; a standard one is changed by overriding its method.
 * @throws {DeveloperError} `leyyo.entity.not-entity`, `leyyo.entity.graphql.missing-field-type`,
 * `leyyo.entity.graphql.unnamed-enum` for an enum whose list has no FQN (`defineLiteral`).
 */
export function EntityResolver(
  entity: AnyClass,
  options: EntityResolverOptions = {},
): EntityResolverClass {
  const inputs = inputsOf(entity);
  /** The fields a patch may name: the entity's own, without its id and system fields. */
  let fieldNames: ReadonlySet<string> | undefined;
  const patchFields = (): ReadonlySet<string> => {
    const system = new Set(['id', ...systemFieldsOf(entity)]);
    fieldNames ??= new Set(
      fieldsOf(entity)
        .map((f) => f.name)
        .filter((n) => !system.has(n)),
    );
    return fieldNames;
  };
  const name = options.name ?? entity.name.charAt(0).toLowerCase() + entity.name.slice(1);
  const plural = options.plural ?? pluralOf(name);
  const pascal = name.charAt(0).toUpperCase() + name.slice(1);
  // An immutable entity takes no mutation that changes or deletes a record (entity-825).
  const isImmutable = entityMeta.of(entity).isImmutable;
  /** The decorators of a mutation that changes or deletes a record, left out when immutable. */
  const Writes =
    (...decorators: readonly UniversalDecorator[]): UniversalDecorator =>
    (value, context) => {
      if (!isImmutable) {
        // Applied bottom-up, as written above a method.
        for (const decorator of [...decorators].reverse()) {
          decorator(value, context);
        }
      }
    };
  const repo = (): Repo => repositories.of(entity);
  const lookup = lookupTypes.of(entity);

  class IdOnly {
    @Field('leyyo.core.PlainText')
    id!: string;
  }

  class IdRevision extends IdOnly {
    @Field('leyyo.core.Integer | undefined')
    revision?: number;
  }

  /**
   * The options of a write: the revision the caller read. An entity that requires it
   * (`@Entity({ requireRevision: true })`) refuses a write without it.
   * @throws {RevisionRequiredError}
   */
  const revisionOf = (input: RevisionInput): { readonly revision?: number } => {
    if (input.revision === undefined) {
      const def = repo().definition;
      if (def.isRevisionRequired) {
        throw new RevisionRequiredError({ entity: def.fqn, id: input.id });
      }
      return {};
    }
    return { revision: input.revision };
  };

  class Ids {
    @Field('List<leyyo.core.PlainText>')
    @MaxItems(MAX_IDS)
    ids!: string[];
  }

  class LookupSearch extends PageQuery {
    @Field('leyyo.core.PlainText | undefined')
    query?: string;
  }

  /** A page by offset, or the page after a page token (`pag.7`). */
  class TokenPage extends PageQuery {
    @Field('leyyo.core.PlainText | undefined')
    pageToken?: string;
    @Field('boolean | undefined')
    count?: boolean;
  }

  class Filter extends TokenPage {
    @Field('leyyo.core.PlainText | undefined')
    query?: string;
    @Field(unionType(arrayType(toNode(FilterConditionDto)), refType('undefined')))
    where?: FilterCondition[];
    @Field(unionType(arrayType(toNode(FilterOrderDto)), refType('undefined')))
    orderBy?: FilterOrder[];
  }

  class Resolver implements EntityResolverShape {
    /**
     *
     */
    @GraphqlQuery(name)
    @Input(IdOnly)
    @Output(entity)
    async one(input: IdInput): Promise<EntityDocument> {
      const r = repo();
      return r.viewOf(await r.get(input.id));
    }

    /**
     *
     */
    @GraphqlQuery(plural)
    @Input(TokenPage)
    @Output(generic(HttpList, entity))
    async list(input: PageInput & PageTokenInput): Promise<HttpList<EntityDocument>> {
      const r = repo();
      const page = await r.list(
        {},
        { limit: input.limit, offset: input.offset, ...tokenWindow(input) },
      );
      return HttpList.of(await r.views(page.items), page.pagination);
    }

    /**
     *
     */
    @GraphqlQuery(`${plural}Filter`)
    @Input(Filter)
    @Output(generic(HttpList, entity))
    async filter(input: FilterInput): Promise<HttpList<EntityDocument>> {
      const r = repo();
      const page = await r.list(
        {
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(input.where === undefined ? {} : { where: input.where }),
          ...(input.orderBy === undefined ? {} : { orderBy: input.orderBy }),
        },
        { limit: input.limit, offset: input.offset, ...tokenWindow(input) },
      );
      return HttpList.of(await r.views(page.items), page.pagination);
    }

    /**
     *
     */
    @GraphqlQuery(`${name}Lookups`)
    @Input(LookupSearch)
    @Output(generic(HttpList, lookup))
    async lookups(input: LookupSearchInput): Promise<HttpList<DisplayLookup>> {
      const r = repo();
      // As `GET .../lookups`: the high and middle fields are searched, only the lookup fields read.
      const select = r.lookupSelect();
      const page = await r.list(input.query === undefined ? {} : { query: input.query }, {
        limit: input.limit,
        offset: input.offset,
        scope: 'suggest',
        select,
      });
      return HttpList.of(
        page.items.map((d) => r.lookup(d)),
        offsetPaging(page.pagination),
      );
    }

    /**
     * The lookups of the ids, in their order, as `POST .../lookups`: read with the query filter, so a
     * missing record, a trashed one or one the caller may not read is left out; `pagination` is
     * empty.
     */
    @GraphqlQuery(`${name}LookupsOf`)
    @Input(Ids)
    @Output(generic(HttpList, lookup))
    async lookupsOf(input: IdsInput): Promise<HttpList<DisplayLookup>> {
      const r = repo();
      const docs = await r.getMany(input.ids);
      return HttpList.of(docs.flatMap((d) => (d === undefined ? [] : [r.lookup(d)])));
    }

    /** One lookup; a missing record is `RecordNotFoundError`, as `GET .../lookups/:id`. */
    @GraphqlQuery(`${name}Lookup`)
    @Input(IdOnly)
    @Output(lookup)
    async lookup(input: IdInput): Promise<DisplayLookup> {
      const r = repo();
      return r.lookup(await r.get(input.id));
    }

    /**
     *
     */
    @GraphqlMutation(`create${pascal}`)
    @Input(inputs.create)
    @Output(entity)
    async create(input: EntityDocument): Promise<EntityDocument> {
      const r = repo();
      return r.viewOf(await r.insert(recordOf(input, [])));
    }

    /**
     *
     */
    @Writes(GraphqlMutation(`replace${pascal}`), Input(inputs.replace), Output(entity))
    async replace(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
      const r = repo();
      return r.viewOf(
        await r.replace(input.id, recordOf(input, ['id', 'revision']), revisionOf(input)),
      );
    }

    /**
     *
     */
    @Writes(GraphqlMutation(`patch${pascal}`), Input(inputs.patch), Output(entity))
    async patch(
      input: RevisionInput & EntityDocument,
      ctx?: HandlerContext,
    ): Promise<EntityDocument> {
      const r = repo();
      // A JSON Merge Patch (RFC 7396), as the HTTP PATCH with merge-patch+json: an argument given
      // as null clears its field, an object merges into the stored one, a list replaces it.
      const changes = mergePatch.keepNulls(
        recordOf(input, ['id', 'revision']),
        ctx?.raw,
        patchFields(),
      );
      return r.viewOf(await r.merge(input.id, changes, revisionOf(input)));
    }

    /**
     *
     */
    @Writes(GraphqlMutation(`remove${pascal}`), Input(IdRevision), Output('boolean'))
    async remove(input: RevisionInput): Promise<boolean> {
      const r = repo();
      const options = revisionOf(input);
      if (r.definition.hasSoftDelete) {
        await r.trash(input.id, options);
      } else {
        await r.remove(input.id, options);
      }
      return true;
    }

    /**
     *
     */
    @GraphqlMutation(`clone${pascal}`)
    @Input(inputs.clone)
    @Output(entity)
    async clone(input: IdInput & EntityDocument): Promise<EntityDocument> {
      const r = repo();
      const source = await r.get(input.id);
      const clonable = [...entityMeta.of(entity).fields.values()]
        .filter((f) => f.flags.isClonable)
        .map((f) => f.name);
      const copied = Object.fromEntries(
        clonable.filter((n) => source[n] !== undefined).map((n) => [n, source[n]]),
      );
      return r.viewOf(await r.insert({ ...copied, ...recordOf(input, ['id']) }));
    }
  }

  const { records = false } = options;
  const hasRecord = (name: string): boolean =>
    typeof records === 'boolean' ? records : records.includes(name);
  // A resolver field sits on the type of the record; the refs in a part are answered inside it, as
  // the views filled them.
  const own = [...entityMeta.of(entity).fields.values()].filter((f) => f.part === undefined);
  return own.reduce<EntityResolverClass>(
    (base, field) =>
      withEnumLookup(
        withLookup(hasRecord(field.name) ? withRelation(base, field) : base, field),
        field,
      ),
    Resolver,
  );
}
