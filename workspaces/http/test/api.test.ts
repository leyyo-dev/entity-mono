import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUTH_CLAIMS, CALL_REQUEST, DeveloperError, Field, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { HttpApi, routesOf } from '@leyyo/common-http';
import { MemoryEntityStore } from '@leyyo/entity/testing';
import {
  Clonable,
  Entity,
  entityContext,
  Filterable,
  queryFilters,
  Relation,
  Repo,
  repositories,
  Sortable,
  Unique,
  entitySchema,
  entityStores,
} from '@leyyo/entity';
import { EntityApi, EntityController } from '@leyyo/entity-http';
import { Authenticate, authSchemes } from '@leyyo/security';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

@Entity('test.http.Country', { mode: 'current' })
class Country {
  @Field('text') id!: string;
  @Field('text') name!: string;
}

@Entity('test.http.Product', { mode: 'current' })
class Product {
  @Field('text') id!: string;
  @Field('text') @Filterable() @Sortable() @Clonable() name!: string;
  @Field('text') @Unique({ isCode: true }) code!: string;
  @Field('object | undefined') @Relation(() => Country, { inPortion: true }) country?: unknown;
}

class CountryRepo extends Repo {
  constructor() {
    super(Country, { collection: 'countries', ids: 'given' });
  }
}

class ProductRepo extends Repo {
  constructor() {
    super(Product, { collection: 'products' });
  }
}

@HttpApi('/products')
class ProductApi extends EntityApi(Product) {}

@Controller()
class ProductController extends EntityController(ProductApi, Product) {}

@HttpApi('/countries')
class CountryApi extends EntityApi(Country, {
  routes: ['pairs', 'pairsOf', 'pair', 'list', 'one'],
}) {}

@Controller()
class CountryController extends EntityController(CountryApi, Country) {}

let http: MemoryHttpProvider;

interface Reply {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** The token of a service (a machine: no `sub`) and of a user; the test scheme reads them as JSON. */
const SERVICE = { azp: 'orders-service' };
const USER = { sub: 'u1', azp: 'web' };

async function call(
  method: string,
  path: string,
  body?: unknown,
  claims?: Record<string, unknown>,
): Promise<Reply> {
  const reply = await http.inject({
    method: method as 'GET',
    path: `/shop/products${path}`,
    ...(body === undefined ? {} : { body }),
    ...(claims === undefined
      ? {}
      : { headers: { Authorization: `Bearer ${JSON.stringify(claims)}` } }),
  });
  return { status: reply.status, body: (reply.body ?? {}) as Record<string, unknown> };
}

beforeAll(async () => {
  // The scheme of a bare @Authenticate() (jwt): the claims are the JSON after `Bearer `.
  authSchemes.register('jwt', {
    extract: (ctx) => ctx.find(CALL_REQUEST)?.headers['authorization']?.slice('Bearer '.length),
    verify: (credential, ctx) => {
      ctx.set(AUTH_CLAIMS, JSON.parse(credential) as Record<string, unknown>);
    },
  });
  await MemoryEntityStore.create().attach().connect();
  entityContext.use({ user: () => 'u1' });
  const countries = new CountryRepo();
  new ProductRepo();
  // A deploy step: the unique indexes exist before the first write.
  await entitySchema.apply();
  await countries.insert({ id: 'TR', name: 'Türkiye' });
  http = MemoryHttpProvider.create().http({ contextPath: 'shop' }).attach();
  httpServer.mount({ controllers: [ProductController, CountryController] });
});

afterAll(() => {
  authSchemes.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
  entityStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[1.1] contract', () => {
  it('[1.1.1] has the routes in an order where static paths match first', () => {
    expect(routesOf(ProductApi, '/products').map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /products/pairs',
      'POST /products/pairs',
      'GET /products/pairs/:id',
      'POST /products/portions',
      'POST /products/portions/find',
      'GET /products/portions/:id',
      'POST /products/filter',
      'POST /products/report',
      'GET /products',
      'POST /products',
      'GET /products/:id',
      'PUT /products/:id',
      'PATCH /products/:id',
      'DELETE /products/:id',
      'POST /products/:id/clone',
    ]);
  });

  it('[1.1.2] relations and enums need @Field to be served', () => {
    @Entity('test.http.Loose', { mode: 'current' })
    class Loose {
      @Relation(() => Country) country!: unknown;
    }
    expect(() => EntityApi(Loose)).toThrow(DeveloperError);
  });
});

describe('[1.2] records', () => {
  let id: string;

  it('[1.2.1] creates with 201 and answers the view', async () => {
    const reply = await call('POST', '', { name: 'Bike', code: 'B1', country: { id: 'TR' } });
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({ name: 'Bike', code: 'B1', country: { id: 'TR' } });
    expect(Object.keys(reply.body).some((k) => k.startsWith('_'))).toBe(false);
    id = reply.body['id'] as string;
    // A record is named by { entity, id }; the URN is only a key of events and logs.
    expect(reply.body['urn']).toBeUndefined();
  });

  it('[1.2.2] checks field types before the repository and maps its errors', async () => {
    expect((await call('POST', '', { code: 'B2' })).status).toBe(422);
    const taken = await call('POST', '', { name: 'Other', code: 'B1' });
    expect(taken).toMatchObject({
      status: 409,
      body: { name: 'leyyo.entity.UniqueConflictError' },
    });
    const missing = await call('POST', '', { name: 'X', code: 'X1', country: { id: 'XX' } });
    expect(missing).toMatchObject({
      status: 422,
      body: { name: 'leyyo.entity.RelationNotFoundError' },
    });
  });

  it('[1.2.3] reads one; a missing one is 404', async () => {
    expect((await call('GET', `/${id}`)).body).toMatchObject({ id, name: 'Bike' });
    expect(await call('GET', '/nope')).toMatchObject({
      status: 404,
      body: { name: 'leyyo.entity.RecordNotFoundError' },
    });
  });

  it('[1.2.4] patches with the revision; a stale one is 409', async () => {
    const reply = await call('PATCH', `/${id}?revision=1`, { name: 'Blue Bike' });
    expect(reply).toMatchObject({ status: 200, body: { name: 'Blue Bike', code: 'B1' } });
    expect((await call('PATCH', `/${id}?revision=1`, { name: 'X' })).status).toBe(409);
  });

  it('[1.2.5] replaces the declared fields', async () => {
    const reply = await call('PUT', `/${id}`, { name: 'Bike', code: 'B1' });
    expect(reply.status).toBe(200);
    expect(reply.body['country']).toBeUndefined();
  });

  it('[1.2.6] clones the clonable fields with the body', async () => {
    const reply = await call('POST', `/${id}/clone`, { code: 'B9' });
    expect(reply).toMatchObject({ status: 201, body: { name: 'Bike', code: 'B9' } });
    expect(reply.body['id']).not.toBe(id);
  });

  it('[1.2.7] deletes with 204', async () => {
    const created = await call('POST', '', { name: 'Lamp', code: 'L1' });
    const lamp = created.body['id'] as string;
    expect((await call('DELETE', `/${lamp}`)).status).toBe(204);
    expect((await call('GET', `/${lamp}`)).status).toBe(404);
  });
});

describe('[1.3] lists and pairs', () => {
  it('[1.3.1] lists a page with the paging used', async () => {
    const reply = await call('GET', '?limit=1');
    expect(reply.status).toBe(200);
    expect((reply.body['items'] as unknown[]).length).toBe(1);
    expect(reply.body['pagination']).toEqual({ limit: 1, offset: 0, total: 2 });
  });

  it('[1.3.2] filters by the body and refuses fields that are not filterable', async () => {
    const reply = await call('POST', '/filter?limit=10', {
      where: [{ name: 'name', op: 'eq', values: ['Bike'] }],
      orderBy: [{ name: 'name', direction: 'asc' }],
    });
    expect(reply.status).toBe(200);
    expect((reply.body['items'] as { code: string }[]).map((i) => i.code).sort()).toEqual([
      'B1',
      'B9',
    ]);
    const refused = await call('POST', '/filter', {
      where: [{ name: 'code', op: 'eq', values: ['B1'] }],
    });
    expect(refused).toMatchObject({ status: 422, body: { name: 'leyyo.entity.FilterFieldError' } });
  });

  it('[1.3.3] answers pairs: a page, by ids and one', async () => {
    const page = await call('GET', '/pairs');
    expect((page.body['items'] as { name: string }[]).map((p) => p.name)).toEqual(['Bike', 'Bike']);
    const first = (page.body['items'] as { id: string }[])[0]?.id ?? '';
    const byIds = await call('POST', '/pairs', { ids: [first, 'nope'] });
    expect(byIds).toMatchObject({
      status: 200,
      body: { items: [{ id: first, name: 'Bike' }], pagination: {} },
    });
    expect((await call('GET', `/pairs/${first}`)).body).toEqual({ id: first, name: 'Bike' });
  });

  it('[1.3.4] reports from a request or from YAML', async () => {
    const byRequest = await call('POST', '/report', {
      groupBy: ['name'],
      values: [{ as: 'count', fn: 'count' }],
    });
    expect(byRequest).toMatchObject({
      status: 200,
      body: { items: [{ name: 'Bike', count: 2 }], pagination: { total: 1 } },
    });
    const byYaml = await call('POST', '/report?limit=5', {
      yaml: 'select: [name, { count: count() }]\nwhere: [{ count: { gt: 5 } }]',
    });
    expect(byYaml).toMatchObject({ status: 200, body: { items: [], pagination: { limit: 5 } } });
    const refused = await call('POST', '/report', { yaml: 'select: [code]' });
    expect(refused).toMatchObject({ status: 422, body: { name: 'leyyo.entity.FilterFieldError' } });
  });
});

describe('[1.4] portions', () => {
  let id: string;

  beforeAll(async () => {
    const created = await call('POST', '', { name: 'Desk', code: 'D1', country: { id: 'TR' } });
    id = created.body['id'] as string;
  });

  it('[1.4.1] answers the portions of the ids without paging', async () => {
    const reply = await call('POST', '/portions', { ids: [id, 'nope'] }, SERVICE);
    expect(reply).toEqual({
      status: 200,
      body: { items: [{ id, country: { id: 'TR' } }], pagination: {} },
    });
  });

  it('[1.4.2] answers one portion; a missing one is 404', async () => {
    const reply = await call('GET', `/portions/${id}`, undefined, SERVICE);
    expect(reply).toEqual({ status: 200, body: { id, country: { id: 'TR' } } });
    expect(await call('GET', '/portions/nope', undefined, SERVICE)).toMatchObject({
      status: 404,
      body: { name: 'leyyo.entity.RecordNotFoundError' },
    });
  });

  it('[1.4.3] answers the portions of the codes, each with its code, without paging', async () => {
    const reply = await call('POST', '/portions/find', { codes: ['nope', 'D1', 'D1'] }, SERVICE);
    expect(reply).toEqual({
      status: 200,
      body: { items: [{ id, code: 'D1', country: { id: 'TR' } }], pagination: {} },
    });
    expect((await call('POST', '/portions/find', { ids: [id] }, SERVICE)).status).toBe(422);
  });

  it('[1.4.4] are for services only: no token is 401, a user token 403', async () => {
    const routes: readonly (readonly [string, string, unknown])[] = [
      ['POST', '/portions', { ids: [id] }],
      ['POST', '/portions/find', { codes: ['D1'] }],
      ['GET', `/portions/${id}`, undefined],
    ];
    for (const [method, path, body] of routes) {
      expect((await call(method, path, body)).status).toBe(401);
      expect(await call(method, path, body, USER)).toMatchObject({
        status: 403,
        body: { name: 'leyyo.security.UserTokenDeniedError' },
      });
    }
  });

  it('[1.4.5] the other routes keep the security of the service', async () => {
    expect((await call('GET', `/${id}`)).status).toBe(200);
    expect((await call('POST', '/pairs', { ids: [id] }, USER)).status).toBe(200);
  });

  it('[1.4.6] a controller authenticated as a whole keeps the checks of the portion routes', () => {
    expect(() => {
      @Controller()
      @Authenticate()
      class SecuredController extends EntityController(ProductApi, Product) {}
      return SecuredController;
    }).not.toThrow();
  });
});

describe('[1.5] route subsets', () => {
  @HttpApi('/products')
  class ReadOnlyProductApi extends EntityApi(Product, {
    except: ['create', 'replace', 'patch', 'remove', 'clone'],
  }) {}

  it('[1.5.1] routes serves only the routes named', () => {
    expect(routesOf(CountryApi).map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /countries/pairs',
      'POST /countries/pairs',
      'GET /countries/pairs/:id',
      'GET /countries',
      'GET /countries/:id',
    ]);
  });

  it('[1.5.2] except serves every route but the ones named', () => {
    expect(routesOf(ReadOnlyProductApi).map((r) => r.member)).toEqual([
      'pairs',
      'pairsOf',
      'pair',
      'portionsOf',
      'portionsByCode',
      'portion',
      'filter',
      'report',
      'list',
      'one',
    ]);
  });

  it('[1.5.3] a controller of a subset serves only its routes; the others are 404', async () => {
    const one = await http.inject({ method: 'GET', path: '/shop/countries/TR' });
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ id: 'TR', name: 'Türkiye' });
    const create = await http.inject({
      method: 'POST',
      path: '/shop/countries',
      body: { id: 'DE', name: 'Germany' },
    });
    expect(create.status).toBe(404);
    expect((await http.inject({ method: 'DELETE', path: '/shop/countries/TR' })).status).toBe(404);
  });

  it('[1.5.4] unknown routes, or routes and except together, are a developer error', () => {
    expect(
      testTool.codeOf(() => EntityApi(Country, { routes: ['list', 'search' as 'list'] })),
    ).toBe('leyyo.entity.http.invalid-routes');
    expect(testTool.codeOf(() => EntityApi(Country, { routes: ['list'], except: ['one'] }))).toBe(
      'leyyo.entity.http.invalid-routes',
    );
  });
});

describe('[1.6] input from callers', () => {
  it('[1.6.1] pairs by ids are read with the query filter, like one pair', async () => {
    const page = await call('GET', '/pairs');
    const ids = (page.body['items'] as { id: string }[]).map((p) => p.id);
    const [first] = ids;
    queryFilters.use((q) =>
      q.use === 'read' ? [{ path: 'id', op: 'eq', values: [first ?? ''] }] : undefined,
    );
    try {
      const byIds = await call('POST', '/pairs', { ids });
      expect((byIds.body['items'] as { id: string }[]).map((p) => p.id)).toEqual([first]);
    } finally {
      queryFilters.$testReset();
    }
  });

  it('[1.6.2] more than 1000 ids or codes are refused with 4xx', async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => `x${String(i)}`);
    for (const [path, body] of [
      ['/pairs', { ids }],
      ['/portions', { ids }],
      ['/portions/find', { codes: ids }],
    ] as const) {
      const reply = await call('POST', path, body, SERVICE);
      expect(reply.status, path).toBeGreaterThanOrEqual(400);
      expect(reply.status, path).toBeLessThan(500);
    }
    expect((await call('POST', '/pairs', { ids: ids.slice(0, 1000) })).status).toBe(200);
  });

  it('[1.6.3] a filter or a report of the wrong shape is 4xx, never 500', async () => {
    for (const [path, body] of [
      ['/filter', { where: [{ name: 'name', op: 'like', values: ['B'] }] }],
      ['/filter', { where: [{ name: 'name', op: 'eq', values: ['B', 'C'] }] }],
      ['/filter', { where: [{ name: 'name', op: 'eq', values: [{ a: 1 }] }] }],
      ['/filter', { where: [{ name: 'name.__proto__', op: 'null' }] }],
      ['/filter', { where: [{ name: 'name', op: 'matches', values: ['/^B/'] }] }],
      ['/filter', { where: 'name' }],
      ['/filter', { orderBy: [{ name: 'name', direction: 'sideways' }] }],
      ['/report', { groupBy: ['name.__proto__'] }],
      ['/report', { values: [{ as: 'n', fn: 'median', name: 'name' }] }],
      ['/report', {}],
    ] as const) {
      const reply = await call('POST', path, body);
      expect(reply.status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
      expect(reply.status, JSON.stringify(body)).toBeLessThan(500);
    }
  });

  it('[1.6.4] an id no record can have is 404', async () => {
    expect((await call('GET', '/a::b')).status).toBe(404);
    expect((await call('GET', '/pairs/a::b')).status).toBe(404);
  });
});
