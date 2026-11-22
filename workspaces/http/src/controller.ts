import type { AnyClass } from '@leyyo/core';
import { HttpList } from '@leyyo/common-http';
import { entityMeta, repositories, type EntityDocument, type Repo } from '@leyyo/entity';
import { AllowM2m, Authenticate, RequireM2m } from '@leyyo/security';
import type { Pair, ReportRequest, ReportRow } from '@leyyo/entity-types';
import type {
  CodesInput,
  EntityApiClass,
  FilterInput,
  ReportInput,
  IdInput,
  IdsInput,
  PageInput,
  PairSearchInput,
  RevisionInput,
} from './api.ts';

/** The fields of an input DTO as a plain record, without the ones named. */
function recordOf(input: object, drop: readonly string[]): EntityDocument {
  return Object.fromEntries(
    Object.entries(input).filter(([k, v]) => !drop.includes(k) && v !== undefined),
  );
}

/**
 * Serves an entity's contract from its repository: views and pairs out, lists with their paging,
 * 201 on create and clone, 204 on delete (to the trash, or for good without one).
 *
 * The portion routes (`portionsOf`, `portionsByCode`, `portion`) are for services only: they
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
 */
export function EntityController<A extends EntityApiClass>(api: A, entity: AnyClass): A {
  const repo = (): Repo => repositories.of(entity);

  class Controller extends (api as EntityApiClass) {
    /**
     *
     */
    override async pairs(input: PairSearchInput): Promise<HttpList<Pair>> {
      const r = repo();
      // A pair search looks at the high and middle fields only.
      // Only the fields of a pair are read (all of them when a pair key is computed).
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
     *
     */
    override async pairsOf(input: IdsInput): Promise<HttpList<Pair>> {
      // The caller's ids: read with the query filter, like `pair`.
      const r = repo();
      const docs = await r.getMany(input.ids);
      return HttpList.of(docs.flatMap((d) => (d === undefined ? [] : [r.pair(d)])));
    }

    /**
     *
     */
    override async pair(input: IdInput): Promise<Pair> {
      const r = repo();
      return r.pair(await r.get(input.id));
    }

    /** For services only: a machine token. */
    @Authenticate()
    @RequireM2m()
    @AllowM2m()
    override async portionsOf(input: IdsInput): Promise<HttpList<EntityDocument>> {
      const r = repo();
      const docs = await r.getMany(input.ids);
      return HttpList.of(docs.flatMap((d) => (d === undefined ? [] : [r.portion(d)])));
    }

    /** For services only: a machine token. */
    @Authenticate()
    @RequireM2m()
    @AllowM2m()
    override async portionsByCode(input: CodesInput): Promise<HttpList<EntityDocument>> {
      return HttpList.of(await repo().portionsByCode(input.codes));
    }

    /** For services only: a machine token. */
    @Authenticate()
    @RequireM2m()
    @AllowM2m()
    override async portion(input: IdInput): Promise<EntityDocument> {
      const r = repo();
      return r.portion(await r.get(input.id));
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
    override async list(input: PageInput): Promise<HttpList<EntityDocument>> {
      const r = repo();
      const page = await r.list({}, { limit: input.limit, offset: input.offset });
      return HttpList.of(await r.views(page.items), page.pagination);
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
    override async one(input: IdInput): Promise<EntityDocument> {
      const r = repo();
      return r.viewOf(await r.get(input.id));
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
