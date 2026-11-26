import {
  arrayType,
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
  PartialType,
  refType,
  toNode,
  unionType,
  type AnyClass,
  type DtoClass,
  type HandlerContext,
} from '@leyyo/core';
import { HttpList, PageQuery } from '@leyyo/common-http';
import {
  entityMeta,
  entityNames,
  repositories,
  systemFieldsOf,
  type EntityDocument,
  type EntityField,
  type Repo,
} from '@leyyo/entity';
import type { FilterCondition, FilterOrder, Pair } from '@leyyo/entity-types';
import { graphqlEngine, GraphqlField, GraphqlMutation, GraphqlQuery } from '@leyyo/graphql';
import { FilterConditionDto } from './filter-condition.dto.ts';
import { FilterOrderDto } from './filter-order.dto.ts';
import { pairTypes } from './pair-types.ts';

/** The id of a record. */
export interface IdInput {
  id: string;
}

/** The ids whose pairs are wanted (at most 1000). */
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

/** A page of pairs; `query` is the search text (refused until search exists). */
export interface PairSearchInput extends PageInput {
  query?: string;
}

/** The search, the conditions and the sort of `<plural>Filter`, and its page. */
export interface FilterInput extends PageInput {
  query?: string;
  where?: FilterCondition[];
  orderBy?: FilterOrder[];
}

/** The most ids of one `<name>PairsOf`, as `POST .../pairs` of `@leyyo/entity-http`. */
const MAX_IDS = 1000;

/** A list has at most this many items; more is a `ValidationError` of the input. */
const MaxItems = defineValidator<number>({
  fqn: 'leyyo.entity.graphql.MaxItems',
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
}

/**
 * The standard fields of an entity (for `Product`):
 *
 * | Method | Field | Does |
 * | --- | --- | --- |
 * | `one` | `product(id)` | one view |
 * | `list` | `products(limit, offset)` | a page of views |
 * | `filter` | `productsFilter(query, where, orderBy, limit, offset)` | a page of the views that match |
 * | `pairs` | `productPairs(query, limit, offset)` | a page of pairs |
 * | `pairsOf` | `productPairsOf(ids)` | the pairs of the ids (at most 1000), in their order |
 * | `pair` | `productPair(id)` | one pair |
 * | `create` | `createProduct(...)` | inserts |
 * | `replace` | `replaceProduct(id, revision, ...)` | replaces the declared fields |
 * | `patch` | `patchProduct(id, revision, ...)` | changes the given fields |
 * | `remove` | `removeProduct(id)` | to the trash (for good without one); `true` |
 * | `clone` | `cloneProduct(id, ...)` | the clonable fields and the given ones |
 */
export interface EntityResolverShape {
  one(input: IdInput): Promise<EntityDocument>;
  list(input: PageInput): Promise<HttpList<EntityDocument>>;
  filter(input: FilterInput): Promise<HttpList<EntityDocument>>;
  pairs(input: PairSearchInput): Promise<HttpList<Pair>>;
  pairsOf(input: IdsInput): Promise<HttpList<Pair>>;
  pair(input: IdInput): Promise<Pair>;
  create(input: EntityDocument): Promise<EntityDocument>;
  replace(input: RevisionInput & EntityDocument): Promise<EntityDocument>;
  patch(input: RevisionInput & EntityDocument): Promise<EntityDocument>;
  remove(input: IdInput): Promise<boolean>;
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
    if ((field.relation !== undefined || field.enum !== undefined) && !declared.has(field.name)) {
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
    @Field('leyyo.core.PlainText | leyyo.core.Integer | undefined') id?: string | number;
  }

  class Replace extends body {
    @Field('leyyo.core.PlainText') id!: string;
    @Field('leyyo.core.Integer | undefined') revision?: number;
  }

  class Change extends PartialType(body) {
    @Field('leyyo.core.PlainText') id!: string;
    @Field('leyyo.core.Integer | undefined') revision?: number;
  }

  class Clone extends PartialType(body) {
    @Field('leyyo.core.PlainText') id!: string;
  }

  // Named after the entity in documents: `velo.orders.OrderCreate`, never `Create_2`.
  entityNames.nameType(Create, entity, 'Create', 'EntityResolver');
  entityNames.nameType(Replace, entity, 'Replace', 'EntityResolver');
  entityNames.nameType(Change, entity, 'Patch', 'EntityResolver');
  entityNames.nameType(Clone, entity, 'Clone', 'EntityResolver');
  return { create: Create, replace: Replace, patch: Change, clone: Clone };
}

/** The ids of the related records a parent holds in a relation field (`{ id }` or `{ id }[]`). */
function idsOf(value: unknown): string[] {
  const portions = Array.isArray(value) ? (value as unknown[]) : [value];
  return portions.flatMap((p) => {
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
 * Types a relation field as the pair it carries: `brand` (`{ id }` as stored, `JSON` as the
 * entity's `@Field('object')` declares it) is `brand: BrandPair`, a relation of many
 * `[BrandPair!]`. The views fill the pairs already (`repo.views`: one read per target entity
 * through its pair source and the pair cache), so the field only hands them on, once for every
 * parent of the operation, and reads nothing.
 */
function withPair(base: EntityResolverClass, field: EntityField): EntityResolverClass {
  if (field.relation === undefined) {
    return base;
  }
  const pair = toNode(pairTypes.of(field.relation.target));
  const item = unionType(field.relation.isMany ? arrayType(pair) : pair, refType('undefined'));
  const name = field.name;

  class WithPair extends base {
    /** The pairs the views filled the relation with, of every parent of the operation. */
    @GraphqlField({ name, isBatch: true })
    @Output(arrayType(item))
    @NoInput()
    [`${name}Pair`](_input: undefined, ctx: HandlerContext): Promise<unknown[]> {
      const parents = (graphqlEngine.parentsOf(ctx) ?? []) as EntityDocument[];
      return Promise.resolve(parents.map((p) => p[name]));
    }
  }

  return WithPair;
}

/**
 * Types an enum field as the pair of its list: `category` (`{ id }` as stored, `JSON` as the
 * entity's `@Field('object')` declares it) is `category: BikeCategoryPair`, an enum of many
 * `[BikeCategoryPair!]`; `id` is the key, `name` its text. The views fill the pairs already, so the
 * field only hands them on, once for every parent of the operation.
 */
function withEnumPair(base: EntityResolverClass, field: EntityField): EntityResolverClass {
  if (field.enum === undefined) {
    return base;
  }
  const pair = toNode(pairTypes.ofEnum(field.enum.keys));
  const item = unionType(field.enum.isMany ? arrayType(pair) : pair, refType('undefined'));
  const name = field.name;

  class WithEnumPair extends base {
    /** The pairs the views filled the enum with, of every parent of the operation. */
    @GraphqlField({ name, isBatch: true })
    @Output(arrayType(item))
    @NoInput()
    [`${name}Pair`](_input: undefined, ctx: HandlerContext): Promise<unknown[]> {
      const parents = (graphqlEngine.parentsOf(ctx) ?? []) as EntityDocument[];
      return Promise.resolve(parents.map((p) => p[name]));
    }
  }

  return WithEnumPair;
}

/**
 * The standard GraphQL fields of an entity, served from its repository; per relation its field
 * typed as the target's pair (`customer: CustomerPair`, filled by the views) and a batch field
 * that loads the related records (`customerRecord`); per enum its field typed as the pair of its
 * list (`category: BikeCategoryPair`). The resolver's type is the entity:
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
  const name = options.name ?? entity.name.charAt(0).toLowerCase() + entity.name.slice(1);
  const plural = options.plural ?? pluralOf(name);
  const pascal = name.charAt(0).toUpperCase() + name.slice(1);
  const repo = (): Repo => repositories.of(entity);
  const pair = pairTypes.of(entity);

  class IdOnly {
    @Field('leyyo.core.PlainText') id!: string;
  }

  class Ids {
    @Field('List<leyyo.core.PlainText>') @MaxItems(MAX_IDS) ids!: string[];
  }

  class PairSearch extends PageQuery {
    @Field('leyyo.core.PlainText | undefined') query?: string;
  }

  class Filter extends PageQuery {
    @Field('leyyo.core.PlainText | undefined') query?: string;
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
    @Input(PageQuery)
    @Output(generic(HttpList, entity))
    async list(input: PageInput): Promise<HttpList<EntityDocument>> {
      const r = repo();
      const page = await r.list({}, { limit: input.limit, offset: input.offset });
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
        { limit: input.limit, offset: input.offset },
      );
      return HttpList.of(await r.views(page.items), page.pagination);
    }

    /**
     *
     */
    @GraphqlQuery(`${name}Pairs`)
    @Input(PairSearch)
    @Output(generic(HttpList, pair))
    async pairs(input: PairSearchInput): Promise<HttpList<Pair>> {
      const r = repo();
      // As `GET .../pairs`: the high and middle fields are searched, only the pair fields read.
      const select = r.pairSelect();
      const page = await r.list(input.query === undefined ? {} : { query: input.query }, {
        limit: input.limit,
        offset: input.offset,
        scope: 'suggest',
        ...(select === undefined ? {} : { select }),
      });
      return HttpList.of(
        page.items.map((d) => r.pair(d)),
        page.pagination,
      );
    }

    /**
     * The pairs of the ids, in their order, as `POST .../pairs`: read with the query filter, so a
     * missing record, a trashed one or one the caller may not read is left out; `pagination` is
     * empty.
     */
    @GraphqlQuery(`${name}PairsOf`)
    @Input(Ids)
    @Output(generic(HttpList, pair))
    async pairsOf(input: IdsInput): Promise<HttpList<Pair>> {
      const r = repo();
      const docs = await r.getMany(input.ids);
      return HttpList.of(docs.flatMap((d) => (d === undefined ? [] : [r.pair(d)])));
    }

    /** One pair; a missing record is `RecordNotFoundError`, as `GET .../pairs/:id`. */
    @GraphqlQuery(`${name}Pair`)
    @Input(IdOnly)
    @Output(pair)
    async pair(input: IdInput): Promise<Pair> {
      const r = repo();
      return r.pair(await r.get(input.id));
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
    @GraphqlMutation(`replace${pascal}`)
    @Input(inputs.replace)
    @Output(entity)
    async replace(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
      const r = repo();
      const options = input.revision === undefined ? {} : { revision: input.revision };
      return r.viewOf(await r.replace(input.id, recordOf(input, ['id', 'revision']), options));
    }

    /**
     *
     */
    @GraphqlMutation(`patch${pascal}`)
    @Input(inputs.patch)
    @Output(entity)
    async patch(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
      const r = repo();
      const options = input.revision === undefined ? {} : { revision: input.revision };
      return r.viewOf(await r.update(input.id, recordOf(input, ['id', 'revision']), options));
    }

    /**
     *
     */
    @GraphqlMutation(`remove${pascal}`)
    @Input(IdOnly)
    @Output('boolean')
    async remove(input: IdInput): Promise<boolean> {
      const r = repo();
      if (r.definition.hasSoftDelete) {
        await r.trash(input.id);
      } else {
        await r.remove(input.id);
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

  return [...entityMeta.of(entity).fields.values()].reduce<EntityResolverClass>(
    (base, field) => withEnumPair(withPair(withRelation(base, field), field), field),
    Resolver,
  );
}
