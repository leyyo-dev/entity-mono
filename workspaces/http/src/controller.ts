import {
  fieldsOf,
  Injectable,
  OnVerify,
  permissionCheck,
  registry,
  type AnyClass,
  type HandlerContext,
  type UniversalDecorator,
} from '@leyyo/core';
import { HTTP_REQUEST, HTTP_RESPONSE, HttpList, httpPrefer } from '@leyyo/common-http';
import {
  entityMeta,
  entityViews,
  mergePatch,
  RecordNotFoundError,
  repositories,
  RevisionConflictError,
  RevisionRequiredError,
  systemFieldsOf,
  type ActionRules,
  type EntityDocument,
  type EntityViewSpec,
  type Repo,
  type RollupRequest,
  type RollupValue,
} from '@leyyo/entity';
import { AllowM2m, Authenticate, AuthorizeRecord, RequireM2m } from '@leyyo/security';
import type {
  DisplayLookup,
  FilterWhere,
  LookupNode,
  Pagination,
  ReportRequest,
  ReportRow,
  SysUserView,
  TrashItem,
} from '@leyyo/entity-types';
import type {
  CodesInput,
  EntityApiClass,
  FilterInput,
  ReportInput,
  IdInput,
  IdsInput,
  IfNoneMatchInput,
  PageInput,
  PageTokenInput,
  LookupNodesInput,
  LookupSearchInput,
  RevisionInput,
  TrashInput,
  ViewInput,
} from './api.ts';
import { lookupOptionNames, revisionRoutes, servedRoutes, treeParentOf } from './api.ts';
import type { EntityRoute } from './entity-route.ts';
import { entityTag } from './entity-tag.ts';
import {
  entityControllers,
  JsonPatchCallInterceptor,
  PatchMediaCheck,
  patchMedia,
} from './patch-media.ts';
import { RevisionPreconditionError } from './revision-precondition.error.ts';

/** Actions that never go into `_actions` (the leyyo rule `pag.4.2`). */
const NOT_OFFERED = new Set(['see', 'create', 'clone']);

/** The entities of every `EntityController`, whose repositories `EntityControllerHost` checks. */
const servedEntities = new Set<AnyClass>();

/**
 * Fails the start when an entity served by an `EntityController` has no repository, instead of its
 * first call (a 500). Runs as a verify hook (`@OnVerify` of `@leyyo/core`): after every ready hook
 * and the loads they deferred, so a repository made in an `@OnReady` hook counts. Joins the
 * application when the package is imported; never call it yourself.
 */
@Injectable()
export class EntityControllerHost {
  /**
   * Checks that the entity of every `EntityController` made so far has its repository.
   * @throws {DeveloperError} `leyyo.entity.no-repository`.
   */
  @OnVerify()
  check(): void {
    for (const entity of servedEntities) {
      repositories.of(entity);
    }
  }
}

/**
 * The changes of an `application/json` PATCH without the `null`s of fields whose type does not
 * take one: the input type of a PATCH is a merge patch (`MergePatchType`), which lets every `null`
 * through, while a plain JSON body stores `null` only on a nullable field and leaves the others
 * as they are.
 */
function withoutNulls(changes: EntityDocument, nullable: ReadonlySet<string>): EntityDocument {
  return Object.fromEntries(
    Object.entries(changes).filter(([name, value]) => value !== null || nullable.has(name)),
  );
}

/** The fields of an input DTO as a plain record, without the ones named. */
function recordOf(input: object, drop: readonly string[]): EntityDocument {
  return Object.fromEntries(
    Object.entries(input).filter(([k, v]) => !drop.includes(k) && v !== undefined),
  );
}

/**
 * The view a list call asks for with `Prefer: view=<name>` (entity-765), when the entity has it
 * and the call names no `fields` of its own; the answer then says it applied it
 * (`Preference-Applied`). The answer of a list varies with `Prefer` either way (`Vary`). An
 * unknown view is a hint not taken: the list answers as without it.
 * @see RFC 7240 2
 * @see RFC 9110 12.5.5
 */
function viewOf(
  r: Repo,
  input: ViewInput,
  ctx: HandlerContext | undefined,
): EntityViewSpec | undefined {
  ctx?.find(HTTP_RESPONSE)?.setHeader('Vary', 'Prefer');
  const name = httpPrefer.valueOf('view');
  if (name === undefined || name === '' || input.fields !== undefined) {
    return undefined;
  }
  const view = entityViews.find(r.definition.fqn, name);
  if (view !== undefined) {
    httpPrefer.apply('view');
  }
  return view;
}

/**
 * The records without a value at `name`: `null` or missing (a root of a tree, an option asked
 * empty).
 */
function emptyAt(name: string): FilterWhere {
  return {
    or: [
      { name, op: 'null' },
      { name, op: 'undefined' },
    ],
  };
}

/**
 * The conditions of the options of a lookup search (`lookupOptions`, by `names`): each given
 * option an `eq` on the entity's field of the same name (a relation by its id), an empty one the
 * records without it. An empty query value (`?kind=`) is read from the request, since the input
 * of an optional text takes it as missing.
 */
function optionsWhere(
  entity: AnyClass,
  input: LookupSearchInput,
  names: readonly string[],
  ctx: HandlerContext | undefined,
): FilterWhere[] {
  const fields = entityMeta.of(entity).fields;
  const query = ctx?.find(HTTP_REQUEST)?.query ?? {};
  return names.flatMap((name): FilterWhere[] => {
    const value = input[name];
    if (value === '' || value === null || (value === undefined && query[name] === '')) {
      return [emptyAt(name)];
    }
    if (value === undefined) {
      return [];
    }
    const path = fields.get(name)?.relation === undefined ? name : `${name}.id`;
    return [{ name: path, op: 'eq', values: [value as string | number | boolean] }];
  });
}

/** The id of a relation's value (`{ id }`) as text; `undefined` without one. */
function relationIdOf(value: unknown): string | undefined {
  const id = (value as { readonly id?: unknown } | null | undefined)?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : undefined;
}

/** Sets the `ETag` of a record's revision on the answer of an HTTP call; other calls have none. */
function tagAnswer(ctx: HandlerContext | undefined, record: EntityDocument): string | undefined {
  const tag = entityTag.of(record['_revision']);
  if (tag !== undefined) {
    ctx?.find(HTTP_RESPONSE)?.setHeader('ETag', tag);
  }
  return tag;
}

/**
 * Serves an entity's contract from its repository: views and lookups out, lists with their paging,
 * 201 on create and clone, 204 on delete (to the trash, or for good without one) and on recover
 * (back from the trash by the record's id).
 *
 * A single record's answer (`GET /:id`, create, replace, patch, clone) carries the strong `ETag`
 * of its revision, `"rev-<n>"`; `GET /:id` with an `If-None-Match` that names it is 304 without a
 * body. `PUT`, `PATCH` and `DELETE` with `If-Match` write only while the record is at a revision it
 * names, in the repository's revision check, else 412 (`RevisionPreconditionError`); without it
 * they behave as before.
 *
 * The ref routes (`refsOf`, `refsByCode`, `ref`) and `rollupsOf` are for services only: they
 * authenticate the call (`@Authenticate()` of `@leyyo/security`, the `defaultSchemes` of the
 * security provider) and take only a machine token (`@RequireM2m()`, a user's token is 403),
 * which passes the permission rules of the class (`@AllowM2m()`).
 *
 * ```ts
 * @Controller()
 * export class ProductController extends EntityController(ProductApi, Product) {}
 * ```
 *
 * Own routes are added to the subclass; a route is changed by overriding its method.
 *
 * The entity's repository must exist when the application starts: a controller whose entity has
 * none fails the start (`leyyo.entity.no-repository`, after the ready hooks;
 * `EntityControllerHost`), not its first call; the usual cause is a repository module
 * nothing imports.
 * @see RFC 9110
 */
export function EntityController<A extends EntityApiClass>(api: A, entity: AnyClass): A {
  servedEntities.add(entity);
  const repo = (): Repo => repositories.of(entity);
  /** The routes the contract serves (`EntityApi(..., { routes })`); the class `EntityApi` made is a base of it. */
  const servedOf = (): ReadonlySet<string> => {
    for (let c: unknown = api; typeof c === 'function'; c = Object.getPrototypeOf(c)) {
      const found = servedRoutes.get(c as AnyClass);
      if (found !== undefined) {
        return found;
      }
    }
    return new Set();
  };
  const servedAtDefine = servedOf();
  /** The options of the lookups the contract takes (`EntityApi(..., { lookupOptions })`). */
  const optionNames = ((): readonly string[] => {
    for (let c: unknown = api; typeof c === 'function'; c = Object.getPrototypeOf(c)) {
      const found = lookupOptionNames.get(c as AnyClass);
      if (found !== undefined) {
        return found;
      }
    }
    return [];
  })();
  /** Whether the contract asks writes to name a revision (`EntityApi(..., { requireRevision })`). */
  const isRevisionRoute = (): boolean => {
    for (let c: unknown = api; typeof c === 'function'; c = Object.getPrototypeOf(c)) {
      if (revisionRoutes.has(c as AnyClass)) {
        return true;
      }
    }
    return false;
  };
  /**
   * The security of a ref route, only when the contract serves it (nvl-t640): an unserved method
   * is no route, so its decorators would ask for a security provider that a service of only public
   * routes does not attach.
   */
  const machineOnly = (route: EntityRoute): readonly UniversalDecorator[] =>
    servedAtDefine.has(route) ? [Authenticate(), RequireM2m(), AllowM2m()] : [];
  const refsOfSecurity = machineOnly('refsOf');
  const refsByCodeSecurity = machineOnly('refsByCode');
  const refSecurity = machineOnly('ref');
  const rollupsOfSecurity = machineOnly('rollupsOf');
  /** The media type check of `PATCH` and its JSON Patch path, only when the contract serves it. */
  const patchSecurity = servedAtDefine.has('patch')
    ? [JsonPatchCallInterceptor(), PatchMediaCheck()]
    : [];
  /** The fields of the body of a write: the entity's own, without its id and system fields. */
  let fieldNames: ReadonlySet<string> | undefined;
  const bodyFields = (): ReadonlySet<string> => {
    const system = new Set(['id', ...systemFieldsOf(entity)]);
    fieldNames ??= new Set(
      fieldsOf(entity)
        .map((f) => f.name)
        .filter((n) => !system.has(n)),
    );
    return fieldNames;
  };
  /** The fields whose type takes `null` (`memo!: string | null`). */
  let nullableNames: ReadonlySet<string> | undefined;
  const nullableFields = (): ReadonlySet<string> => {
    nullableNames ??= new Set(
      fieldsOf(entity)
        .filter(
          (f) =>
            f.node.kind === 'union' &&
            f.node.items.some((i) => i.kind === 'literal' && i.value === null),
        )
        .map((f) => f.name),
    );
    return nullableNames;
  };
  /** Applies the decorators in their written order (TC39 applies them bottom-up). */
  const all =
    (decorators: readonly UniversalDecorator[]): UniversalDecorator =>
    (value, context) => {
      for (const decorator of [...decorators].reverse()) {
        decorator(value, context);
      }
    };
  /** The candidates of `_actions` per controller class (a subclass may add routes). */
  const candidates = new WeakMap<AnyClass, readonly string[]>();
  const candidatesOf = (cls: AnyClass): readonly string[] => {
    let found = candidates.get(cls);
    if (found === undefined) {
      // The class `EntityApi` made is a base of the application's contract class.
      const served = servedOf();
      const own = [cls, api].flatMap((c) =>
        registry.decoratorsOf(c, { def: AuthorizeRecord }).map((e) => String(e.options)),
      );
      found = [
        ...new Set([
          ...(served.has('replace') || served.has('patch') ? ['update'] : []),
          ...(served.has('remove') ? ['delete'] : []),
          ...own,
          ...entityMeta.of(entity).actions,
        ]),
      ].filter((a) => !NOT_OFFERED.has(a));
      candidates.set(cls, found);
    }
    return found;
  };
  /**
   * The views of records an answer sends: cut to `select` (`fields`), with `_actions` when asked
   * (computed on the records as read, before the cut). A list answers its rollups only when
   * `fields` or a view names them; a read by id answers every one (entity-829).
   */
  const viewsOf = async (
    r: Repo,
    docs: readonly EntityDocument[],
    select: readonly string[] | undefined,
    rules: ActionRules | undefined,
    use: 'list' | 'one' = 'list',
  ): Promise<EntityDocument[]> => {
    const actions = rules === undefined ? undefined : docs.map((d) => r.actionsFor(d, rules));
    const views = await r.views(
      docs.map((d) => r.pick(d, select)),
      use === 'list' ? { rollups: [] } : {},
    );
    return actions === undefined
      ? views
      : views.map((v, i) => ({ ...v, _actions: actions[i] ?? [] }));
  };
  /**
   * The actions on the list itself when the call asks for them (`actions=true`, entity-816):
   * `create` when the contract serves it and the caller holds `create` on the entity type, the
   * source `_actions` takes the type permissions from; clone follows create on the front end. No
   * record rule applies: there is no record yet. `undefined` when not asked.
   */
  const listActionsOf = (r: Repo, input: ViewInput): readonly string[] | undefined =>
    input.actions !== true
      ? undefined
      : servedOf().has('create') && permissionCheck.has('create', r.definition.fqn)
        ? ['create']
        : [];
  /**
   * The paging of a route that pages by offset only, the lookups (`pag.5`) and the trash: without
   * the token of the next page, which it does not take back.
   */
  const offsetPaging = (pagination: Pagination): Pagination => {
    const paging: Pagination = { ...pagination };
    delete paging.nextPageToken;
    return paging;
  };
  /**
   * The page token of a list and whether it is counted (`?pageToken`, `?count=false`; AIP-158,
   * the leyyo rule `pag.7`, entity-36).
   */
  const pageTokenOf = (input: PageTokenInput): { pageToken?: string; shouldCount?: boolean } => ({
    ...(input.pageToken === undefined || input.pageToken === ''
      ? {}
      : { pageToken: input.pageToken }),
    ...(input.count === false ? { shouldCount: false } : {}),
  });
  /** What a list reads: the paths of `fields` and those the rules of the actions need. */
  const readSelect = (
    select: readonly string[] | undefined,
    rules: ActionRules | undefined,
  ): { select?: readonly string[] } =>
    select === undefined ? {} : { select: [...select, ...(rules?.paths ?? [])] };

  class Controller extends (api as EntityApiClass) {
    constructor() {
      super();
      // The JSON Patch path of `PATCH` calls the handler of the instance the route runs on.
      entityControllers.set(new.target, this);
    }

    /**
     *
     */
    override async lookups(
      input: LookupSearchInput,
      ctx?: HandlerContext,
    ): Promise<HttpList<DisplayLookup>> {
      const r = repo();
      // A lookup search looks at the high and middle fields only.
      // Only the fields of a lookup are read (with the `from` fields of a computed key).
      const select = r.lookupSelect();
      const where = optionsWhere(entity, input, optionNames, ctx);
      const page = await r.list(
        {
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(where.length === 0 ? {} : { where }),
        },
        {
          limit: input.limit,
          offset: input.offset,
          scope: 'suggest',
          select,
        },
      );
      return HttpList.of(
        page.items.map((d) => r.lookup(d)),
        offsetPaging(page.pagination),
      );
    }

    /**
     * One level of the tree: the records under `parentId` (the roots without it), read like
     * `lookups`, then one report counts the children of the page's nodes for `hasChildren`.
     */
    override async lookupNodes(
      input: LookupNodesInput,
      ctx?: HandlerContext,
    ): Promise<HttpList<LookupNode>> {
      const r = repo();
      const parent = treeParentOf(entity);
      if (parent === undefined) {
        // Never served then (`routesOn`); a subclass calling it reaches here.
        return HttpList.of([], {});
      }
      const select = r.lookupSelect();
      const level =
        input.parentId === undefined || input.parentId === ''
          ? emptyAt(parent)
          : { name: `${parent}.id`, op: 'eq' as const, values: [input.parentId] };
      const page = await r.list(
        {
          ...(input.query === undefined ? {} : { query: input.query }),
          where: [level, ...optionsWhere(entity, input, optionNames, ctx)],
        },
        {
          limit: input.limit,
          offset: input.offset,
          scope: 'suggest',
          select: [...select, parent],
        },
      );
      const ids = page.items.map((d) => String(d['id']));
      const parents = new Set<string>();
      if (ids.length > 0) {
        const counted = await r.report(
          {
            groupBy: [parent],
            values: [{ as: 'children', fn: 'count' }],
            where: [{ name: `${parent}.id`, op: 'in', values: ids }],
          },
          { limit: ids.length, offset: 0 },
        );
        for (const row of counted.items) {
          const id = relationIdOf(row[parent]);
          if (id !== undefined) {
            parents.add(id);
          }
        }
      }
      return HttpList.of(
        page.items.map((d): LookupNode => {
          const parentId = relationIdOf(d[parent]);
          return {
            ...r.lookup(d),
            ...(parentId === undefined ? {} : { parentId }),
            hasChildren: parents.has(String(d['id'])),
          };
        }),
        offsetPaging(page.pagination),
      );
    }

    /**
     *
     */
    override async lookupsOf(input: IdsInput): Promise<HttpList<DisplayLookup>> {
      // The caller's ids: read with the query filter, like `lookup`.
      const r = repo();
      const docs = await r.getMany(input.ids);
      return HttpList.of(docs.flatMap((d) => (d === undefined ? [] : [r.lookup(d)])));
    }

    /**
     *
     */
    override async lookup(input: IdInput): Promise<DisplayLookup> {
      const r = repo();
      return r.lookup(await r.get(input.id));
    }

    /** For services only: a machine token. */
    @all(refsOfSecurity)
    override async refsOf(input: IdsInput): Promise<HttpList<EntityDocument>> {
      const r = repo();
      const docs = await r.getMany(input.ids);
      return HttpList.of(docs.flatMap((d) => (d === undefined ? [] : [r.ref(d)])));
    }

    /** For services only: a machine token. */
    @all(refsByCodeSecurity)
    override async refsByCode(input: CodesInput): Promise<HttpList<EntityDocument>> {
      return HttpList.of(await repo().refsByCode(input.codes));
    }

    /** For services only: a machine token. */
    @all(refSecurity)
    override async ref(input: IdInput): Promise<EntityDocument> {
      const r = repo();
      return r.ref(await r.get(input.id));
    }

    /**
     *
     */
    @all(rollupsOfSecurity)
    override async rollupsOf(input: RollupRequest): Promise<HttpList<RollupValue>> {
      const values = await repo().rollupsFor(input);
      return HttpList.of([...values].map(([id, value]) => ({ id, value })));
    }

    /**
     *
     */
    override async report(input: ReportInput): Promise<HttpList<ReportRow>> {
      const request =
        input.yaml ?? (recordOf(input, ['yaml', 'limit', 'offset', 'count']) as ReportRequest);
      const page = await repo().report(request, {
        limit: input.limit,
        offset: input.offset,
        ...(input.count === false ? { shouldCount: false } : {}),
      });
      return HttpList.of(page.items, page.pagination);
    }

    /**
     *
     */
    override async filter(
      input: FilterInput,
      ctx?: HandlerContext,
    ): Promise<HttpList<EntityDocument>> {
      const r = repo();
      const view = viewOf(r, input, ctx);
      const select = r.selectOf(input.fields ?? view?.fields.join(','), 'list');
      const rules = await this._rules(r, input);
      const orderBy = input.orderBy ?? view?.orderBy;
      const page = await r.list(
        {
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(input.where === undefined ? {} : { where: input.where }),
          ...(orderBy === undefined ? {} : { orderBy: [...orderBy] }),
        },
        {
          limit: input.limit,
          offset: input.offset,
          ...pageTokenOf(input),
          ...readSelect(select, rules),
        },
      );
      return HttpList.of(
        await viewsOf(r, page.items, select, rules),
        page.pagination,
        listActionsOf(r, input),
      );
    }

    /**
     * The trash: the repository's `listTrash` (it checks the permission `trash`), each record a
     * view cut by `fields`, who deleted it a `SysUserView` like `updatedBy` of a view.
     */
    override async trash(input: TrashInput): Promise<HttpList<TrashItem<EntityDocument>>> {
      const r = repo();
      const select = r.selectOf(input.fields, 'list');
      const page = await r.listTrash({}, { limit: input.limit, offset: input.offset });
      const docs = page.items.map((i) => i.record);
      // One pass of views for the records and for who deleted them, so each lookup is read once.
      const views = await r.views([
        ...docs.map((d) => r.pick(d, select)),
        ...page.items.map((i) => ({ id: i.record['id'], updatedBy: i.deletedBy })),
      ]);
      return HttpList.of(
        page.items.map((item, index) => {
          const deletedBy = views[docs.length + index]?.['updatedBy'] as SysUserView | undefined;
          return {
            trashId: item.trashId,
            deletedAt: item.deletedAt,
            ...(deletedBy === undefined ? {} : { deletedBy }),
            isCascaded: item.isCascaded,
            record: views[index] ?? {},
          };
        }),
        offsetPaging(page.pagination),
      );
    }

    /**
     *
     */
    override async list(
      input: PageInput & ViewInput & PageTokenInput,
      ctx?: HandlerContext,
    ): Promise<HttpList<EntityDocument>> {
      const r = repo();
      const view = viewOf(r, input, ctx);
      const select = r.selectOf(input.fields ?? view?.fields.join(','), 'list');
      const rules = await this._rules(r, input);
      const page = await r.list(view?.orderBy === undefined ? {} : { orderBy: [...view.orderBy] }, {
        limit: input.limit,
        offset: input.offset,
        ...pageTokenOf(input),
        ...readSelect(select, rules),
      });
      return HttpList.of(
        await viewsOf(r, page.items, select, rules),
        page.pagination,
        listActionsOf(r, input),
      );
    }

    /**
     *
     */
    override async create(input: EntityDocument, ctx?: HandlerContext): Promise<EntityDocument> {
      const r = repo();
      const created = await r.insert(recordOf(input, []));
      tagAnswer(ctx, created);
      return r.viewOf(created);
    }

    /**
     *
     */
    override async one(
      input: IdInput & ViewInput & IfNoneMatchInput,
      ctx?: HandlerContext,
    ): Promise<EntityDocument> {
      const r = repo();
      const select = r.selectOf(input.fields, 'one');
      const rules = await this._rules(r, input);
      const record = await r.get(input.id);
      const tag = tagAnswer(ctx, record);
      const response = ctx?.find(HTTP_RESPONSE);
      if (
        tag !== undefined &&
        response !== undefined &&
        entityTag.isFresh(input.ifNoneMatch, tag)
      ) {
        // The caller's copy is current: 304 without a body.
        response.setStatus(304);
        return undefined as unknown as EntityDocument;
      }
      const [view] = await viewsOf(r, [record], select, rules, 'one');
      return view ?? {};
    }

    /** The rules of the actions when the call asks for `_actions` (`actions=true`). */
    private async _rules(r: Repo, input: ViewInput): Promise<ActionRules | undefined> {
      return input.actions === true
        ? r.actionRules(candidatesOf(this.constructor as AnyClass))
        : undefined;
    }

    /**
     *
     */
    override async replace(
      input: RevisionInput & EntityDocument,
      ctx?: HandlerContext,
    ): Promise<EntityDocument> {
      const r = repo();
      const changes = recordOf(input, ['id', 'revision', 'ifMatch', '_revision']);
      const replaced = await this._conditional(r, this._bodyRevision(r, input), ctx, (options) =>
        r.replace(input.id, changes, options),
      );
      tagAnswer(ctx, replaced);
      return r.viewOf(replaced);
    }

    /**
     * By the media type of the body (RFC 5789): `application/merge-patch+json` is a JSON Merge
     * Patch (RFC 7396, `Repo.merge`): `null` clears a field, an object merges into the stored
     * one, an array replaces it; `application/json-patch+json` is a JSON Patch (RFC 6902,
     * `Repo.patch`): its operations run in order on the record, all or none; `application/json`
     * (and a call without a body type) replaces each given field whole (`Repo.update`), as before.
     * Any other type is 415 (`PatchMediaCheck`).
     */
    @all(patchSecurity)
    override async patch(
      input: RevisionInput & EntityDocument,
      ctx?: HandlerContext,
    ): Promise<EntityDocument> {
      const r = repo();
      // The check of the route reads the body type first (415 for another); this holds without it.
      const body = patchMedia.bodyOf(ctx);
      const changes = recordOf(input, ['id', 'revision', 'ifMatch', '_revision']);
      const patched = await this._conditional(r, this._bodyRevision(r, input), ctx, (options) =>
        body.kind === 'merge'
          ? r.merge(input.id, mergePatch.keepNulls(changes, body.nulls, bodyFields()), options)
          : body.kind === 'json-patch'
            ? r.patch(input.id, body.operations ?? [], options)
            : r.update(input.id, withoutNulls(changes, nullableFields()), options),
      );
      tagAnswer(ctx, patched);
      return r.viewOf(patched);
    }

    /**
     *
     */
    override async remove(input: RevisionInput, ctx?: HandlerContext): Promise<void> {
      const r = repo();
      await this._conditional(r, input, ctx, async (options) => {
        if (r.definition.hasSoftDelete) {
          await r.trash(input.id, options);
        } else {
          await r.remove(input.id, options);
        }
      });
    }

    /**
     * The condition of a write with the `_revision` of its body (entity-775): a body read at a
     * revision is written only at that revision, as `?revision` (a stale one is 409), so a client
     * that sends back what it read never overwrites a newer record. `?revision` and the body
     * together hold only at a revision both name: two different ones are 409 at once.
     * @throws {RevisionConflictError} When `?revision` and the body name different revisions.
     */
    private _bodyRevision(r: Repo, input: RevisionInput & EntityDocument): RevisionInput {
      const body = input['_revision'];
      if (typeof body !== 'number') {
        return input;
      }
      if (input.revision !== undefined && input.revision !== body) {
        throw new RevisionConflictError({ entity: r.definition.fqn, id: input.id });
      }
      return { ...input, revision: body };
    }

    /**
     * Runs a write under its `If-Match` (RFC 9110 13.1.1): the revision it names goes to the
     * repository's revision check, so the check and the write are one step; a record at another
     * revision, or none, is `RevisionPreconditionError` (412). Without `If-Match` the write takes
     * `?revision` as before (a stale one is 409). A weak or foreign tag names no revision.
     * When the entity or the contract requires a revision (`requireRevision`), a write that names
     * none (no `?revision`, no `If-Match` or only `*`) is `RevisionRequiredError` (428) and
     * writes nothing; a write without a condition is otherwise taken, and the repository tries it
     * again on a revision conflict.
     * @throws {RevisionPreconditionError} When the record is not at a revision `If-Match` names;
     * {RevisionRequiredError} when a required revision is missing.
     * @see RFC 6585 3
     */
    private async _conditional<T>(
      r: Repo,
      input: RevisionInput,
      ctx: HandlerContext | undefined,
      write: (options: { readonly revision?: number }) => Promise<T>,
    ): Promise<T> {
      const isNamed =
        input.revision !== undefined ||
        (input.ifMatch !== undefined && entityTag.revisionsOf(input.ifMatch) !== 'any');
      if (!isNamed && (r.definition.isRevisionRequired || isRevisionRoute())) {
        throw new RevisionRequiredError({ entity: r.definition.fqn, id: input.id });
      }
      if (input.ifMatch === undefined) {
        try {
          return await write(input.revision === undefined ? {} : { revision: input.revision });
        } catch (e) {
          this._lostTo(e, ctx);
          throw e;
        }
      }
      const failed = (revision?: unknown): RevisionPreconditionError =>
        new RevisionPreconditionError({
          entity: r.definition.fqn,
          id: input.id,
          ...(typeof revision === 'number' ? { revision } : {}),
        });
      const named = entityTag.revisionsOf(input.ifMatch);
      // `?revision` and `If-Match` together hold only at a revision both name.
      const wanted =
        named === 'any' || input.revision === undefined
          ? named
          : named.filter((n) => n === input.revision);
      try {
        let revision = named === 'any' ? input.revision : undefined;
        if (wanted !== 'any') {
          if (wanted.length === 0) {
            throw failed();
          }
          revision = wanted[0];
          if (wanted.length > 1) {
            // Several tags: the record's revision, when it is one of them, is the one checked.
            const current = (await r.get(input.id))._revision;
            revision = wanted.find((n) => n === current);
            if (revision === undefined) {
              throw failed();
            }
          }
        }
        return await write(revision === undefined ? {} : { revision });
      } catch (e) {
        // RFC 9110: with no current record an If-Match is false too.
        if (e instanceof RevisionConflictError || e instanceof RecordNotFoundError) {
          throw failed(this._lostTo(e, ctx));
        }
        throw e;
      }
    }

    /**
     * The revision a conflicting write lost to (`revision` of a `RevisionConflictError`), also set
     * as the `ETag` of the error answer, so the client can retry with it without a read
     * (entity-776); `undefined` for any other error.
     */
    private _lostTo(e: unknown, ctx: HandlerContext | undefined): unknown {
      if (!(e instanceof RevisionConflictError)) {
        return undefined;
      }
      const revision = e.params['revision'];
      if (typeof revision === 'number') {
        tagAnswer(ctx, { _revision: revision });
      }
      return revision;
    }

    /** Finds the trash of the record, then brings back what it holds. */
    override async recover(input: IdInput): Promise<void> {
      const r = repo();
      const trashId = await r.findTrashId(input.id);
      if (trashId === undefined) {
        throw new RecordNotFoundError({ entity: r.definition.fqn, id: input.id });
      }
      await r.recover(trashId);
    }

    /** The record as stored; the repository checks the permission `raw`. */
    override async raw(input: IdInput): Promise<EntityDocument> {
      return repo().raw(input.id);
    }

    /**
     *
     */
    override async clone(
      input: IdInput & EntityDocument,
      ctx?: HandlerContext,
    ): Promise<EntityDocument> {
      const r = repo();
      const source = await r.get(input.id);
      const clonable = [...entityMeta.of(entity).fields.values()]
        .filter((f) => f.flags.isClonable)
        .map((f) => f.name);
      const copied = Object.fromEntries(
        clonable.filter((n) => source[n] !== undefined).map((n) => [n, source[n]]),
      );
      const created = await r.insert({ ...copied, ...recordOf(input, ['id']) });
      tagAnswer(ctx, created);
      return r.viewOf(created);
    }
  }

  return Controller as unknown as A;
}
