import { Injectable, OnVerify, registry, type AnyClass } from '@leyyo/core';
import { HttpList } from '@leyyo/common-http';
import {
  entityMeta,
  RecordNotFoundError,
  repositories,
  type ActionRules,
  type EntityDocument,
  type Repo,
} from '@leyyo/entity';
import { AllowM2m, Authenticate, AuthorizeRecord, RequireM2m } from '@leyyo/security';
import type { DisplayLookup, ReportRequest, ReportRow } from '@leyyo/entity-types';
import type {
  CodesInput,
  EntityApiClass,
  FilterInput,
  ReportInput,
  IdInput,
  IdsInput,
  PageInput,
  LookupSearchInput,
  RevisionInput,
  ViewInput,
} from './api.ts';
import { servedRoutes } from './api.ts';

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

/** The fields of an input DTO as a plain record, without the ones named. */
function recordOf(input: object, drop: readonly string[]): EntityDocument {
  return Object.fromEntries(
    Object.entries(input).filter(([k, v]) => !drop.includes(k) && v !== undefined),
  );
}

/**
 * Serves an entity's contract from its repository: views and lookups out, lists with their paging,
 * 201 on create and clone, 204 on delete (to the trash, or for good without one) and on recover
 * (back from the trash by the record's id).
 *
 * The ref routes (`refsOf`, `refsByCode`, `ref`) are for services only: they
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
 */
export function EntityController<A extends EntityApiClass>(api: A, entity: AnyClass): A {
  servedEntities.add(entity);
  const repo = (): Repo => repositories.of(entity);
  /** The candidates of `_actions` per controller class (a subclass may add routes). */
  const candidates = new WeakMap<AnyClass, readonly string[]>();
  const candidatesOf = (cls: AnyClass): readonly string[] => {
    let found = candidates.get(cls);
    if (found === undefined) {
      // The class `EntityApi` made is a base of the application's contract class.
      let served: ReadonlySet<string> | undefined;
      for (let c: unknown = api; served === undefined && typeof c === 'function';) {
        served = servedRoutes.get(c as AnyClass);
        c = Object.getPrototypeOf(c);
      }
      served ??= new Set();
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
   * (computed on the records as read, before the cut).
   */
  const viewsOf = async (
    r: Repo,
    docs: readonly EntityDocument[],
    select: readonly string[] | undefined,
    rules: ActionRules | undefined,
  ): Promise<EntityDocument[]> => {
    const actions = rules === undefined ? undefined : docs.map((d) => r.actionsFor(d, rules));
    const views = await r.views(docs.map((d) => r.pick(d, select)));
    return actions === undefined
      ? views
      : views.map((v, i) => ({ ...v, _actions: actions[i] ?? [] }));
  };
  /** What a list reads: the paths of `fields` and those the rules of the actions need. */
  const readSelect = (
    select: readonly string[] | undefined,
    rules: ActionRules | undefined,
  ): { select?: readonly string[] } =>
    select === undefined ? {} : { select: [...select, ...(rules?.paths ?? [])] };

  class Controller extends (api as EntityApiClass) {
    /**
     *
     */
    override async lookups(input: LookupSearchInput): Promise<HttpList<DisplayLookup>> {
      const r = repo();
      // A lookup search looks at the high and middle fields only.
      // Only the fields of a lookup are read (all of them when a lookup key is computed).
      const select = r.lookupSelect();
      const page = await r.list(input.query === undefined ? {} : { query: input.query }, {
        limit: input.limit,
        offset: input.offset,
        scope: 'suggest',
        ...(select === undefined ? {} : { select }),
      });
      return HttpList.of(
        page.items.map((d) => r.lookup(d)),
        page.pagination,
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
    @Authenticate()
    @RequireM2m()
    @AllowM2m()
    override async refsOf(input: IdsInput): Promise<HttpList<EntityDocument>> {
      const r = repo();
      const docs = await r.getMany(input.ids);
      return HttpList.of(docs.flatMap((d) => (d === undefined ? [] : [r.ref(d)])));
    }

    /** For services only: a machine token. */
    @Authenticate()
    @RequireM2m()
    @AllowM2m()
    override async refsByCode(input: CodesInput): Promise<HttpList<EntityDocument>> {
      return HttpList.of(await repo().refsByCode(input.codes));
    }

    /** For services only: a machine token. */
    @Authenticate()
    @RequireM2m()
    @AllowM2m()
    override async ref(input: IdInput): Promise<EntityDocument> {
      const r = repo();
      return r.ref(await r.get(input.id));
    }

    /**
     *
     */
    override async report(input: ReportInput): Promise<HttpList<ReportRow>> {
      const request = input.yaml ?? (recordOf(input, ['yaml', 'limit', 'offset']) as ReportRequest);
      const page = await repo().report(request, { limit: input.limit, offset: input.offset });
      return HttpList.of(page.items, page.pagination);
    }

    /**
     *
     */
    override async filter(input: FilterInput): Promise<HttpList<EntityDocument>> {
      const r = repo();
      const select = r.selectOf(input.fields, 'list');
      const rules = await this._rules(r, input);
      const page = await r.list(
        {
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(input.where === undefined ? {} : { where: input.where }),
          ...(input.orderBy === undefined ? {} : { orderBy: input.orderBy }),
        },
        { limit: input.limit, offset: input.offset, ...readSelect(select, rules) },
      );
      return HttpList.of(await viewsOf(r, page.items, select, rules), page.pagination);
    }

    /**
     *
     */
    override async list(input: PageInput & ViewInput): Promise<HttpList<EntityDocument>> {
      const r = repo();
      const select = r.selectOf(input.fields, 'list');
      const rules = await this._rules(r, input);
      const page = await r.list(
        {},
        { limit: input.limit, offset: input.offset, ...readSelect(select, rules) },
      );
      return HttpList.of(await viewsOf(r, page.items, select, rules), page.pagination);
    }

    /**
     *
     */
    override async create(input: EntityDocument): Promise<EntityDocument> {
      const r = repo();
      return r.viewOf(await r.insert(recordOf(input, [])));
    }

    /**
     *
     */
    override async one(input: IdInput & ViewInput): Promise<EntityDocument> {
      const r = repo();
      const select = r.selectOf(input.fields, 'one');
      const rules = await this._rules(r, input);
      const [view] = await viewsOf(r, [await r.get(input.id)], select, rules);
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
    override async replace(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
      const r = repo();
      const options = input.revision === undefined ? {} : { revision: input.revision };
      return r.viewOf(await r.replace(input.id, recordOf(input, ['id', 'revision']), options));
    }

    /**
     *
     */
    override async patch(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
      const r = repo();
      const options = input.revision === undefined ? {} : { revision: input.revision };
      return r.viewOf(await r.update(input.id, recordOf(input, ['id', 'revision']), options));
    }

    /**
     *
     */
    override async remove(input: IdInput): Promise<void> {
      const r = repo();
      if (r.definition.hasSoftDelete) {
        await r.trash(input.id);
      } else {
        await r.remove(input.id);
      }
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
    override async clone(input: IdInput & EntityDocument): Promise<EntityDocument> {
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

  return Controller as unknown as A;
}
