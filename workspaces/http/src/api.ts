import {
  arrayType,
  defineValidator,
  DeveloperError,
  Field,
  fieldsOf,
  getFqn,
  Input,
  OmitType,
  Output,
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
  contract,
  HttpList,
  Delete,
  Get,
  PageQuery,
  Patch,
  Path,
  Post,
  Put,
  Query,
  Status,
} from '@leyyo/common-http';
import { entityMeta, entityNames, systemFieldsOf, type EntityDocument } from '@leyyo/entity';
import type {
  FilterCondition,
  FilterOp,
  FilterOrder,
  Pair,
  ReportFn,
  ReportRequest,
  ReportRow,
  ReportValue,
} from '@leyyo/entity-types';
import { EntityRouteItems, type EntityRoute } from './entity-route.ts';

/** The id of a record, from the path. */
export interface IdInput {
  id: string;
}

/** The id from the path and the revision the caller read (`?revision=3`). */
export interface RevisionInput extends IdInput {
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

/** A page of pairs; `query` searches the high and middle fields (needs `entities.hook(...)`). */
export interface PairSearchInput extends PageInput {
  query?: string;
}

/** The most ids (or codes) of one `POST .../pairs`, `.../portions` or `.../portions/find`. */
const MAX_IDS = 1000;

/** A list has at most this many items; more is a `ValidationError` (4xx) of the input. */
const MaxItems = defineValidator<number>({
  fqn: 'leyyo.entity.http.MaxItems',
  message: 'Must have at most {{max}} items',
  check: (value, max) => (Array.isArray(value) && value.length > max ? { max } : undefined),
  properties: { 'json-schema': (max) => ({ maxItems: max }) },
});

/** A condition of `POST .../filter` and `.../report`; the repository checks the rest (`pag.2.8`). */
class FilterConditionDto {
  @Field('leyyo.core.PlainText') name!: string;
  @Field('leyyo.entity.FilterOp') op!: FilterOp;
  @Field('(string | number | boolean)[] | undefined') values?: (string | number | boolean)[];
}
setFqn(FilterConditionDto, 'leyyo.entity.http.FilterConditionDto');

/** A sort key of `POST .../filter` and `.../report`: a field and `asc` or `desc`. */
class FilterOrderDto {
  @Field('leyyo.core.PlainText') name!: string;
  @Field("'asc' | 'desc'") direction!: 'asc' | 'desc';
}
setFqn(FilterOrderDto, 'leyyo.entity.http.FilterOrderDto');

/** A value of each group of `POST .../report`. */
class ReportValueDto {
  @Field('leyyo.core.PlainText') as!: string;
  @Field('leyyo.entity.ReportFn') fn!: ReportFn;
  @Field('leyyo.core.PlainText | undefined') name?: string;
}
setFqn(ReportValueDto, 'leyyo.entity.http.ReportValueDto');

/** A pair as the routes send it (`Pair` of `@leyyo/entity-types`): the id and the display keys. */
class PairDto {
  @Field('leyyo.core.PlainText | leyyo.core.Integer') id!: string | number;
  @Field('leyyo.core.PlainText') name!: string;
  @Field('leyyo.core.PlainText | undefined') icon?: string;
  @Field('leyyo.core.PlainText | undefined') color?: string;
  @Field('leyyo.core.PlainText | undefined') bgColor?: string;
  @Field('leyyo.core.PlainText | undefined') url?: string;
}
setFqn(PairDto, 'leyyo.entity.http.PairDto');

/** Who wrote, as the routes send it (`SysUserView` of `@leyyo/entity-types`). */
class SysUserViewDto {
  @Field('leyyo.entity.http.PairDto | undefined') user?: Pair;
  @Field('leyyo.entity.http.PairDto | undefined') client?: Pair;
  @Field('leyyo.entity.http.PairDto | undefined') actor?: Pair;
  @Field('leyyo.core.PlainText | undefined') kind?: string;
  @Field('leyyo.core.PlainText | undefined') source?: string;
}
setFqn(SysUserViewDto, 'leyyo.entity.http.SysUserViewDto');

/** The routes each `EntityApi` class serves, read by `EntityController` for `_actions`. */
export const servedRoutes = new WeakMap<AnyClass, ReadonlySet<EntityRoute>>();

/** An optional list of a DTO. */
const listOf = (cls: AnyClass): ReturnType<typeof unionType> =>
  unionType(arrayType(toNode(cls)), refType('undefined'));

/** The id of a record, from the path. Shared by every entity, so a document has it once. */
class IdOnlyDto {
  @Path() @Field('leyyo.core.PlainText') id!: string;
}
setFqn(IdOnlyDto, 'leyyo.entity.http.IdOnlyDto');

/** The id of a record and how its answer is cut (`GET /:id`). Shared by every entity, so a document has it once. */
class OneQueryDto extends IdOnlyDto {
  @Query() @Field('leyyo.core.PlainText | undefined') fields?: string;
  @Query() @Field('boolean | undefined') actions?: boolean;
}
setFqn(OneQueryDto, 'leyyo.entity.http.OneQueryDto');

/** A page of views and how they are cut (`GET`). Shared by every entity, so a document has it once. */
class ViewQueryDto extends PageQuery {
  @Query() @Field('leyyo.core.PlainText | undefined') fields?: string;
  @Query() @Field('boolean | undefined') actions?: boolean;
}
setFqn(ViewQueryDto, 'leyyo.entity.http.ViewQueryDto');

/** A page of pairs and the text searched. Shared by every entity, so a document has it once. */
class PairSearchDto extends PageQuery {
  @Query() @Field('leyyo.core.PlainText | undefined') query?: string;
}
setFqn(PairSearchDto, 'leyyo.entity.http.PairSearchDto');

/** The ids of `POST .../pairs` and `.../portions`. Shared by every entity, so a document has it once. */
class IdsDto {
  @Field('List<leyyo.core.PlainText>') @MaxItems(MAX_IDS) ids!: string[];
}
setFqn(IdsDto, 'leyyo.entity.http.IdsDto');

/** The codes of `POST .../portions/find`. Shared by every entity, so a document has it once. */
class CodesDto {
  @Field('List<leyyo.core.PlainText>') @MaxItems(MAX_IDS) codes!: string[];
}
setFqn(CodesDto, 'leyyo.entity.http.CodesDto');

/** The search, conditions and sort of `POST .../filter`. Shared by every entity, so a document has it once. */
class FilterDto extends ViewQueryDto {
  @Field('leyyo.core.PlainText | undefined') query?: string;
  @Field(listOf(FilterConditionDto)) where?: FilterCondition[];
  @Field(listOf(FilterOrderDto)) orderBy?: FilterOrder[];
}
setFqn(FilterDto, 'leyyo.entity.http.FilterDto');

/** The groups, values, conditions and sort of `POST .../report`. Shared by every entity, so a document has it once. */
class ReportDto extends PageQuery {
  @Field('leyyo.core.PlainText | undefined') yaml?: string;
  @Field('leyyo.core.PlainText[] | undefined') groupBy?: string[];
  @Field(listOf(ReportValueDto)) values?: ReportValue[];
  @Field(listOf(FilterConditionDto)) where?: FilterCondition[];
  @Field(listOf(FilterConditionDto)) having?: FilterCondition[];
  @Field(listOf(FilterOrderDto)) orderBy?: FilterOrder[];
}
setFqn(ReportDto, 'leyyo.entity.http.ReportDto');

/** The ids whose pairs are wanted (at most 1000). */
export interface IdsInput {
  ids: string[];
}

/** The codes whose portions are wanted (`@Unique({ isCode: true })`, at most 1000). */
export interface CodesInput {
  codes: string[];
}

/** The body of `POST .../filter`; the page, `fields` and `actions` in the query. */
export interface FilterInput extends PageInput, ViewInput {
  query?: string;
  where?: FilterCondition[];
  orderBy?: FilterOrder[];
}

/** The body of `POST .../report`: a `ReportRequest`, or its YAML in `yaml`; the page in the query. */
export interface ReportInput extends PageInput, ReportRequest {
  yaml?: string;
}

/**
 * The routes of an entity, all contracts. Static paths come before `/:id`, so the router matches
 * them first.
 *
 * | Method | Path | Does |
 * | --- | --- | --- |
 * | `pairs` | `GET /pairs?limit&offset` | a page of pairs |
 * | `pairsOf` | `POST /pairs` | the pairs of the ids in the body |
 * | `pair` | `GET /pairs/:id` | one pair |
 * | `portionsOf` | `POST /portions` | the portions of the ids in the body; services only |
 * | `portionsByCode` | `POST /portions/find` | the portions of the codes in the body; services only |
 * | `portion` | `GET /portions/:id` | one portion; services only |
 * | `filter` | `POST /filter?limit&offset` | a page of views that match the filter in the body |
 * | `report` | `POST /report?limit&offset` | a page of the groups of the report in the body |
 * | `list` | `GET ?limit&offset` | a page of views |
 * | `create` | `POST` | inserts; 201 |
 * | `one` | `GET /:id` | one view |
 * | `replace` | `PUT /:id?revision` | replaces the declared fields |
 * | `patch` | `PATCH /:id?revision` | changes the given fields |
 * | `remove` | `DELETE /:id` | to the trash (hard delete without one); 204 |
 * | `recover` | `POST /:id/recover` | back from the trash with what its delete moved; 204; only with a trash |
 * | `clone` | `POST /:id/clone` | a new record from the clonable fields and the body; 201 |
 * | `raw` | `GET /:id/raw` | the record as stored; needs `<entity FQN>:raw` |
 */
export interface EntityApiShape {
  pairs(input: PairSearchInput): Promise<HttpList<Pair>>;
  pairsOf(input: IdsInput): Promise<HttpList<Pair>>;
  pair(input: IdInput): Promise<Pair>;
  portionsOf(input: IdsInput): Promise<HttpList<EntityDocument>>;
  portionsByCode(input: CodesInput): Promise<HttpList<EntityDocument>>;
  portion(input: IdInput): Promise<EntityDocument>;
  filter(input: FilterInput): Promise<HttpList<EntityDocument>>;
  report(input: ReportInput): Promise<HttpList<ReportRow>>;
  list(input: PageInput & ViewInput): Promise<HttpList<EntityDocument>>;
  create(input: EntityDocument): Promise<EntityDocument>;
  one(input: IdInput & ViewInput): Promise<EntityDocument>;
  replace(input: RevisionInput & EntityDocument): Promise<EntityDocument>;
  patch(input: RevisionInput & EntityDocument): Promise<EntityDocument>;
  remove(input: IdInput): Promise<void>;
  recover(input: IdInput): Promise<void>;
  clone(input: IdInput & EntityDocument): Promise<EntityDocument>;
  raw(input: IdInput): Promise<EntityDocument>;
}

/**
 * Which standard routes an entity serves; every one by default (`recover` only for an entity with
 * a trash). Give either `routes` or `except`, not both.
 */
export interface EntityApiOptions {
  /** Only these routes: `{ routes: ['pairs', 'pairsOf', 'pair', 'list', 'one'] }`. */
  readonly routes?: readonly EntityRoute[];
  /** Every route but these: `{ except: ['remove', 'clone'] }`. */
  readonly except?: readonly EntityRoute[];
}

/** A class with the routes of an entity. */
export type EntityApiClass = new () => EntityApiShape;

/**
 * The routes an entity serves, from `EntityApiOptions`.
 * @throws {DeveloperError} `leyyo.entity.http.invalid-routes`.
 */
function routesOn(
  fqn: string,
  options: EntityApiOptions,
  hasTrash: boolean,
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
  if (!hasTrash && routes?.includes('recover') === true) {
    throw new DeveloperError(
      'leyyo.entity.http.invalid-routes',
      `${fqn}: recover brings a record back from the trash, and the entity has none`,
      {
        entity: fqn,
        hint: 'An entity declared with softDelete: false deletes for good, so nothing can come back.',
        fix: 'Leave recover out of routes, or remove softDelete: false from its @Entity.',
      },
    );
  }
  const served = routes ?? EntityRouteItems.filter((r) => !named.includes(r));
  // Without a trash there is nothing to bring back.
  return new Set(hasTrash ? served : served.filter((r) => r !== 'recover'));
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
    @Field('leyyo.core.PlainText | leyyo.core.Integer | undefined') id?: string | number;
  }

  class Replace extends body {
    @Path() @Field('leyyo.core.PlainText') id!: string;
    @Query() @Field('leyyo.core.Integer | undefined') revision?: number;
  }

  class Change extends PartialType(body) {
    @Path() @Field('leyyo.core.PlainText') id!: string;
    @Query() @Field('leyyo.core.Integer | undefined') revision?: number;
  }

  class Clone extends PartialType(body) {
    @Path() @Field('leyyo.core.PlainText') id!: string;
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
 * export class CountryApi extends EntityApi(Country, { routes: ['pairs', 'pairsOf', 'pair', 'list', 'one'] }) {}
 * ```
 * @throws {DeveloperError} `leyyo.entity.not-entity`, `leyyo.entity.http.missing-field-type`,
 * `leyyo.entity.http.invalid-routes`.
 */
export function EntityApi(entity: AnyClass, options: EntityApiOptions = {}): EntityApiClass {
  const inputs = inputsOf(entity);
  // What the routes send: a view or a portion is a part of the record, its fields as declared,
  // with the system fields of every entity (the leyyo rule `pag.3`).
  // Who wrote, by its class: an FQN held only weakly by an older @leyyo/core lost a class named by
  // text alone at a collection (common-1339); the class is kept alive here too.
  const sysUserView = unionType(toNode(SysUserViewDto), refType('undefined'));
  class View extends PartialType(entity as DtoClass<EntityDocument>) {
    @Field('leyyo.core.PlainText | undefined') createdAt?: string;
    @Field(sysUserView) createdBy?: unknown;
    @Field('leyyo.core.PlainText | undefined') updatedAt?: string;
    @Field(sysUserView) updatedBy?: unknown;
    @Field('leyyo.core.Integer | undefined') _revision?: number;
    @Field('List<leyyo.core.PlainText> | undefined') _actions?: string[];
  }
  // Its component is `velo.orders.OrderView`, its list `leyyo.http.HttpList_velo.orders.OrderView`.
  entityNames.nameType(View, entity, 'View', 'EntityApi');
  const view = View;
  const pairs = HttpList.type(PairDto);
  const views = HttpList.type(view);
  const served = routesOn(
    getFqn(entity) ?? entity.name,
    options,
    entityMeta.of(entity).hasSoftDelete,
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
    @On('pairs', Get('/pairs'), Input(PairSearchDto), Output(pairs))
    pairs(input: PairSearchInput): Promise<HttpList<Pair>> {
      return contract(input);
    }

    /**
     *
     */
    @On('pairsOf', Post('/pairs'), Input(IdsDto), Output(pairs), Status(200))
    pairsOf(input: IdsInput): Promise<HttpList<Pair>> {
      return contract(input);
    }

    /**
     *
     */
    @On('pair', Get('/pairs/:id'), Input(IdOnlyDto), Output(PairDto))
    pair(input: IdInput): Promise<Pair> {
      return contract(input);
    }

    /**
     * The portions of the ids, as other entities embed them (`{ id }` and the portion's fields),
     * in their order; missing ones are left out and `pagination` is `{}`. For services only: the
     * controller takes a machine token alone (`@RequireM2m()` of `@leyyo/security`).
     */
    @On('portionsOf', Post('/portions'), Input(IdsDto), Output(views), Status(200))
    portionsOf(input: IdsInput): Promise<HttpList<EntityDocument>> {
      return contract(input);
    }

    /**
     * The portions of the codes (`@Unique({ isCode: true })`), each with its code under the code
     * field's name, so the caller can tell which code named which record; missing ones are left
     * out, an entity without a code field answers no items, `pagination` is `{}`. A service that
     * embeds the entity sends here what `portionsOf` did not find as an id: only this service
     * knows the form of its ids. For services only, like `portionsOf`.
     */
    @On('portionsByCode', Post('/portions/find'), Input(CodesDto), Output(views), Status(200))
    portionsByCode(input: CodesInput): Promise<HttpList<EntityDocument>> {
      return contract(input);
    }

    /** One portion; a missing record is 404. For services only, like `portionsOf`. */
    @On('portion', Get('/portions/:id'), Input(IdOnlyDto), Output(view))
    portion(input: IdInput): Promise<EntityDocument> {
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
     *
     */
    @On('list', Get(), Input(ViewQueryDto), Output(views))
    list(input: PageInput & ViewInput): Promise<HttpList<EntityDocument>> {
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
     *
     */
    @On('one', Get('/:id'), Input(OneQueryDto), Output(view))
    one(input: IdInput & ViewInput): Promise<EntityDocument> {
      return contract(input);
    }

    /**
     *
     */
    @On('replace', Put('/:id'), Input(inputs.replace), Output(view))
    replace(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
      return contract(input);
    }

    /**
     *
     */
    @On('patch', Patch('/:id'), Input(inputs.patch), Output(view))
    patch(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
      return contract(input);
    }

    /**
     *
     */
    @On('remove', Delete('/:id'), Input(IdOnlyDto), Output('undefined'))
    remove(input: IdInput): Promise<void> {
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
  return Api;
}
