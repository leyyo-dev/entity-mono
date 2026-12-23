import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  AUTH_CLAIMS,
  CALL_REQUEST,
  container,
  contractNames,
  DeveloperError,
  Field,
  Injectable,
  logger,
  OnReady,
  provider,
  type TypeNode,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { HttpApi, routesOf } from '@leyyo/common-http';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Clonable,
  Entity,
  entityContext,
  Filterable,
  InLookup,
  lookupSources,
  queryFilters,
  Relation,
  Repo,
  repositories,
  Sortable,
  Unique,
  entitySchema,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { EntityApi, EntityController, EntityControllerHost } from '@leyyo/entity-http';
import { Authenticate, PlainSecurityProvider } from '@leyyo/security';
import { Remote } from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

@Entity('test.http.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

/** A brand with a logo: its lookup has a display key. */
@Entity('test.http.Brand', { mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  @InLookup('icon')
  logo?: string;
}

@Entity('test.http.Product', { mode: 'current' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  @Sortable()
  @Clonable()
  name!: string;
  @Field('leyyo.core.PlainText')
  @Unique({ isCode: true })
  code!: string;
  @Field('object | undefined')
  @Relation(() => Country, { inRef: true })
  @Filterable()
  country?: unknown;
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

/** A note whose writes must name the revision they read. */
@Entity('test.http.Note', { mode: 'current', requireRevision: true })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  text!: string;
}

class NoteRepo extends Repo {
  constructor() {
    super(Note, { collection: 'notes' });
  }
}

@HttpApi('/notes')
class NoteApi extends EntityApi(Note) {}

@Controller()
class NoteController extends EntityController(NoteApi, Note) {}

// The products again, under routes whose writes must name the revision.
@HttpApi('/strict-products')
class StrictProductApi extends EntityApi(Product, { requireRevision: true }) {}

@Controller()
class StrictProductController extends EntityController(StrictProductApi, Product) {}

@HttpApi('/products')
class ProductApi extends EntityApi(Product) {}

@Controller()
class ProductController extends EntityController(ProductApi, Product) {}

@HttpApi('/countries')
class CountryApi extends EntityApi(Country, {
  routes: ['lookups', 'lookupsOf', 'lookup', 'list', 'one'],
}) {}

@Controller()
class CountryController extends EntityController(CountryApi, Country) {}

let http: MemoryHttpProvider;

interface Reply {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** The token of a service (a machine: no `sub`) and of a user; the test scheme reads them as JSON. */
const SERVICE = { sub: 'orders-service', azp: 'orders-service' };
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
  PlainSecurityProvider.create()
    .security({
      schemes: {
        jwt: {
          extract: (ctx) =>
            ctx.find(CALL_REQUEST)?.headers['authorization']?.slice('Bearer '.length),
          verify: (credential, ctx) => {
            ctx.set(AUTH_CLAIMS, JSON.parse(credential) as Record<string, unknown>);
          },
        },
      },
    })
    .attach();
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1' });
  const countries = new CountryRepo();
  new ProductRepo();
  new NoteRepo();
  // A deploy step: the unique indexes exist before the first write.
  await entitySchema.apply();
  await countries.insert({ id: 'TR', name: 'Türkiye' });
  http = MemoryHttpProvider.create().http({ contextPath: 'shop' }).attach();
  httpServer.mount({
    controllers: [ProductController, CountryController, NoteController, StrictProductController],
  });
});

afterAll(() => {
  provider.$testClear('security');
  httpServer.$testReset();
  provider.$testClear('http-server');
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

/** Names every named type of a type expression in contracts, arguments and items too. */
function nameAll(node: TypeNode): void {
  if (node.kind === 'ref') {
    contractNames.nameOfNode(node);
    node.args.forEach((a) => {
      nameAll(a);
    });
  } else if (node.kind === 'array') {
    nameAll(node.item);
  } else if (node.kind !== 'literal') {
    node.items.forEach((i) => {
      nameAll(i);
    });
  }
}

describe('contract', () => {
  test('[entity-t455] has the routes in an order where static paths match first', () => {
    testMatch.same(
      routesOf(ProductApi, '/products').map((r) => `${r.method} ${r.path}`),
      [
        'GET /products/lookups',
        'POST /products/lookups',
        'GET /products/lookups/:id',
        'POST /products/refs',
        'POST /products/refs/find',
        'GET /products/refs/:id',
        'POST /products/rollups',
        'POST /products/filter',
        'POST /products/report',
        'GET /products',
        'POST /products',
        'GET /products/:id',
        'PUT /products/:id',
        'PATCH /products/:id',
        'DELETE /products/:id',
        'POST /products/:id/clone',
        'GET /products/:id/raw',
      ],
    );
  });

  test('[entity-t456] relations and enums need @Field to be served', () => {
    @Entity('test.http.Loose', { mode: 'current' })
    class Loose {
      @Relation(() => Country)
      country!: unknown;
    }
    assert.throws(() => EntityApi(Loose), DeveloperError);
  });

  test('[entity-t600] the view and the inputs are named after the entity, never View_1', () => {
    const routes = routesOf(ProductApi, '/products');
    const route = (member: string): (typeof routes)[number] => {
      const found = routes.find((r) => r.member === member);
      assert.ok(found, member);
      return found;
    };
    const list = route('list').output;
    assert.ok(list?.kind === 'ref');
    const [view] = list.args;
    assert.ok(view?.kind === 'ref');
    assert.equal(contractNames.nameOfNode(view), 'test.http.ProductView');
    assert.equal(
      contractNames.labelOf(list),
      'leyyo.http.HttpList<test.http.ProductView (the View type EntityApi made for test.http.Product)>',
    );
    const named = (member: string): string =>
      contractNames.nameOf(route(member).inputClass ?? Object);
    testMatch.same(['create', 'replace', 'patch', 'clone', 'lookupsOf', 'filter'].map(named), [
      'test.http.ProductCreate',
      'test.http.ProductReplace',
      'test.http.ProductPatch',
      'test.http.ProductClone',
      'leyyo.entity.http.IdsDto',
      'leyyo.entity.http.FilterDto',
    ]);
  });

  test('[entity-t653] the lookup routes send a BaseLookup, or a DisplayLookup when the entity has a display key', () => {
    const lookupOf = (api: abstract new () => unknown, path: string): string => {
      const output = routesOf(api, path).find((r) => r.member === 'lookup')?.output;
      return output?.kind === 'ref' ? contractNames.nameOfNode(output) : '';
    };
    assert.equal(lookupOf(CountryApi, '/countries'), 'leyyo.entity.http.LookupDto');
    assert.equal(lookupOf(EntityApi(Brand), '/brands'), 'leyyo.entity.http.DisplayLookupDto');
  });

  test('[entity-t601] two APIs of one entity give one type; the shared inputs are one class', () => {
    const again = EntityApi(Product);
    const viewOf = (api: abstract new () => unknown): string => {
      const output = routesOf(api, '/x').find((r) => r.member === 'one')?.output;
      return output === undefined ? '' : contractNames.keyOf(output);
    };
    assert.equal(viewOf(again), viewOf(ProductApi));
    const idsOf = (api: abstract new () => unknown): unknown =>
      routesOf(api, '/x').find((r) => r.member === 'lookupsOf')?.inputClass;
    assert.equal(idsOf(CountryApi), idsOf(ProductApi));
  });

  test('[entity-t602] naming every route of an entity warns about no class', () => {
    const lines = logger.$testCapture();
    for (const route of routesOf(ProductApi, '/products')) {
      for (const node of [route.input, route.output]) {
        if (node !== undefined) {
          nameAll(node);
        }
      }
      if (route.inputClass !== undefined) {
        contractNames.nameOf(route.inputClass);
      }
    }
    assert.equal(lines.filter((l) => l.error?.code === 'leyyo.core.fqn.missing').length, 0);
  });
});

describe('records', () => {
  let id: string;

  test('[entity-t457] creates with 201 and answers the view', async () => {
    const reply = await call('POST', '', { name: 'Bike', code: 'B1', country: { id: 'TR' } });
    assert.equal(reply.status, 201);
    testMatch.like(reply.body, {
      name: 'Bike',
      code: 'B1',
      country: { id: 'TR' },
      // The system fields of every entity; of the `_` fields only the revision (`pag.3`).
      createdBy: { user: { id: 'u1', name: 'u1' } },
      updatedBy: { user: { id: 'u1', name: 'u1' } },
      _revision: 1,
    });
    assert.match(String(reply.body['createdAt']), /Z$/);
    testMatch.same(
      Object.keys(reply.body).filter((k) => k.startsWith('_')),
      ['_revision'],
    );
    id = reply.body['id'] as string;
    // A record is named by { entity, id }; the URN is only a key of events and logs.
    assert.equal(reply.body['urn'], undefined);
  });

  test('[entity-t458] checks field types before the repository and maps its errors', async () => {
    assert.equal((await call('POST', '', { code: 'B2' })).status, 422);
    const taken = await call('POST', '', { name: 'Other', code: 'B1' });
    testMatch.like(taken, {
      status: 409,
      body: { name: 'leyyo.entity.UniqueConflictError' },
    });
    const missing = await call('POST', '', { name: 'X', code: 'X1', country: { id: 'XX' } });
    testMatch.like(missing, {
      status: 422,
      body: { name: 'leyyo.entity.RelationNotFoundError' },
    });
  });

  test('[entity-t459] reads one; a missing one is 404', async () => {
    testMatch.like((await call('GET', `/${id}`)).body, { id, name: 'Bike' });
    testMatch.like(await call('GET', '/nope'), {
      status: 404,
      body: { name: 'leyyo.entity.RecordNotFoundError' },
    });
  });

  test('[entity-t460] patches with the revision; a stale one is 409', async () => {
    const reply = await call('PATCH', `/${id}?revision=1`, { name: 'Blue Bike' });
    testMatch.like(reply, { status: 200, body: { name: 'Blue Bike', code: 'B1' } });
    assert.equal((await call('PATCH', `/${id}?revision=1`, { name: 'X' })).status, 409);
  });

  test('[entity-t461] replaces the declared fields', async () => {
    const reply = await call('PUT', `/${id}`, { name: 'Bike', code: 'B1' });
    assert.equal(reply.status, 200);
    assert.equal(reply.body['country'], undefined);
  });

  test('[entity-t462] clones the clonable fields with the body', async () => {
    const reply = await call('POST', `/${id}/clone`, { code: 'B9' });
    testMatch.like(reply, { status: 201, body: { name: 'Bike', code: 'B9' } });
    assert.notEqual(reply.body['id'], id);
  });

  test('[entity-t463] deletes with 204', async () => {
    const created = await call('POST', '', { name: 'Lamp', code: 'L1' });
    const lamp = created.body['id'] as string;
    assert.equal((await call('DELETE', `/${lamp}`)).status, 204);
    assert.equal((await call('GET', `/${lamp}`)).status, 404);
  });

  /** A call with request headers; the answer with its headers. */
  async function send(
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ): Promise<Reply & { readonly headers: Readonly<Record<string, string | readonly string[]>> }> {
    const reply = await http.inject({
      method: method as 'GET',
      path: `/shop/products${path}`,
      headers,
      ...(body === undefined ? {} : { body }),
    });
    return {
      status: reply.status,
      headers: reply.headers,
      body: (reply.body ?? {}) as Record<string, unknown>,
    };
  }

  test('[entity-t682] a read sends the strong ETag of the revision; so do the writes', async () => {
    const created = await send('POST', '', {}, { name: 'Tag', code: 'T1' });
    assert.equal(created.headers['ETag'], '"rev-1"');
    const tag = created.body['id'] as string;
    const read = await send('GET', `/${tag}`, {});
    testMatch.like(read, { status: 200, headers: { ETag: '"rev-1"' }, body: { id: tag } });
    // A view cut by `fields` keeps the tag of the record.
    assert.equal((await send('GET', `/${tag}?fields=name`, {})).headers['ETag'], '"rev-1"');
    const patched = await send('PATCH', `/${tag}`, {}, { name: 'Tag 2' });
    assert.equal(patched.headers['ETag'], '"rev-2"');
    // The lists of the next tests count their own records only.
    assert.equal((await call('DELETE', `/${tag}`)).status, 204);
  });

  test('[entity-t683] a read whose If-None-Match names the tag is 304 without a body', async () => {
    const tag = (await call('POST', '', { name: 'Fresh', code: 'F1' })).body['id'] as string;
    for (const held of ['"rev-1"', 'W/"rev-1"', '"x", "rev-1"', '*']) {
      const fresh = await send('GET', `/${tag}`, { 'If-None-Match': held });
      testMatch.like(fresh, { status: 304, headers: { ETag: '"rev-1"' } });
      assert.deepEqual(fresh.body, {});
    }
    await call('PATCH', `/${tag}`, { name: 'Fresh 2' });
    // An older tag gets the record and its new tag.
    testMatch.like(await send('GET', `/${tag}`, { 'If-None-Match': '"rev-1"' }), {
      status: 200,
      headers: { ETag: '"rev-2"' },
      body: { name: 'Fresh 2' },
    });
    assert.equal((await call('DELETE', `/${tag}`)).status, 204);
  });

  test('[entity-t684] a write whose If-Match names the revision passes', async () => {
    const tag = (await call('POST', '', { name: 'Match', code: 'M1' })).body['id'] as string;
    const patched = await send('PATCH', `/${tag}`, { 'If-Match': '"rev-1"' }, { name: 'Match 2' });
    testMatch.like(patched, {
      status: 200,
      headers: { ETag: '"rev-2"' },
      body: { name: 'Match 2' },
    });
    const replaced = await send(
      'PUT',
      `/${tag}`,
      { 'If-Match': '"rev-9", "rev-2"' },
      { name: 'Match 3', code: 'M1' },
    );
    testMatch.like(replaced, { status: 200, headers: { ETag: '"rev-3"' } });
    assert.equal((await send('PATCH', `/${tag}`, { 'If-Match': '*' }, { name: 'M4' })).status, 200);
    assert.equal((await send('DELETE', `/${tag}`, { 'If-Match': '"rev-4"' })).status, 204);
  });

  test('[entity-t685] a write whose If-Match is stale is 412 and changes nothing', async () => {
    const tag = (await call('POST', '', { name: 'Stale', code: 'S1' })).body['id'] as string;
    await call('PATCH', `/${tag}`, { name: 'Stale 2' });
    const precondition = {
      status: 412,
      body: { name: 'leyyo.entity.http.RevisionPreconditionError' },
    };
    testMatch.like(
      await send('PATCH', `/${tag}`, { 'If-Match': '"rev-1"' }, { name: 'X' }),
      precondition,
    );
    testMatch.like(
      await send('PUT', `/${tag}`, { 'If-Match': '"rev-1"' }, { name: 'X', code: 'S1' }),
      precondition,
    );
    testMatch.like(await send('DELETE', `/${tag}`, { 'If-Match': '"rev-1"' }), precondition);
    // If-Match compares strongly: a weak tag never matches; nor does `?revision` against it.
    testMatch.like(
      await send('PATCH', `/${tag}`, { 'If-Match': 'W/"rev-2"' }, { name: 'X' }),
      precondition,
    );
    testMatch.like(
      await send('PATCH', `/${tag}?revision=1`, { 'If-Match': '"rev-2"' }, { name: 'X' }),
      precondition,
    );
    testMatch.like(await call('GET', `/${tag}`), {
      status: 200,
      body: { name: 'Stale 2', _revision: 2 },
    });
    assert.equal((await call('DELETE', `/${tag}`)).status, 204);
  });

  test('[entity-t881] a 412 and a 409 name the revision the write lost to, also as the ETag', async () => {
    const tag = (await call('POST', '', { name: 'Lost', code: 'L1' })).body['id'] as string;
    await call('PATCH', `/${tag}`, { name: 'Lost 2' });
    testMatch.like(await send('PATCH', `/${tag}`, { 'If-Match': '"rev-1"' }, { name: 'X' }), {
      status: 412,
      headers: { ETag: '"rev-2"' },
      body: { params: { revision: 2 } },
    });
    testMatch.like(await send('PATCH', `/${tag}?revision=1`, {}, { name: 'X' }), {
      status: 409,
      headers: { ETag: '"rev-2"' },
      body: { name: 'leyyo.entity.RevisionConflictError', params: { revision: 2 } },
    });
    assert.equal((await call('DELETE', `/${tag}`)).status, 204);
  });

  test('[entity-t882] the _revision of a PUT or PATCH body is a condition like ?revision (entity-775)', async () => {
    const id = (await call('POST', '', { name: 'Read', code: 'R1' })).body['id'] as string;
    await call('PATCH', `/${id}`, { name: 'Read 2' });
    // A body read at revision 1 never overwrites revision 2.
    testMatch.like(await call('PUT', `/${id}`, { name: 'Stale', code: 'R1', _revision: 1 }), {
      status: 409,
      body: { name: 'leyyo.entity.RevisionConflictError', params: { revision: 2 } },
    });
    assert.equal((await call('PATCH', `/${id}`, { name: 'Stale', _revision: 1 })).status, 409);
    testMatch.like(await call('GET', `/${id}`), { body: { name: 'Read 2' } });
    // At the current revision it is written; ?revision and the body must name the same one.
    assert.equal(
      (await call('PATCH', `/${id}?revision=2`, { name: 'X', _revision: 1 })).status,
      409,
    );
    testMatch.like(await call('PUT', `/${id}`, { name: 'Fresh', code: 'R1', _revision: 2 }), {
      status: 200,
      body: { name: 'Fresh', _revision: 3 },
    });
    assert.equal(
      (await call('PATCH', `/${id}?revision=3`, { name: 'Fresh 2', _revision: 3 })).status,
      200,
    );
    assert.equal((await call('DELETE', `/${id}`)).status, 204);
  });

  test('[entity-t686] If-Match on a missing record is 412, even with *', async () => {
    testMatch.like(await send('PATCH', '/nope', { 'If-Match': '*' }, { name: 'X' }), {
      status: 412,
      body: { name: 'leyyo.entity.http.RevisionPreconditionError' },
    });
    assert.equal((await send('DELETE', '/nope', { 'If-Match': '"rev-1"' })).status, 412);
  });

  test('[entity-t687] without If-Match a write behaves as before', async () => {
    const tag = (await call('POST', '', { name: 'Plain', code: 'P1' })).body['id'] as string;
    assert.equal((await call('PATCH', `/${tag}`, { name: 'Plain 2' })).status, 200);
    // `?revision` alone keeps its 409.
    assert.equal((await call('PATCH', `/${tag}?revision=1`, { name: 'X' })).status, 409);
    // A DELETE compares `?revision` too (nvl-t711): a stale one deletes nothing.
    assert.equal((await call('DELETE', `/${tag}?revision=1`)).status, 409);
    assert.equal((await call('GET', `/${tag}`)).status, 200);
    assert.equal((await call('DELETE', `/${tag}?revision=2`)).status, 204);
    assert.equal((await call('DELETE', `/${tag}`)).status, 404);
  });

  /** A write under `/shop/<path>`, with the headers given. */
  async function write(
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: unknown,
  ): Promise<Reply> {
    const reply = await http.inject({
      method: method as 'GET',
      path: `/shop${path}`,
      headers,
      ...(body === undefined ? {} : { body }),
    });
    return { status: reply.status, body: (reply.body ?? {}) as Record<string, unknown> };
  }

  test('[entity-t788] an entity that requires the revision refuses a write without one with 428; with one it writes', async () => {
    const note = (await write('POST', '/notes', {}, { text: 'Draft' })).body['id'] as string;
    const required = { status: 428, body: { name: 'leyyo.entity.RevisionRequiredError' } };
    testMatch.like(await write('PATCH', `/notes/${note}`, {}, { text: 'X' }), required);
    testMatch.like(await write('PUT', `/notes/${note}`, {}, { text: 'X' }), required);
    testMatch.like(await write('DELETE', `/notes/${note}`), required);
    // `*` names no revision: it does not keep a write from overwriting another.
    testMatch.like(
      await write('PATCH', `/notes/${note}`, { 'If-Match': '*' }, { text: 'X' }),
      required,
    );
    testMatch.like(await write('GET', `/notes/${note}`), {
      status: 200,
      body: { text: 'Draft', _revision: 1 },
    });
    assert.equal(
      (await write('PATCH', `/notes/${note}?revision=1`, {}, { text: 'Two' })).status,
      200,
    );
    assert.equal(
      (await write('PUT', `/notes/${note}`, { 'If-Match': '"rev-2"' }, { text: 'Three' })).status,
      200,
    );
    // A stale revision is still 409 at once, and a stale If-Match 412.
    assert.equal(
      (await write('PATCH', `/notes/${note}?revision=1`, {}, { text: 'X' })).status,
      409,
    );
    assert.equal((await write('DELETE', `/notes/${note}`, { 'If-Match': '"rev-3"' })).status, 204);
  });

  test('[entity-t789] requireRevision of the routes asks it of their writes only; the other routes of the entity write without', async () => {
    const product = (await write('POST', '/strict-products', {}, { name: 'Strict', code: 'ST1' }))
      .body['id'] as string;
    testMatch.like(await write('PATCH', `/strict-products/${product}`, {}, { name: 'X' }), {
      status: 428,
      body: { name: 'leyyo.entity.RevisionRequiredError' },
    });
    assert.equal(
      (
        await write(
          'PATCH',
          `/strict-products/${product}`,
          { 'If-Match': '"rev-1"' },
          { name: 'Y' },
        )
      ).status,
      200,
    );
    // The same record through the routes without the option.
    assert.equal((await call('PATCH', `/${product}`, { name: 'Z' })).status, 200);
    assert.equal((await write('DELETE', `/strict-products/${product}?revision=3`)).status, 204);
  });

  test('[entity-t637] a deleted record is 404 from then on, and no route brings it back', async () => {
    const created = await call('POST', '', { name: 'Desk', code: 'D1' });
    const desk = created.body['id'] as string;
    assert.equal((await call('DELETE', `/${desk}`)).status, 204);
    testMatch.like(await call('GET', `/${desk}`), {
      status: 404,
      body: { name: 'leyyo.entity.RecordNotFoundError' },
    });
    assert.equal((await call('DELETE', `/${desk}`)).status, 404);
    // Neither the recover nor the trash list is served any more.
    assert.ok([404, 405].includes((await call('POST', `/${desk}/recover`)).status));
    assert.equal((await call('GET', `/${desk}`)).status, 404);
  });

  test('[entity-t638] no entity serves a trash list or a recover, with or without soft delete; neither is a standard route', () => {
    @Entity('test.http.Burnt', { mode: 'current', softDelete: false })
    class Burnt {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    @Entity('test.http.Kept', { mode: 'current' })
    class Kept {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    for (const [cls, path] of [
      [Burnt, '/burnt'],
      [Kept, '/kept'],
    ] as const) {
      const paths = routesOf(EntityApi(cls), path).map((r) => `${r.method} ${r.path}`);
      assert.ok(paths.includes(`DELETE ${path}/:id`));
      assert.ok(!paths.includes(`POST ${path}/:id/recover`));
      assert.ok(!paths.includes(`GET ${path}/trash`));
    }
    for (const gone of ['recover', 'trash']) {
      assert.equal(
        testTool.codeOf(() => EntityApi(Kept, { routes: ['one', gone as 'list'] })),
        'leyyo.entity.http.invalid-routes',
      );
    }
  });

  test('[entity-t841] an immutable entity serves no PUT, PATCH or DELETE, and refuses them in routes', () => {
    @Entity('test.http.Ledger', { traits: ['immutable'] })
    class Ledger {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    const paths = routesOf(EntityApi(Ledger), '/ledger').map((r) => `${r.method} ${r.path}`);
    assert.ok(paths.includes('POST /ledger'));
    assert.ok(paths.includes('GET /ledger/:id'));
    for (const write of ['PUT /ledger/:id', 'PATCH /ledger/:id', 'DELETE /ledger/:id']) {
      assert.ok(!paths.includes(write), write);
    }
    assert.equal(
      testTool.codeOf(() => EntityApi(Ledger, { routes: ['one', 'patch'] })),
      'leyyo.entity.http.invalid-routes',
    );
  });
});

describe('lists and lookups', () => {
  test('[entity-t464] lists a page with the paging used', async () => {
    const reply = await call('GET', '?limit=1');
    assert.equal(reply.status, 200);
    assert.equal((reply.body['items'] as unknown[]).length, 1);
    testMatch.same(reply.body['pagination'], {
      limit: 1,
      offset: 0,
      total: 2,
      nextPageToken: testMatch.text(/^[A-Za-z0-9_-]+$/),
    });
  });

  test('[entity-t935] count=false answers more and nextPageToken; pageToken pages on, never counted', async () => {
    const first = await call('GET', '?limit=1&count=false');
    assert.equal(first.status, 200);
    const paging = first.body['pagination'] as Record<string, unknown>;
    testMatch.like(paging, { limit: 1, offset: 0, more: true });
    assert.equal(paging['total'], undefined);
    assert.equal(typeof paging['nextPageToken'], 'string');
    const second = await call('GET', `?limit=1&pageToken=${String(paging['nextPageToken'])}`);
    assert.equal(second.status, 200);
    testMatch.same(second.body['pagination'], { limit: 1, offset: 0, more: false });
    const ids = [first, second].map((r) => (r.body['items'] as { id: string }[])[0]?.id);
    const all = await call('GET', '?limit=10');
    testMatch.same(ids, (all.body['items'] as { id: string }[]).map((i) => i.id).sort());
  });

  test('[entity-t936] POST .../filter pages by token over its sort; another sort is 400', async () => {
    const sort = { orderBy: [{ name: 'name', direction: 'desc' }] };
    const first = await call('POST', '/filter?limit=1&count=false', sort);
    const next = (first.body['pagination'] as { nextPageToken?: string }).nextPageToken;
    assert.ok(next !== undefined);
    const second = await call('POST', `/filter?limit=1&pageToken=${next}`, sort);
    assert.equal(second.status, 200);
    testMatch.like(second.body, { pagination: { more: false } });
    const names = [first, second].map((r) => (r.body['items'] as { name: string }[])[0]?.name);
    testMatch.same(names, [...names].sort().reverse());
    const other = await call('POST', `/filter?pageToken=${next}`, {
      orderBy: [{ name: 'name', direction: 'asc' }],
    });
    testMatch.like(other, {
      status: 400,
      body: {
        name: 'leyyo.entity.InvalidPageTokenError',
        params: { problem: 'it was made for another sort' },
      },
    });
  });

  test('[entity-t937] a page token that is not one, or one with an offset, is 400', async () => {
    testMatch.like(await call('GET', '?pageToken=nope!'), {
      status: 400,
      body: { name: 'leyyo.entity.InvalidPageTokenError' },
    });
    const first = await call('GET', '?limit=1&count=false');
    const next = (first.body['pagination'] as { nextPageToken?: string }).nextPageToken ?? '';
    testMatch.like(await call('GET', `?offset=1&pageToken=${next}`), {
      status: 400,
      body: { params: { problem: 'a page token takes no offset' } },
    });
  });

  test('[entity-t941] a counted list answers nextPageToken while more records follow (AIP-158)', async () => {
    const first = await call('GET', '?limit=1');
    assert.equal(first.status, 200);
    const paging = first.body['pagination'] as Record<string, unknown>;
    testMatch.like(paging, { limit: 1, offset: 0, total: 2 });
    assert.equal(typeof paging['nextPageToken'], 'string');
    const second = await call('GET', `?limit=1&pageToken=${String(paging['nextPageToken'])}`);
    testMatch.same(second.body['pagination'], { limit: 1, offset: 0, more: false });
    // The last page has no token.
    const last = await call('GET', '?limit=1&offset=1');
    testMatch.same(last.body['pagination'], { limit: 1, offset: 1, total: 2 });
  });

  test('[entity-t942] the lookups page by offset and answer no page token', async () => {
    const reply = await call('GET', '/lookups?limit=1');
    assert.equal(reply.status, 200);
    testMatch.same(reply.body['pagination'], { limit: 1, offset: 0, total: 2 });
  });

  test('[entity-t465] filters by the body and refuses fields that are not filterable', async () => {
    const reply = await call('POST', '/filter?limit=10', {
      where: [{ name: 'name', op: 'eq', values: ['Bike'] }],
      orderBy: [{ name: 'name', direction: 'asc' }],
    });
    assert.equal(reply.status, 200);
    testMatch.same((reply.body['items'] as { code: string }[]).map((i) => i.code).sort(), [
      'B1',
      'B9',
    ]);
    const refused = await call('POST', '/filter', {
      where: [{ name: 'code', op: 'eq', values: ['B1'] }],
    });
    testMatch.like(refused, { status: 422, body: { name: 'leyyo.entity.FilterFieldError' } });
  });

  test('[entity-t819] a group in the body joins its conditions with OR', async () => {
    const reply = await call('POST', '/filter?limit=10', {
      where: [
        {
          or: [
            { name: 'name', op: 'eq', values: ['Bike'] },
            { name: 'name', op: 'eq', values: ['None'] },
          ],
        },
      ],
    });
    assert.equal(reply.status, 200);
    assert.equal((reply.body['items'] as unknown[]).length, 2);
    for (const where of [
      [{ or: [{ name: 'name', op: 'eq', values: ['Bike'] }] }],
      [{ or: [{ name: 'name', op: 'eq', values: ['Bike'] }, { or: [] }] }],
    ]) {
      // The shape of a group is the body's, refused as a wrong `op` is: 422 (the repository's own
      // checks of names and operators answer 400).
      const refused = await call('POST', '/filter', { where });
      assert.equal(refused.status, 422, JSON.stringify(where));
    }
  });

  test('[entity-t466] answers lookups: a page, by ids and one', async () => {
    const page = await call('GET', '/lookups');
    testMatch.same(
      (page.body['items'] as { name: string }[]).map((p) => p.name),
      ['Bike', 'Bike'],
    );
    const first = (page.body['items'] as { id: string }[])[0]?.id ?? '';
    const byIds = await call('POST', '/lookups', { ids: [first, 'nope'] });
    testMatch.like(byIds, {
      status: 200,
      body: { items: [{ id: first, name: 'Bike' }], pagination: {} },
    });
    testMatch.same((await call('GET', `/lookups/${first}`)).body, { id: first, name: 'Bike' });
  });

  test('[entity-t467] reports from a request or from YAML', async () => {
    const byRequest = await call('POST', '/report', {
      groupBy: ['name'],
      values: [{ as: 'count', fn: 'count' }],
    });
    testMatch.like(byRequest, {
      status: 200,
      body: { items: [{ name: 'Bike', count: 2 }], pagination: { total: 1 } },
    });
    const byYaml = await call('POST', '/report?limit=5', {
      yaml: 'select: [name, { count: count() }]\nwhere: [{ count: { gt: 5 } }]',
    });
    testMatch.like(byYaml, { status: 200, body: { items: [], pagination: { limit: 5 } } });
    const refused = await call('POST', '/report', { yaml: 'select: [code]' });
    testMatch.like(refused, { status: 422, body: { name: 'leyyo.entity.FilterFieldError' } });
  });

  test('[entity-t947] POST .../report?count=false answers more in place of total', async () => {
    const reply = await call('POST', '/report?count=false', {
      groupBy: ['name'],
      values: [{ as: 'count', fn: 'count' }],
    });
    assert.equal(reply.status, 200);
    testMatch.same(reply.body['pagination'], { limit: 20, offset: 0, more: false });
  });

  test('[entity-t468] one entity, its repository, contract and controller serve the whole API (site card entity-api)', async () => {
    // leyyo-sample-start: entity#3
    @Entity('velo.orders.Order')
    class Order {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      @Filterable()
      status!: string;
      @Field('leyyo.core.Integer')
      @Filterable()
      @Sortable()
      total!: number;
      @Field('leyyo.core.PlainText')
      note!: string;
    }

    class OrderRepo extends Repo {
      constructor() {
        super(Order, { collection: 'orders' });
      }
    }
    // leyyo-sample-end
    // leyyo-sample-start: entity#4
    @HttpApi('/orders')
    class OrderApi extends EntityApi(Order) {}

    @Controller()
    class OrderController extends EntityController(OrderApi, Order) {}
    // ?limit=500 → 100; filter by note → 422 FilterFieldError
    // leyyo-sample-end
    new OrderRepo();
    httpServer.mount({ controllers: [OrderController] });
    const orders = async (method: string, path: string, body?: unknown): Promise<Reply> => {
      const reply = await http.inject({
        method: method as 'GET',
        path: `/shop/orders${path}`,
        ...(body === undefined ? {} : { body }),
      });
      return { status: reply.status, body: (reply.body ?? {}) as Record<string, unknown> };
    };
    const created = await orders('POST', '', { status: 'placed', total: 2499, note: 'gift' });
    assert.equal(created.status, 201);
    const id = created.body['id'] as string;
    const other = await orders('POST', '', { status: 'paid', total: 649, note: 'call first' });
    assert.equal(other.status, 201);
    testMatch.like(await orders('GET', `/${id}`), { status: 200, body: { id, total: 2499 } });
    testMatch.like(await orders('PATCH', `/${id}?revision=1`, { status: 'paid' }), {
      status: 200,
      body: { status: 'paid' },
    });
    const page = await orders('GET', '?limit=500');
    testMatch.same(page.body['pagination'], { limit: 100, offset: 0, total: 2 });
    const filtered = await orders('POST', '/filter', {
      where: [{ name: 'total', op: 'gt', values: [1000] }],
      orderBy: [{ name: 'total', direction: 'desc' }],
    });
    testMatch.same(
      (filtered.body['items'] as { id: string }[]).map((o) => o.id),
      [id],
    );
    testMatch.like(
      await orders('POST', '/filter', { where: [{ name: 'note', op: 'eq', values: ['gift'] }] }),
      { status: 422, body: { name: 'leyyo.entity.FilterFieldError' } },
    );
    assert.equal((await orders('DELETE', `/${id}`)).status, 204);
    assert.equal((await orders('GET', `/${id}`)).status, 404);
  });
});

describe('refs', () => {
  let id: string;

  beforeAll(async () => {
    const created = await call('POST', '', { name: 'Desk', code: 'D1', country: { id: 'TR' } });
    id = created.body['id'] as string;
  });

  test('[entity-t469] answers the refs of the ids without paging', async () => {
    const reply = await call('POST', '/refs', { ids: [id, 'nope'] }, SERVICE);
    testMatch.same(reply, {
      status: 200,
      body: { items: [{ id, country: { id: 'TR' } }], pagination: {} },
    });
  });

  test('[entity-t470] answers one ref; a missing one is 404', async () => {
    const reply = await call('GET', `/refs/${id}`, undefined, SERVICE);
    testMatch.same(reply, { status: 200, body: { id, country: { id: 'TR' } } });
    testMatch.like(await call('GET', '/refs/nope', undefined, SERVICE), {
      status: 404,
      body: { name: 'leyyo.entity.RecordNotFoundError' },
    });
  });

  test('[entity-t471] answers the refs of the codes, each with its code, without paging', async () => {
    const reply = await call('POST', '/refs/find', { codes: ['nope', 'D1', 'D1'] }, SERVICE);
    testMatch.same(reply, {
      status: 200,
      body: { items: [{ id, code: 'D1', country: { id: 'TR' } }], pagination: {} },
    });
    assert.equal((await call('POST', '/refs/find', { ids: [id] }, SERVICE)).status, 422);
  });

  test('[entity-t867] answers the rollup values another service asks for, per owner id; a request a report refuses is 422', async () => {
    const reply = await call(
      'POST',
      '/rollups',
      { isolation: {}, via: 'country', fn: 'count', ids: ['TR', 'XX'] },
      SERVICE,
    );
    assert.equal(reply.status, 200);
    const items = reply.body['items'] as { id: string; value: unknown }[];
    testMatch.same(
      items.map((i) => i.id),
      ['TR'],
    );
    assert.ok(typeof items[0]?.value === 'number' && items[0].value >= 1);
    testMatch.same(reply.body['pagination'], {});
    // Not a relation, and a field no report may use.
    const refused = [
      { isolation: {}, via: 'name', fn: 'count', ids: ['TR'] },
      { isolation: {}, via: 'country', fn: 'sum', name: 'nope', ids: ['TR'] },
    ];
    for (const body of refused) {
      assert.equal((await call('POST', '/rollups', body, SERVICE)).status, 422);
    }
  });

  test('[entity-t472] are for services only: no token is 401, a user token 403', async () => {
    const routes: readonly (readonly [string, string, unknown])[] = [
      ['POST', '/refs', { ids: [id] }],
      ['POST', '/refs/find', { codes: ['D1'] }],
      ['GET', `/refs/${id}`, undefined],
      ['POST', '/rollups', { isolation: {}, via: 'country', fn: 'count', ids: ['TR'] }],
    ];
    for (const [method, path, body] of routes) {
      assert.equal((await call(method, path, body)).status, 401);
      testMatch.like(await call(method, path, body, USER), {
        status: 403,
        body: { name: 'leyyo.security.UserTokenDeniedError' },
      });
    }
  });

  test('[entity-t473] the other routes keep the security of the service', async () => {
    assert.equal((await call('GET', `/${id}`)).status, 200);
    assert.equal((await call('POST', '/lookups', { ids: [id] }, USER)).status, 200);
  });

  test('[entity-t474] a controller authenticated as a whole keeps the checks of the ref routes', () => {
    assert.doesNotThrow(() => {
      @Controller()
      @Authenticate()
      class SecuredController extends EntityController(ProductApi, Product) {}
      return SecuredController;
    });
  });
});

describe('repositories at start', () => {
  test('[entity-t640] a controller whose entity has no repository fails the start, not its first call', async () => {
    const started = testTool.lifecycle([EntityControllerHost]);
    await started.start();
    await started.stop();

    @Entity('test.http.Shelf', { mode: 'current' })
    class Shelf {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    @HttpApi('/shelves')
    class ShelfApi extends EntityApi(Shelf) {}
    @Controller()
    class ShelfController extends EntityController(ShelfApi, Shelf) {}
    assert.ok(ShelfController);
    const error = await testTool.rejectionOf(testTool.lifecycle([EntityControllerHost]).start());
    testMatch.like(error, { code: 'leyyo.entity.no-repository' });
    repoOf(Shelf, { collection: 'shelves' });
    const again = testTool.lifecycle([EntityControllerHost]);
    await again.start();
    await again.stop();
  });

  test('[entity-t643] a repository made in an @OnReady hook counts; a controller without one still fails the start', async () => {
    @Entity('test.http.Rack', { mode: 'current' })
    class Rack {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    @HttpApi('/racks')
    class RackApi extends EntityApi(Rack) {}
    @Controller()
    class RackController extends EntityController(RackApi, Rack) {}
    assert.ok(RackController);
    // The application makes the repository in its own ready hook, listed after the check: an
    // @OnReady check would have run before it and failed.
    @Injectable()
    class RackRepos {
      @OnReady()
      make(): void {
        if (!repositories.list().some((r) => r.definition.fqn === 'test.http.Rack')) {
          repoOf(Rack, { collection: 'racks' });
        }
      }
    }
    const started = testTool.lifecycle([EntityControllerHost, RackRepos]);
    await started.start();
    await started.stop();

    @Entity('test.http.Bin', { mode: 'current' })
    class Bin {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    @HttpApi('/bins')
    class BinApi extends EntityApi(Bin) {}
    @Controller()
    class BinController extends EntityController(BinApi, Bin) {}
    assert.ok(BinController);
    const error = await testTool.rejectionOf(
      testTool.lifecycle([EntityControllerHost, RackRepos]).start(),
    );
    testMatch.like(error, { code: 'leyyo.entity.no-repository' });
    repoOf(Bin, { collection: 'bins' });
  });
});

describe('route subsets', () => {
  @HttpApi('/products')
  class ReadOnlyProductApi extends EntityApi(Product, {
    except: ['create', 'replace', 'patch', 'remove', 'clone'],
  }) {}

  test('[entity-t475] routes serves only the routes named', () => {
    testMatch.same(
      routesOf(CountryApi).map((r) => `${r.method} ${r.path}`),
      [
        'GET /countries/lookups',
        'POST /countries/lookups',
        'GET /countries/lookups/:id',
        'GET /countries',
        'GET /countries/:id',
      ],
    );
  });

  test('[entity-t476] except serves every route but the ones named', () => {
    testMatch.same(
      routesOf(ReadOnlyProductApi).map((r) => r.member),
      [
        'lookups',
        'lookupsOf',
        'lookup',
        'refsOf',
        'refsByCode',
        'ref',
        'rollupsOf',
        'filter',
        'report',
        'list',
        'one',
        'raw',
      ],
    );
  });

  test('[entity-t477] a controller of a subset serves only its routes; the others are 405 or 404', async () => {
    const one = await http.inject({ method: 'GET', path: '/shop/countries/TR' });
    assert.equal(one.status, 200);
    testMatch.like(one.body, { id: 'TR', name: 'Türkiye' });
    const create = await http.inject({
      method: 'POST',
      path: '/shop/countries',
      body: { id: 'DE', name: 'Germany' },
    });
    // A path served for another method answers 405 with `Allow` (RFC 9110 15.5.6); a path
    // without any route of the subset answers 404.
    assert.equal(create.status, 405);
    assert.equal((await http.inject({ method: 'DELETE', path: '/shop/countries/TR' })).status, 405);
    const clone = await http.inject({ method: 'POST', path: '/shop/countries/TR/clone', body: {} });
    assert.equal(clone.status, 404);
  });

  test('[entity-t478] unknown routes, or routes and except together, are a developer error', () => {
    assert.equal(
      testTool.codeOf(() => EntityApi(Country, { routes: ['list', 'search' as 'list'] })),
      'leyyo.entity.http.invalid-routes',
    );
    assert.equal(
      testTool.codeOf(() => EntityApi(Country, { routes: ['list'], except: ['one'] })),
      'leyyo.entity.http.invalid-routes',
    );
  });
});

describe('input from callers', () => {
  test('[entity-t479] lookups by ids are read with the query filter, like one lookup', async () => {
    const page = await call('GET', '/lookups');
    const ids = (page.body['items'] as { id: string }[]).map((p) => p.id);
    const [first] = ids;
    queryFilters.use((q) =>
      q.use === 'read' ? [{ path: 'id', op: 'eq', values: [first ?? ''] }] : undefined,
    );
    try {
      const byIds = await call('POST', '/lookups', { ids });
      testMatch.same(
        (byIds.body['items'] as { id: string }[]).map((p) => p.id),
        [first],
      );
    } finally {
      queryFilters.$testReset();
    }
  });

  test('[entity-t480] more than 1000 ids or codes are refused with 4xx', async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => `x${String(i)}`);
    for (const [path, body] of [
      ['/lookups', { ids }],
      ['/refs', { ids }],
      ['/refs/find', { codes: ids }],
    ] as const) {
      const reply = await call('POST', path, body, SERVICE);
      assert.ok(reply.status >= 400, path);
      assert.ok(reply.status < 500, path);
    }
    assert.equal((await call('POST', '/lookups', { ids: ids.slice(0, 1000) })).status, 200);
  });

  test('[entity-t481] a filter or a report of the wrong shape is 4xx, never 500', async () => {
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
      assert.ok(reply.status >= 400, JSON.stringify(body));
      assert.ok(reply.status < 500, JSON.stringify(body));
    }
  });

  test('[entity-t482] an id no record can have is 404', async () => {
    assert.equal((await call('GET', '/a::b')).status, 404);
    assert.equal((await call('GET', '/lookups/a::b')).status, 404);
  });
});

describe('relations to another service', () => {
  test('[entity-t483] views fill relations by id from a local repository and a @Remote, one read per target (site card relations)', async () => {
    @Entity('velo.catalog.BikeModel', { mode: 'current' })
    class BikeModel {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      name!: string;
    }

    @HttpApi('/bike-models')
    class BikeModelApi extends EntityApi(BikeModel) {}

    @Remote({ baseUrl: () => 'https://gw/catalog-service', timeoutMs: 1000 })
    class BikeModelRemote extends BikeModelApi {}

    @Entity('velo.branches.Branch', { mode: 'current' })
    class Branch {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      name!: string;
    }

    // The models of the catalog service, by id; a test takes one away.
    const catalog = new Map([
      ['corvelli-rondine', 'Rondine'],
      ['corvelli-gheppio', 'Gheppio'],
    ]);
    const fake = FakeHttpClientProvider.create().attach();
    fake.answer = (request) => {
      const { ids } = JSON.parse(FakeHttpClientProvider.textOf(request)) as { ids: string[] };
      const known = ids.filter((i) => catalog.has(i));
      const items = request.url.endsWith('/lookups')
        ? known.map((i) => ({ id: i, name: catalog.get(i) }))
        : known.map((i) => ({ id: i }));
      return FakeHttpClientProvider.reply(200, { items, pagination: {} });
    };
    const branches = repoOf(Branch, { collection: 'branches', ids: 'given' });
    await branches.insert({ id: 'velo-istanbul', name: 'Velo Kadıköy' });
    try {
      // leyyo-sample-start: entity#1
      @Entity('velo.orders.OrderLine', { mode: 'current' })
      class OrderLine {
        @Field('object')
        @Relation(() => BikeModel)
        model!: { id: string };
        @Field('object')
        @Relation(() => Branch)
        branch!: { id: string };
        @Field('leyyo.core.Integer')
        quantity!: number;
      }

      // main.ts, once: the catalog's own entity, through its @Remote
      lookupSources.remote(BikeModel, container.get(BikeModelRemote));
      // leyyo-sample-end
      const lines = repoOf(OrderLine, { collection: 'order_lines' });
      const docs = [
        await lines.insert({
          model: { id: 'corvelli-rondine' },
          branch: { id: 'velo-istanbul' },
          quantity: 2,
        }),
        await lines.insert({
          model: { id: 'corvelli-rondine' },
          branch: { id: 'velo-istanbul' },
          quantity: 1,
        }),
        await lines.insert({
          model: { id: 'corvelli-gheppio' },
          branch: { id: 'velo-istanbul' },
          quantity: 1,
        }),
      ];
      // Only the ids are stored.
      testMatch.same(docs[0]?.['model'], { id: 'corvelli-rondine' });
      testMatch.same(docs[0]?.['branch'], { id: 'velo-istanbul' });
      catalog.delete('corvelli-gheppio');
      fake.sent.length = 0;
      // leyyo-sample-start: entity#2
      const views = await lines.views(docs);
      // [{ model: { id: 'corvelli-rondine', name: 'Rondine' },
      //    branch: { id: 'velo-istanbul', name: 'Velo Kadıköy' }, quantity: 2 }, ...]
      // a model that is gone: { id: 'corvelli-gheppio', name: '?corvelli-gheppio' }
      // leyyo-sample-end
      testMatch.like(views, [
        {
          model: { id: 'corvelli-rondine', name: 'Rondine' },
          branch: { id: 'velo-istanbul', name: 'Velo Kadıköy' },
          quantity: 2,
        },
        { model: { id: 'corvelli-rondine', name: 'Rondine' }, quantity: 1 },
        { model: { id: 'corvelli-gheppio', name: '?corvelli-gheppio' }, quantity: 1 },
      ]);
      // One call of the lookup route for every model of the list.
      testMatch.same(
        fake.sent.map((r) => [r.method, r.url]),
        [['POST', 'https://gw/catalog-service/bike-models/lookups']],
      );
    } finally {
      lookupSources.$testReset();
      provider.$testClear('http-client');
    }
  });
});
