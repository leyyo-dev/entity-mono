import {
  arrayType,
  defineValidator,
  DeveloperError,
  Field,
  fieldsOf,
  getFqn,
  Input,
  InputFor,
  OmitType,
  Output,
  MergePatchType,
  PartialType,
  refType,
  setFqn,
  toNode,
  unionType,
  type AnyClass,
  type DtoClass,
  type UniversalDecorator,
} from '@leyyo/core';
import {
  Body,
  contract,
  HttpList,
  Delete,
  Get,
  Header,
  PageQuery,
  Patch,
  Path,
  Post,
  Put,
  Query,
  RouteDoc,
  Status,
} from '@leyyo/common-http';
import {
  entityMeta,
  entityNames,
  systemFieldsOf,
  type EntityDocument,
  type RollupRequest,
  type RollupValue,
} from '@leyyo/entity';
import type {
  FilterCondition,
  FilterOp,
  FilterOrder,
  FilterWhere,
  DisplayLookup,
  LookupNode,
  ReportFn,
  ReportRequest,
  ReportRow,
  ReportValue,
  TrashItem,
} from '@leyyo/entity-types';
import { EntityRouteItems, type EntityRoute } from './entity-route.ts';

/** The id of a record, from the path. */
export interface IdInput {
  id: string;
}

/**
 * The `If-Match` header of a write: the `ETag` the caller read (`"rev-3"`), or `*`. A record at
 * another revision, or none, is 412 (`RevisionPreconditionError`); without it the write is
 * unconditional.
 * @see RFC 9110
 */
export interface IfMatchInput {
  ifMatch?: string;
}

/**
 * The `If-None-Match` header of `GET /:id`: the `ETag` the caller holds; while the record is at
 * that revision the answer is 304 without a body.
 * @see RFC 9110
 */
export interface IfNoneMatchInput {
  ifNoneMatch?: string;
}

/**
 * The id from the path, the revision the caller read (`?revision=3`) and the `If-Match` header
 * (`"rev-3"`).
 */
export interface RevisionInput extends IdInput, IfMatchInput {
  revision?: number;
}

/** A page: `?limit=20&offset=40`, corrected to 1–100 and a non-negative offset. */
export interface PageInput {
  limit: number;
  offset: number;
}

/**
 * How a record of an answer is cut and what it carries (system parameters of the leyyo rule
 * `pag`): `fields` names the paths (`*` the whole record), `actions` adds `_actions`.
 */
export interface ViewInput {
  fields?: string;
  actions?: boolean;
}

/**
 * How a list is paged by page tokens (Google AIP-158, the leyyo rule `pag.7`; entity-36):
 * `?pageToken=` takes the `pagination.nextPageToken` of the page before and reads the page after
 * it by keyset over the sort and the id, never counted, with no offset; `?count=false` leaves the
 * count out (`pagination.more` in place of `total`). A token that is not one, or one of another
 * sort or of other filters or another search, is 400 (`InvalidPageTokenError`).
 * @see Google AIP-158
 */
export interface PageTokenInput {
  pageToken?: string;
  count?: boolean;
}

/** A page of the trash and how its records are cut (`fields`, as for a list). */
export interface TrashInput extends PageInput {
  fields?: string;
}

/**
 * A page of lookups; `query` searches the high and middle fields (needs `entities.hook(...)`).
 * The options of the entity (`lookupOptions`) come with it, each as a field of its own.
 */
export interface LookupSearchInput extends PageInput {
  query?: string;
  [option: string]: unknown;
}

/**
 * A page of the nodes of a lookup tree: the children of `parentId`, the roots without it (or with
 * an empty one); the search and the options of `lookups` too.
 */
export interface LookupNodesInput extends LookupSearchInput {
  parentId?: string;
}

/** The most ids (or codes) of one `POST .../lookups`, `.../refs` or `.../refs/find`. */
const MAX_IDS = 1000;

/** A list has at most this many items; more is a `ValidationError` (4xx) of the input. */
const MaxItems = defineValidator<number>({
  fqn: 'leyyo.entity.http.MaxItems',
  message: 'Must have at most {{max}} items',
  check: (value, max) => (Array.isArray(value) && value.length > max ? { max } : undefined),
  properties: { 'json-schema': (max) => ({ maxItems: max }) },
});

/** A list has at least this many items; fewer is a `ValidationError` (4xx) of the input. */
const MinItems = defineValidator<number>({
  fqn: 'leyyo.entity.http.MinItems',
  message: 'Must have at least {{min}} items',
  check: (value, min) => (Array.isArray(value) && value.length < min ? { min } : undefined),
  properties: { 'json-schema': (min) => ({ minItems: min }) },
});

/** A condition of `POST .../filter` and `.../report`; the repository checks the rest (`pag.2.8`). */
class FilterConditionDto {
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.entity.FilterOp')
  op!: FilterOp;
  @Field('(string | number | boolean)[] | undefined')
  values?: (string | number | boolean)[];
}
setFqn(FilterConditionDto, 'leyyo.entity.http.FilterConditionDto');

/** Conditions of `POST .../filter` joined with OR: one of them holds (two at least). */
class FilterGroupDto {
  // A group of one condition is that condition: refused as the shape of a group is (pag.6.2).
  @Field(arrayType(toNode(FilterConditionDto)))
  @MinItems(2)
  or!: FilterCondition[];
}
setFqn(FilterGroupDto, 'leyyo.entity.http.FilterGroupDto');

/** A sort key of `POST .../filter` and `.../report`: a field and `asc` or `desc`. */
class FilterOrderDto {
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field("'asc' | 'desc'")
  direction!: 'asc' | 'desc';
}
setFqn(FilterOrderDto, 'leyyo.entity.http.FilterOrderDto');

/** A value of each group of `POST .../report`. */
class ReportValueDto {
  @Field('leyyo.core.PlainText')
  as!: string;
  @Field('leyyo.entity.ReportFn')
  fn!: ReportFn;
  @Field('leyyo.core.PlainText | undefined')
  name?: string;
}
setFqn(ReportValueDto, 'leyyo.entity.http.ReportValueDto');

/** A lookup as the routes send it (`BaseLookup` of `@leyyo/entity-types`): the id and the name. */
class LookupDto {
  @Field('leyyo.core.PlainText | leyyo.core.Integer')
  id!: string | number;
  @Field('leyyo.core.PlainText')
  name!: string;
}
setFqn(LookupDto, 'leyyo.entity.http.LookupDto');

/**
 * A lookup with the display keys (`DisplayLookup` of `@leyyo/entity-types`): of an entity whose
 * lookup has a display key, and of who wrote.
 */
class DisplayLookupDto extends LookupDto {
  @Field('leyyo.core.PlainText | undefined')
  icon?: string;
  @Field('leyyo.core.PlainText | undefined')
  color?: string;
  @Field('leyyo.core.PlainText | undefined')
  bgColor?: string;
  @Field('leyyo.core.PlainText | undefined')
  url?: string;
}
setFqn(DisplayLookupDto, 'leyyo.entity.http.DisplayLookupDto');

/** A node of a lookup tree (`LookupNode` of `@leyyo/entity-types`), of an entity without display keys. */
class LookupNodeDto extends LookupDto {
  @Field('leyyo.core.PlainText | leyyo.core.Integer | undefined')
  parentId?: string | number;
  @Field('boolean')
  hasChildren!: boolean;
}
setFqn(LookupNodeDto, 'leyyo.entity.http.LookupNodeDto');

/** A node of a lookup tree with the display keys. */
class DisplayLookupNodeDto extends DisplayLookupDto {
  @Field('leyyo.core.PlainText | leyyo.core.Integer | undefined')
  parentId?: string | number;
  @Field('boolean')
  hasChildren!: boolean;
}
setFqn(DisplayLookupNodeDto, 'leyyo.entity.http.DisplayLookupNodeDto');

/** Who wrote, as the routes send it (`SysUserView` of `@leyyo/entity-types`). */
class SysUserViewDto {
  @Field('leyyo.entity.http.DisplayLookupDto | undefined')
  user?: DisplayLookup;
  @Field('leyyo.entity.http.DisplayLookupDto | undefined')
  client?: DisplayLookup;
  @Field('leyyo.entity.http.DisplayLookupDto | undefined')
  actor?: DisplayLookup;
  @Field('leyyo.core.PlainText | undefined')
  kind?: string;
  @Field('leyyo.core.PlainText | undefined')
  source?: string;
}
setFqn(SysUserViewDto, 'leyyo.entity.http.SysUserViewDto');

/** The routes each `EntityApi` class serves, read by `EntityController` for `_actions`. */
export const servedRoutes = new WeakMap<AnyClass, ReadonlySet<EntityRoute>>();

/** The options of the lookups each `EntityApi` class takes (`lookupOptions`), by their names. */
export const lookupOptionNames = new WeakMap<AnyClass, readonly string[]>();

/** The `EntityApi` classes whose writes must name a revision (`requireRevision`). */
export const revisionRoutes = new WeakSet<AnyClass>();

/** An optional list of a DTO. */
const listOf = (cls: AnyClass): ReturnType<typeof unionType> =>
  unionType(arrayType(toNode(cls)), refType('undefined'));

/** The id of a record, from the path. Shared by every entity, so a document has it once. */
class IdOnlyDto {
  @Path()
  @Field('leyyo.core.PlainText')
  id!: string;
}
setFqn(IdOnlyDto, 'leyyo.entity.http.IdOnlyDto');

/**
 * The id of a record and the revision of its delete: `?revision` (a stale one is 409) or the
 * `If-Match` header (412), as for `PUT` and `PATCH`. Shared by every entity, so a document has it
 * once; the JSON Patch input of `PATCH` extends it.
 */
class IfMatchDto extends IdOnlyDto {
  @Query()
  @Field('leyyo.core.Integer | undefined')
  revision?: number;
  @Header('If-Match')
  @Field('leyyo.core.PlainText | undefined')
  ifMatch?: string;
}
setFqn(IfMatchDto, 'leyyo.entity.http.IfMatchDto');

/**
 * The input of a `PATCH` with `Content-Type: application/json-patch+json` (`@InputFor`,
 * common-1987): the id, `?revision` and `If-Match` as for every write, and the whole body, a JSON
 * Patch (RFC 6902). The operations are checked by `PatchMediaCheck` before the input is read (a
 * malformed one is 400) and by the repository when they run; here they are only the array the
 * input pipeline takes, so the input-stage checks, the enrichers and the interceptors of the route
 * run for a JSON Patch as for any other body. Shared by every entity, so a document has it once.
 * @see RFC 6902
 */
class JsonPatchInputDto extends IfMatchDto {
  @Body({ whole: true })
  @Field('unknown[]')
  operations!: unknown[];
}
setFqn(JsonPatchInputDto, 'leyyo.entity.http.JsonPatchInputDto');

/**
 * The id of a record, how its answer is cut and the tag the caller holds (`GET /:id`). Shared by
 * every entity, so a document has it once.
 */
class OneQueryDto extends IdOnlyDto {
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  fields?: string;
  @Query()
  @Field('boolean | undefined')
  actions?: boolean;
  @Header('If-None-Match')
  @Field('leyyo.core.PlainText | undefined')
  ifNoneMatch?: string;
}
setFqn(OneQueryDto, 'leyyo.entity.http.OneQueryDto');

/**
 * A page of views and how they are cut (`GET`), and how it is paged by tokens: `pageToken` (the
 * `pagination.nextPageToken` of the page before; AIP-158) and `count=false`. Shared by every
 * entity, so a document has it once.
 */
class ViewQueryDto extends PageQuery {
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  fields?: string;
  @Query()
  @Field('boolean | undefined')
  actions?: boolean;
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  pageToken?: string;
  @Query()
  @Field('boolean | undefined')
  count?: boolean;
}
setFqn(ViewQueryDto, 'leyyo.entity.http.ViewQueryDto');

/** A page of the trash and how its records are cut. Shared by every entity, so a document has it once. */
class TrashQueryDto extends PageQuery {
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  fields?: string;
}
setFqn(TrashQueryDto, 'leyyo.entity.http.TrashQueryDto');

/**
 * A page of lookups and the text searched: the input of `GET .../lookups` of every entity without
 * options of its own, and the base of the options of one (`lookupOptions`), whose own fields are
 * query parameters too:
 *
 * ```ts
 * class CityLookupOptions extends LookupQuery {
 *   @Query()
 *   @Field('leyyo.core.PlainText | undefined')
 *   country?: string;
 * }
 * ```
 */
export class LookupQuery extends PageQuery {
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  query?: string;
}
setFqn(LookupQuery, 'leyyo.entity.http.LookupQuery');

/** The fields of `LookupQuery` and its base: the paging and the search, no option of an entity. */
const LOOKUP_QUERY_FIELDS: ReadonlySet<string> = new Set(fieldsOf(LookupQuery).map((f) => f.name));

/**
 * The parent field of an entity that loads as a tree: its relation to itself with the role
 * `parent` (a `peer` relation to itself, `replacedBy`, makes none); `undefined` for every other
 * entity.
 * @throws {DeveloperError} `leyyo.entity.http.unclear-tree` for two `parent` relations to itself,
 * or one that is not `@Filterable` (the children of a node are found by it).
 */
export function treeParentOf(entity: AnyClass): string | undefined {
  const parents = [...entityMeta.of(entity).fields.values()].filter(
    (f) => f.relation?.role === 'parent' && !f.relation.isMany && f.relation.target === entity,
  );
  const [parent] = parents;
  if (parent === undefined) {
    return undefined;
  }
  const fqn = getFqn(entity) ?? entity.name;
  if (parents.length > 1) {
    throw new DeveloperError(
      'leyyo.entity.http.unclear-tree',
      `${fqn}: ${parents.map((f) => f.name).join(', ')} are parent relations to the entity itself; a tree has one`,
      {
        entity: fqn,
        fields: parents.map((f) => f.name),
        hint: 'A parent relation of an entity to itself makes it a tree, served level by level (GET .../lookup-nodes); with two, which one makes the tree is unclear.',
        fix: "Keep one of them role: 'parent' and make the others role: 'peer'.",
      },
    );
  }
  if (!parent.flags.isFilterable) {
    throw new DeveloperError(
      'leyyo.entity.http.unclear-tree',
      `${fqn}.${parent.name}: the parent relation of a tree is @Filterable`,
      {
        entity: fqn,
        field: parent.name,
        hint: 'A parent relation of an entity to itself makes it a tree, served level by level (GET .../lookup-nodes); the children of a node are found by filtering on it.',
        fix: `Add @Filterable() to ${parent.name}, or make it role: 'peer' when it is no hierarchy.`,
      },
    );
  }
  return parent.name;
}

/** The ids of `POST .../lookups` and `.../refs`. Shared by every entity, so a document has it once. */
class IdsDto {
  @Field('List<leyyo.core.PlainText>')
  @MaxItems(MAX_IDS)
  ids!: string[];
}
setFqn(IdsDto, 'leyyo.entity.http.IdsDto');

/**
 * The rollup of `POST .../rollups`: another entity's `@Rollup` of this one, asked by the service
 * that stores it (entity-830). Shared by every entity, so a document has it once.
 */
class RollupsDto {
  @Field('Record<string, leyyo.core.PlainText>')
  isolation!: Record<string, string>;
  @Field('leyyo.core.PlainText')
  via!: string;
  @Field('leyyo.entity.ReportFn')
  fn!: ReportFn;
  @Field('leyyo.core.PlainText | undefined')
  name?: string;
  @Field(listOf(FilterConditionDto))
  where?: FilterCondition[];
  @Field('List<leyyo.core.PlainText>')
  @MaxItems(MAX_IDS)
  ids!: string[];
}
setFqn(RollupsDto, 'leyyo.entity.http.RollupsDto');

/** A value of `POST .../rollups`: an owner id with its value. */
class RollupValueDto {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('unknown')
  value!: unknown;
}
setFqn(RollupValueDto, 'leyyo.entity.http.RollupValueDto');

/** The codes of `POST .../refs/find`. Shared by every entity, so a document has it once. */
class CodesDto {
  @Field('List<leyyo.core.PlainText>')
  @MaxItems(MAX_IDS)
  codes!: string[];
}
setFqn(CodesDto, 'leyyo.entity.http.CodesDto');

/** The search, conditions and sort of `POST .../filter`. Shared by every entity, so a document has it once. */
class FilterDto extends ViewQueryDto {
  @Field('leyyo.core.PlainText | undefined')
  query?: string;
  @Field(
    unionType(
      arrayType(unionType(toNode(FilterConditionDto), toNode(FilterGroupDto))),
      refType('undefined'),
    ),
  )
  where?: FilterWhere[];
  @Field(listOf(FilterOrderDto))
  orderBy?: FilterOrder[];
}
setFqn(FilterDto, 'leyyo.entity.http.FilterDto');

/**
 * The groups, values, conditions and sort of `POST .../report`, and `count=false` in the query
 * (`pag.7.4`). Shared by every entity, so a document has it once.
 */
class ReportDto extends PageQuery {
  @Query()
  @Field('boolean | undefined')
  count?: boolean;
  @Field('leyyo.core.PlainText | undefined')
  yaml?: string;
  @Field('leyyo.core.PlainText[] | undefined')
  groupBy?: string[];
  @Field(listOf(ReportValueDto))
  values?: ReportValue[];
  @Field(listOf(FilterConditionDto))
  where?: FilterCondition[];
  @Field(listOf(FilterConditionDto))
  having?: FilterCondition[];
  @Field(listOf(FilterOrderDto))
  orderBy?: FilterOrder[];
}
setFqn(ReportDto, 'leyyo.entity.http.ReportDto');

/** The ids whose lookups are wanted (at most 1000). */
export interface IdsInput {
  ids: string[];
}

/** The codes whose refs are wanted (`@Unique({ isCode: true })`, at most 1000). */
export interface CodesInput {
  codes: string[];
}

/** The body of `POST .../filter`; the page, `fields` and `actions` in the query. */
export interface FilterInput extends PageInput, ViewInput, PageTokenInput {
  query?: string;
  where?: FilterCondition[];
  orderBy?: FilterOrder[];
}

/**
 * The body of `POST .../report`: a `ReportRequest`, or its YAML in `yaml`; the page and `count`
 * (`false`: `pagination.more` in place of `total`) in the query. A report takes no page token.
 */
export interface ReportInput extends PageInput, ReportRequest, Pick<PageTokenInput, 'count'> {
  yaml?: string;
}

/**
 * The routes of an entity, all contracts. Static paths come before `/:id`, so the router matches
 * them first.
 *
 * | Method | Path | Does |
 * | --- | --- | --- |
 * | `lookups` | `GET /lookups?limit&offset` | a page of lookups |
 * | `lookupsOf` | `POST /lookups` | the lookups of the ids in the body |
 * | `lookup` | `GET /lookups/:id` | one lookup |
 * | `lookupNodes` | `GET /lookup-nodes?parentId&limit&offset` | the children of a node, the roots without `parentId`; only for a tree |
 * | `refsOf` | `POST /refs` | the refs of the ids in the body; services only |
 * | `refsByCode` | `POST /refs/find` | the refs of the codes in the body; services only |
 * | `ref` | `GET /refs/:id` | one ref; services only |
 * | `filter` | `POST /filter?limit&offset&pageToken&count` | a page of views that match the filter in the body |
 * | `report` | `POST /report?limit&offset&count` | a page of the groups of the report in the body |
 * | `trash` | `GET /trash?limit&offset&fields` | a page of the trash, the last deleted first; needs `<entity FQN>:trash`; only with a trash |
 * | `list` | `GET ?limit&offset&pageToken&count` | a page of views |
 * | `create` | `POST` | inserts; 201 |
 * | `one` | `GET /:id` | one view, with its `ETag`; `If-None-Match` with it is 304 |
 * | `replace` | `PUT /:id?revision` | replaces the declared fields; `If-Match` |
 * | `patch` | `PATCH /:id?revision` | changes the given fields: a JSON Merge Patch with `application/merge-patch+json`; `If-Match` |
 * | `remove` | `DELETE /:id?revision` | to the trash (hard delete without one); 204; `If-Match` |
 * | `recover` | `POST /:id/recover` | back from the trash with what its delete moved; 204; only with a trash |
 * | `clone` | `POST /:id/clone` | a new record from the clonable fields and the body; 201 |
 * | `raw` | `GET /:id/raw` | the record as stored; needs `<entity FQN>:raw` |
 */
export interface EntityApiShape {
  lookups(input: LookupSearchInput): Promise<HttpList<DisplayLookup>>;
  /** `POST /lookups` with `{ ids }`: the display lookups of the ids, in one call. */
  lookupsOf(input: IdsInput): Promise<HttpList<DisplayLookup>>;
  lookup(input: IdInput): Promise<DisplayLookup>;
  /**
   * `GET /lookup-nodes?parentId`: the children of a node, the roots without `parentId`; only for
   * an entity with a `@Filterable` `parent` relation to itself.
   */
  lookupNodes(input: LookupNodesInput): Promise<HttpList<LookupNode>>;
  /** `POST /refs` with `{ ids }`: the refs of the ids; services only (a machine token). */
  refsOf(input: IdsInput): Promise<HttpList<EntityDocument>>;
  refsByCode(input: CodesInput): Promise<HttpList<EntityDocument>>;
  ref(input: IdInput): Promise<EntityDocument>;
  /**
   * `POST /rollups`: the values of another entity's `@Rollup` of this one, per owner id;
   * services only (a machine token), like the refs (entity-830).
   */
  rollupsOf(input: RollupRequest): Promise<HttpList<RollupValue>>;
  filter(input: FilterInput): Promise<HttpList<EntityDocument>>;
  report(input: ReportInput): Promise<HttpList<ReportRow>>;
  /** `GET /trash`: a page of the records in the trash, with who deleted each and when. */
  trash(input: TrashInput): Promise<HttpList<TrashItem<EntityDocument>>>;
  list(input: PageInput & ViewInput & PageTokenInput): Promise<HttpList<EntityDocument>>;
  create(input: EntityDocument): Promise<EntityDocument>;
  one(input: IdInput & ViewInput & IfNoneMatchInput): Promise<EntityDocument>;
  replace(input: RevisionInput & EntityDocument): Promise<EntityDocument>;
  patch(input: RevisionInput & EntityDocument): Promise<EntityDocument>;
  remove(input: RevisionInput): Promise<void>;
  recover(input: IdInput): Promise<void>;
  clone(input: IdInput & EntityDocument): Promise<EntityDocument>;
  raw(input: IdInput): Promise<EntityDocument>;
}

/**
 * Which standard routes an entity serves; every one by default (`recover` and `trash` only for an
 * entity with a trash). Give either `routes` or `except`, not both.
 */
export interface EntityApiOptions {
  /** Only these routes: `{ routes: ['lookups', 'lookupsOf', 'lookup', 'list', 'one'] }`. */
  readonly routes?: readonly EntityRoute[];
  /** Every route but these: `{ except: ['remove', 'clone'] }`. */
  readonly except?: readonly EntityRoute[];
  /**
   * `PUT`, `PATCH` and `DELETE` must name the revision the caller read, with `If-Match` (not `*`)
   * or `?revision`; without it they are 428 (`RevisionRequiredError` of `@leyyo/entity`) and write
   * nothing. The entity's own `@Entity({ requireRevision: true })` asks it of every route already;
   * this asks it of these routes only. `false` by default: an unconditional write is taken, and the
   * repository tries it again on a revision conflict.
   */
  readonly requireRevision?: boolean;
  /**
   * The input of `GET .../lookups` (and `.../lookup-nodes`): a class extending `LookupQuery`,
   * whose own fields (`@Query()`) narrow the lookups. Each option given is a condition on the
   * entity's `@Filterable` field of the same name (`eq`, a relation by its id); an empty value (`?country=`)
   * asks for the records without it (`null` or missing), an absent one for no condition. Without
   * it the lookups take the paging and the search only. For any other condition override
   * `lookups` on the controller.
   */
  readonly lookupOptions?: DtoClass;
}

/** A class with the routes of an entity. */
export type EntityApiClass = new () => EntityApiShape;

/** The routes an immutable entity never serves: they change or delete a record (entity-825). */
const IMMUTABLE_DROPS: ReadonlySet<EntityRoute> = new Set([
  'replace',
  'patch',
  'remove',
  'trash',
  'recover',
]);

/**
 * The routes an entity serves, from `EntityApiOptions`.
 * @throws {DeveloperError} `leyyo.entity.http.invalid-routes`.
 */
function routesOn(
  fqn: string,
  options: EntityApiOptions,
  hasTrash: boolean,
  isTree: boolean,
  isImmutable: boolean,
): ReadonlySet<EntityRoute> {
  const { routes, except } = options;
  if (routes !== undefined && except !== undefined) {
    throw new DeveloperError(
      'leyyo.entity.http.invalid-routes',
      `${fqn}: give the routes it serves or the ones it does not, not both`,
      {
        entity: fqn,
        routes,
        except,
        hint: 'routes lists the standard routes the entity serves and except the ones it leaves out; given together, they can say opposite things about one route.',
        fix: "Keep one of them: EntityApi(Product, { routes: ['list', 'one'] }) or EntityApi(Product, { except: ['remove'] }).",
      },
    );
  }
  const named = routes ?? except ?? [];
  const unknown = named.filter((r) => !(EntityRouteItems as readonly string[]).includes(r));
  if (unknown.length > 0) {
    throw new DeveloperError(
      'leyyo.entity.http.invalid-routes',
      `${fqn}: ${unknown.join(', ')} is not a standard route`,
      {
        entity: fqn,
        unknown,
        hint: `The standard routes of an entity are named by their methods: ${EntityRouteItems.join(', ')}.`,
        fix: "Name routes by their methods, e.g. EntityApi(Product, { routes: ['list', 'one'] }); add an own route on the subclass instead.",
      },
    );
  }
  const trashOnly = named.filter((r) => r === 'recover' || r === 'trash');
  if (!hasTrash && routes !== undefined && trashOnly.length > 0) {
    throw new DeveloperError(
      'leyyo.entity.http.invalid-routes',
      `${fqn}: ${trashOnly.join(', ')} needs the trash, and the entity has none`,
      {
        entity: fqn,
        routes: trashOnly,
        hint: 'An entity declared with softDelete: false deletes for good, so nothing is in a trash or comes back.',
        fix: `Leave ${trashOnly.join(' and ')} out of routes, or remove softDelete: false from its @Entity.`,
      },
    );
  }
  const writes = named.filter((r) => IMMUTABLE_DROPS.has(r));
  if (isImmutable && routes !== undefined && writes.length > 0) {
    throw new DeveloperError(
      'leyyo.entity.http.invalid-routes',
      `${fqn}: ${writes.join(', ')} changes or deletes a record, and the entity is immutable`,
      {
        entity: fqn,
        routes: writes,
        hint: "An entity with traits: ['immutable'] keeps every record as it was inserted: no PUT, PATCH, DELETE and no trash (entity-825).",
        fix: `Leave ${writes.join(', ')} out of routes, or remove immutable from the traits of its @Entity.`,
      },
    );
  }
  if (!isTree && routes?.includes('lookupNodes') === true) {
    throw new DeveloperError(
      'leyyo.entity.http.invalid-routes',
      `${fqn}: lookupNodes needs a tree, and the entity is none`,
      {
        entity: fqn,
        routes: ['lookupNodes'],
        hint: 'GET .../lookup-nodes loads a tree level by level: it needs a parent relation of the entity to itself, by which the children of a node are found.',
        fix: "Leave lookupNodes out of routes, or give the entity its parent: @Field('object | undefined') @Filterable() @Relation(() => Category, { role: 'parent' }) parent?: { id: string };",
      },
    );
  }
  const served = routes ?? EntityRouteItems.filter((r) => !named.includes(r));
  // Without a trash there is nothing to list or bring back; without a tree no nodes.
  return new Set(
    served.filter(
      (r) =>
        (hasTrash || (r !== 'recover' && r !== 'trash')) &&
        (isTree || r !== 'lookupNodes') &&
        !(isImmutable && IMMUTABLE_DROPS.has(r)),
    ),
  );
}

/**
 * The text of a lookup option in the API document: what a value, an empty one and none ask for.
 */
function optionText(name: string): string {
  return `A condition on \`${name}\` (equal; a relation by its id). An empty value (\`?${name}=\`) asks for the records without one; left out, no condition.`;
}

/**
 * The input of the lookups of an entity: `lookupOptions`, which must extend `LookupQuery` and name
 * `@Filterable` fields of the entity only, or `LookupQuery` itself.
 * @throws {DeveloperError} `leyyo.entity.http.invalid-lookup-options`.
 */
function lookupInputOf(entity: AnyClass, fqn: string, options: EntityApiOptions): DtoClass {
  const given = options.lookupOptions;
  if (given === undefined) {
    return LookupQuery;
  }
  if (!(given.prototype instanceof LookupQuery)) {
    throw new DeveloperError(
      'leyyo.entity.http.invalid-lookup-options',
      `${fqn}: lookupOptions extends LookupQuery`,
      {
        entity: fqn,
        options: given.name,
        hint: 'The options of the lookups come with their paging and search, which LookupQuery declares with their query sources.',
        fix: `Declare it as class ${given.name} extends LookupQuery { @Query() @Field('leyyo.core.PlainText | undefined') country?: string; }`,
      },
    );
  }
  const fields = entityMeta.of(entity).fields;
  const loose = fieldsOf(given)
    .map((f) => f.name)
    .filter(
      (name) => !LOOKUP_QUERY_FIELDS.has(name) && fields.get(name)?.flags.isFilterable !== true,
    );
  if (loose.length > 0) {
    throw new DeveloperError(
      'leyyo.entity.http.invalid-lookup-options',
      `${fqn}: ${loose.join(', ')} of lookupOptions is no @Filterable field of the entity`,
      {
        entity: fqn,
        options: given.name,
        fields: loose,
        hint: 'Each option is a condition on the field of the entity with its name, and an entity is filtered only by the fields it marks @Filterable.',
        fix: `Mark ${loose.join(', ')} @Filterable() on the entity, or rename the option after a filterable field; override lookups on the controller for another condition.`,
      },
    );
  }
  return given;
}

/**
 * The input DTOs of an entity's routes, made from the entity class: its `@Field`s are the body,
 * so plain values are checked against their types before the repository sees them.
 */
function inputsOf(entity: AnyClass): Record<'create' | 'replace' | 'patch' | 'clone', DtoClass> {
  const fqn = getFqn(entity) ?? entity.name;
  const declared = new Set(fieldsOf(entity).map((f) => f.name));
  for (const field of entityMeta.of(entity).fields.values()) {
    if ((field.relation !== undefined || field.enum !== undefined) && !declared.has(field.name)) {
      throw new DeveloperError(
        'leyyo.entity.http.missing-field-type',
        `${fqn}.${field.name}: relations and enums of an entity served over HTTP carry @Field, e.g. @Field('object')`,
        {
          entity: fqn,
          field: field.name,
          hint: 'The body DTOs of the routes are made from the @Field types of the entity; a field without one would go in unchecked.',
          fix: `Add @Field next to the relation or enum: @Field('object') @Relation(() => Brand) ${field.name}!: { id: string };`,
        },
      );
    }
  }
  const record = entity as DtoClass<EntityDocument>;
  // The repository writes the id of a new record and the system fields of every one.
  const omitted = [...(declared.has('id') ? ['id'] : []), ...systemFieldsOf(entity)];
  const body = omitted.length > 0 ? OmitType(record, omitted) : record;

  // Sources are declared on subclasses: mapped types copy field types, not HTTP sources.
  class Create extends body {
    @Field('leyyo.core.PlainText | leyyo.core.Integer | undefined')
    id?: string | number;
  }

  class Replace extends body {
    @Path()
    @Field('leyyo.core.PlainText')
    id!: string;
    @Query()
    @Field('leyyo.core.Integer | undefined')
    revision?: number;
    /** The revision the body was read at: a condition like `?revision` (entity-775). */
    @Field('leyyo.core.Integer | undefined')
    _revision?: number;
    @Header('If-Match')
    @Field('leyyo.core.PlainText | undefined')
    ifMatch?: string;
  }

  class Change extends MergePatchType(body) {
    @Path()
    @Field('leyyo.core.PlainText')
    id!: string;
    @Query()
    @Field('leyyo.core.Integer | undefined')
    revision?: number;
    /** The revision the body was read at: a condition like `?revision` (entity-775). */
    @Field('leyyo.core.Integer | undefined')
    _revision?: number;
    @Header('If-Match')
    @Field('leyyo.core.PlainText | undefined')
    ifMatch?: string;
  }

  class Clone extends PartialType(body) {
    @Path()
    @Field('leyyo.core.PlainText')
    id!: string;
  }

  // Named after the entity in documents: `velo.orders.OrderCreate`, never `Create_2`.
  entityNames.nameType(Create, entity, 'Create', 'EntityApi');
  entityNames.nameType(Replace, entity, 'Replace', 'EntityApi');
  entityNames.nameType(Change, entity, 'Patch', 'EntityApi');
  entityNames.nameType(Clone, entity, 'Clone', 'EntityApi');
  return { create: Create, replace: Replace, patch: Change, clone: Clone };
}

/**
 * The HTTP contract of an entity: every route returns `contract(input)`; `EntityController` serves
 * them and `@Remote` calls them.
 *
 * ```ts
 * @HttpApi('/products')
 * export class ProductApi extends EntityApi(Product) {}
 *
 * // A subset: the other methods stay on the class, but are no routes (the server answers 404).
 * @HttpApi('/countries')
 * export class CountryApi extends EntityApi(Country, { routes: ['lookups', 'lookupsOf', 'lookup', 'list', 'one'] }) {}
 * ```
 * @throws {DeveloperError} `leyyo.entity.not-entity`, `leyyo.entity.http.missing-field-type`,
 * `leyyo.entity.http.invalid-routes`.
 */
export function EntityApi(entity: AnyClass, options: EntityApiOptions = {}): EntityApiClass {
  const inputs = inputsOf(entity);
  // What the routes send: a view or a ref is a part of the record, its fields as declared,
  // with the system fields of every entity (the leyyo rule `pag.3`).
  // Who wrote, by its class: an FQN held only weakly by an older @leyyo/core lost a class named by
  // text alone at a collection (common-1339); the class is kept alive here too.
  const sysUserView = unionType(toNode(SysUserViewDto), refType('undefined'));
  class View extends PartialType(entity as DtoClass<EntityDocument>) {
    @Field('leyyo.core.PlainText | undefined')
    createdAt?: string;
    @Field(sysUserView)
    createdBy?: unknown;
    @Field('leyyo.core.PlainText | undefined')
    updatedAt?: string;
    @Field(sysUserView)
    updatedBy?: unknown;
    @Field('leyyo.core.Integer | undefined')
    _revision?: number;
    @Field('List<leyyo.core.PlainText> | undefined')
    _actions?: string[];
  }
  // Its component is `velo.orders.OrderView`, its list `leyyo.http.HttpList_velo.orders.OrderView`.
  entityNames.nameType(View, entity, 'View', 'EntityApi');
  const view = View;
  // The entity's lookup: with the display keys only when one of them has a source.
  const isDisplay = entityMeta.of(entity).lookup.isDisplay;
  const lookup = isDisplay ? DisplayLookupDto : LookupDto;
  const lookups = HttpList.type(lookup);
  const nodes = HttpList.type(isDisplay ? DisplayLookupNodeDto : LookupNodeDto);
  const fqn = getFqn(entity) ?? entity.name;
  const lookupInput = lookupInputOf(entity, fqn, options);
  // The options of the lookups and the parent whose children are wanted.
  class LookupNodesQuery extends (lookupInput as typeof LookupQuery) {
    @Query()
    @Field('leyyo.core.PlainText | undefined')
    parentId?: string;
  }
  // Its component is `velo.catalog.CategoryLookupNodesQuery`.
  entityNames.nameType(LookupNodesQuery, entity, 'LookupNodesQuery', 'EntityApi');
  const views = HttpList.type(view);
  const optionNames = fieldsOf(lookupInput)
    .map((f) => f.name)
    .filter((name) => !LOOKUP_QUERY_FIELDS.has(name));
  // The API document says what each option asks for, and marks the tree (entity-815).
  const optionTexts = Object.fromEntries(optionNames.map((name) => [name, optionText(name)]));
  const lookupsDoc = RouteDoc({
    summary: 'A page of the lookups',
    ...(optionNames.length === 0 ? {} : { params: optionTexts }),
  });
  const lookupNodesDoc = RouteDoc({
    summary: 'One level of the lookup tree',
    description:
      'The nodes under `parentId`, the roots without it (or with an empty one), each with its parent and whether it has children; the search and the options of the lookups narrow them.',
    params: {
      ...optionTexts,
      parentId: 'The id of the node whose children are wanted; empty or left out, the roots.',
    },
    leyyo: { lookupTree: fqn },
  });
  // The body of a PATCH in two media types of one schema (RFC 5789, entity-37): the `requestBody`
  // of the route's API document lists both, merge patch first. A JSON Patch (an array, another
  // schema) cannot be listed there (`bodyMediaTypes` share one schema); the description names it.
  const patchDoc = RouteDoc({
    summary: 'Changes the given fields',
    description:
      'The body is a JSON Merge Patch (RFC 7396) with `Content-Type: application/merge-patch+json`: `null` clears a field (removed when it is optional, `null` when it is nullable, a 422 when it is required), an object merges into the stored one member by member, and an array or a scalar replaces the value; a relation is replaced whole. With `application/json-patch+json` the body is a JSON Patch (RFC 6902) instead: an array of operations (`add`, `remove`, `replace`, `move`, `copy`, `test`) with JSON Pointers (RFC 6901), applied in order to the record, all or none; a malformed one is 400, a missing location 422, a failing `test` 409, a pointer into a system field 400. With `application/json` each given field replaces its value whole and `null` stores `null` only on a nullable field (the input type drops it elsewhere). Any other media type is 415 with `Accept-Patch`.',
    bodyMediaTypes: ['application/merge-patch+json', 'application/json'],
  });
  // A record of the trash: who deleted it, when, and the record as it was.
  class TrashView {
    @Field('leyyo.core.PlainText')
    trashId!: string;
    @Field('leyyo.core.PlainText')
    deletedAt!: string;
    @Field(sysUserView)
    deletedBy?: unknown;
    @Field('boolean')
    isCascaded!: boolean;
    @Field(toNode(View))
    record!: EntityDocument;
  }
  // Its component is `velo.orders.OrderTrashItem`.
  entityNames.nameType(TrashView, entity, 'TrashItem', 'EntityApi');
  const trashItems = HttpList.type(TrashView);
  const served = routesOn(
    fqn,
    options,
    entityMeta.of(entity).hasSoftDelete,
    treeParentOf(entity) !== undefined,
    entityMeta.of(entity).isImmutable,
  );
  /** The decorators of a route, applied only when the entity serves it. */
  const On =
    (name: EntityRoute, ...decorators: readonly UniversalDecorator[]): UniversalDecorator =>
    (value, context) => {
      if (served.has(name)) {
        // Applied bottom-up, as written above a method.
        for (const decorator of [...decorators].reverse()) {
          decorator(value, context);
        }
      }
    };

  class Api implements EntityApiShape {
    /**
     *
     */
    @On('lookups', Get('/lookups'), Input(lookupInput), Output(lookups), lookupsDoc)
    lookups(input: LookupSearchInput): Promise<HttpList<DisplayLookup>> {
      return contract(input);
    }

    /**
     *
     */
    @On('lookupsOf', Post('/lookups'), Input(IdsDto), Output(lookups), Status(200))
    lookupsOf(input: IdsInput): Promise<HttpList<DisplayLookup>> {
      return contract(input);
    }

    /**
     *
     */
    @On('lookup', Get('/lookups/:id'), Input(IdOnlyDto), Output(lookup))
    lookup(input: IdInput): Promise<DisplayLookup> {
      return contract(input);
    }

    /**
     * The nodes of one level of the tree: the children of `parentId`, the roots without it (or
     * with an empty one), each with its parent's id and whether it has children; the search and
     * the options of `lookups` narrow them. Only for an entity with a `parent` relation to itself.
     */
    @On('lookupNodes', Get('/lookup-nodes'), Input(LookupNodesQuery), Output(nodes), lookupNodesDoc)
    lookupNodes(input: LookupNodesInput): Promise<HttpList<LookupNode>> {
      return contract(input);
    }

    /**
     * The refs of the ids, as other entities embed them (`{ id }` and the ref's fields),
     * in their order; missing ones are left out and `pagination` is `{}`. For services only: the
     * controller takes a machine token alone (`@RequireM2m()` of `@leyyo/security`).
     */
    @On('refsOf', Post('/refs'), Input(IdsDto), Output(views), Status(200))
    refsOf(input: IdsInput): Promise<HttpList<EntityDocument>> {
      return contract(input);
    }

    /**
     * The refs of the codes (`@Unique({ isCode: true })`), each with its code under the code
     * field's name, so the caller can tell which code named which record; missing ones are left
     * out, an entity without a code field answers no items, `pagination` is `{}`. A service that
     * embeds the entity sends here what `refsOf` did not find as an id: only this service
     * knows the form of its ids. For services only, like `refsOf`.
     */
    @On('refsByCode', Post('/refs/find'), Input(CodesDto), Output(views), Status(200))
    refsByCode(input: CodesInput): Promise<HttpList<EntityDocument>> {
      return contract(input);
    }

    /** One ref; a missing record is 404. For services only, like `refsOf`. */
    @On('ref', Get('/refs/:id'), Input(IdOnlyDto), Output(view))
    ref(input: IdInput): Promise<EntityDocument> {
      return contract(input);
    }

    /**
     * The values of a rollup of another entity that counts this one (`@Rollup(() => This, { via,
     * fn, name, where, when })`), one per owner id that a live record points to, in the isolation
     * the calling service names; `pagination` is `{}`. The service that stores or shows the
     * rollup calls it through its remote (`lookupSources`), wherever this entity is served
     * (entity-830). For services only, like `refsOf`: the isolation is the caller's word.
     */
    @On(
      'rollupsOf',
      Post('/rollups'),
      Input(RollupsDto),
      Output(HttpList.type(RollupValueDto)),
      Status(200),
    )
    rollupsOf(input: RollupRequest): Promise<HttpList<RollupValue>> {
      return contract(input);
    }

    /**
     *
     */
    @On('filter', Post('/filter'), Input(FilterDto), Output(views), Status(200))
    filter(input: FilterInput): Promise<HttpList<EntityDocument>> {
      return contract(input);
    }

    /** The groups of a report: grouped fields with their names and the values per group. */
    @On(
      'report',
      Post('/report'),
      Input(ReportDto),
      Output(HttpList.type('Record<string, unknown>')),
      Status(200),
    )
    report(input: ReportInput): Promise<HttpList<ReportRow>> {
      return contract(input);
    }

    /**
     * A page of the records in the trash, the last deleted first: each with its trash id, when and
     * by whom it was deleted, whether it went with another record (`isCascaded`: it comes back with
     * that one) and the record, cut by `fields` like a list. Like `raw`, it needs the permission
     * `<entity FQN>:trash`. Only for an entity with a trash.
     */
    @On('trash', Get('/trash'), Input(TrashQueryDto), Output(trashItems))
    trash(input: TrashInput): Promise<HttpList<TrashItem<EntityDocument>>> {
      return contract(input);
    }

    /**
     *
     */
    @On('list', Get(), Input(ViewQueryDto), Output(views))
    list(input: PageInput & ViewInput & PageTokenInput): Promise<HttpList<EntityDocument>> {
      return contract(input);
    }

    /**
     *
     */
    @On('create', Post(), Input(inputs.create), Output(view))
    create(input: EntityDocument): Promise<EntityDocument> {
      return contract(input);
    }

    /**
     * One view with its `ETag` (`"rev-<revision>"`); an `If-None-Match` that names it is 304
     * without a body.
     * @see RFC 9110
     */
    // A 304 has no body, so the output may be nothing.
    @On(
      'one',
      Get('/:id'),
      Input(OneQueryDto),
      Output(unionType(toNode(view), refType('undefined'))),
    )
    one(input: IdInput & ViewInput & IfNoneMatchInput): Promise<EntityDocument> {
      return contract(input);
    }

    /**
     * Replaces the declared fields; with `If-Match` only while the record is at that revision
     * (412 otherwise).
     * @see RFC 9110
     */
    @On('replace', Put('/:id'), Input(inputs.replace), Output(view))
    replace(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
      return contract(input);
    }

    /**
     * Changes the given fields; with `If-Match` only while the record is at that revision (412
     * otherwise).
     * @see RFC 9110
     */
    @On(
      'patch',
      Patch('/:id'),
      Input(inputs.patch),
      InputFor('application/json-patch+json', JsonPatchInputDto),
      Output(view),
      patchDoc,
    )
    patch(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
      return contract(input);
    }

    /**
     * To the trash, or for good without one; with `If-Match` only while the record is at that
     * revision (412 otherwise), with `?revision` only at that revision (409 otherwise).
     * @see RFC 9110
     */
    @On('remove', Delete('/:id'), Input(IfMatchDto), Output('undefined'))
    remove(input: RevisionInput): Promise<void> {
      return contract(input);
    }

    /**
     * Brings the record back from the trash, with what the `DELETE` that moved it moved (the
     * records its delete trashed with it); a record that is not in the trash is 404. Only for an
     * entity with a trash.
     */
    @On('recover', Post('/:id/recover'), Input(IdOnlyDto), Output('undefined'))
    recover(input: IdInput): Promise<void> {
      return contract(input);
    }

    /**
     *
     */
    @On('clone', Post('/:id/clone'), Input(inputs.clone), Output(view))
    clone(input: IdInput & EntityDocument): Promise<EntityDocument> {
      return contract(input);
    }

    /**
     * The record as the store holds it, for an admin or support view (`repo.raw`): every field,
     * personal and secret values included. Needs the permission `<entity FQN>:raw`.
     */
    @On('raw', Get('/:id/raw'), Input(IdOnlyDto), Output('Record<string, unknown>'))
    raw(input: IdInput): Promise<EntityDocument> {
      return contract(input);
    }
  }

  servedRoutes.set(Api, served);
  lookupOptionNames.set(Api, optionNames);
  if (options.requireRevision === true) {
    revisionRoutes.add(Api);
  }
  return Api;
}
