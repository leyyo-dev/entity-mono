import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { AUTH_CLAIMS, CALL_REQUEST, Field, Fqn, provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { HttpApi, routesOf } from '@leyyo/common-http';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { Entity, entityContext, Repo, repositories, type EntityDocument } from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { uuidTool } from '@leyyo/util-uuid';
import { EntityApi, EntityController, type RevisionInput } from '@leyyo/entity-http';
import { Authenticate, CanClear, PlainSecurityProvider } from '@leyyo/security';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

// The PATCH route of an entity takes a JSON Merge Patch (RFC 7396) with
// `Content-Type: application/merge-patch+json` and keeps `application/json` as it was (entity-37).

/** The opening hours of a shop: every field optional, so a part of it passes its type. */
@Fqn('test.merge.Hours')
class Hours {
  @Field('leyyo.core.PlainText | undefined')
  open?: string;
  @Field('leyyo.core.PlainText | undefined')
  close?: string;
}

/** The address of a shop: both fields required, so only a merge patch may name one of them. */
@Fqn('test.merge.Address')
class Address {
  @Field('leyyo.core.PlainText')
  street!: string;
  @Field('leyyo.core.PlainText')
  city!: string;
}

@Entity('test.merge.Shop', { mode: 'current' })
class Shop {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  note?: string;
  @Field('leyyo.core.PlainText | null')
  memo!: string | null;
  @Field('test.merge.Hours | undefined')
  hours?: Hours;
  @Field('test.merge.Address | undefined')
  address?: Address;
  @Field('Record<string, string | null> | undefined')
  labels?: Record<string, string | null>;
  @Field('object | undefined')
  extra?: object;
  @Field('string[] | undefined')
  tags?: string[];
  @Field('leyyo.core.PlainText | undefined')
  @CanClear({ role: ['admin'] })
  owner?: string;
}

class ShopRepo extends Repo {
  constructor() {
    super(Shop, { collection: 'merge_shops', ids: 'given' });
  }
}

@HttpApi('/shops')
class ShopApi extends EntityApi(Shop) {}

@Controller()
@Authenticate()
class ShopController extends EntityController(ShopApi, Shop) {}

/** The same routes under a controller that overrides `patch` and calls it without the context. */
@HttpApi('/own-shops')
class OwnShopApi extends EntityApi(Shop) {}

@Controller()
@Authenticate()
class OwnShopController extends EntityController(OwnShopApi, Shop) {
  override patch(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
    return super.patch(input);
  }
}

const MERGE = 'application/merge-patch+json';
let http: MemoryHttpProvider;
let shops: ShopRepo;

interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | readonly string[]>>;
  readonly body: Record<string, unknown>;
}

async function send(
  method: string,
  path: string,
  contentType: string | undefined,
  body?: unknown,
  extra: Record<string, string> = {},
  base = '/shops',
): Promise<Reply> {
  return sendTo(base, method, path, contentType, body, extra);
}

async function sendTo(
  base: string,
  method: string,
  path: string,
  contentType: string | undefined,
  body?: unknown,
  extra: Record<string, string> = {},
): Promise<Reply> {
  const reply = await http.inject({
    method: method as 'GET',
    path: `${base}${path}`,
    headers: {
      Authorization: `Bearer ${JSON.stringify({ sub: 'u1' })}`,
      ...(contentType === undefined ? {} : { 'Content-Type': contentType }),
      ...extra,
    },
    ...(body === undefined ? {} : { body }),
  });
  return {
    status: reply.status,
    headers: reply.headers,
    body: (reply.body ?? {}) as Record<string, unknown>,
  };
}

/** A fresh shop with every field filled. */
async function shopOf(id: string): Promise<void> {
  await shops.insert({
    id,
    name: 'Velo',
    note: 'n',
    memo: 'm',
    hours: { open: '09', close: '18' },
    address: { street: 'Rue 1', city: 'Paris' },
    labels: { a: '1', b: '2' },
    extra: { x: { y: 1, z: 2 } },
    tags: ['a', 'b'],
    owner: 'u9',
  });
}

beforeAll(async () => {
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
  shops = new ShopRepo();
  http = MemoryHttpProvider.create().http({}).attach();
  httpServer.mount({ controllers: [ShopController, OwnShopController] });
});

afterAll(() => {
  provider.$testClear('security');
  httpServer.$testReset();
  provider.$testClear('http-server');
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('merge patch', () => {
  test('[entity-t886] a null of a merge patch clears its field by its type; application/json keeps its old way', async () => {
    await shopOf('s1');
    const merged = await send('PATCH', '/s1', MERGE, { note: null, memo: null, name: 'Velo 2' });
    assert.equal(merged.status, 200);
    // Optional: removed. Nullable only: stored as null.
    assert.equal('note' in merged.body, false);
    assert.equal(merged.body['memo'], null);
    assert.equal(merged.body['name'], 'Velo 2');
    assert.equal('note' in (await shops.get('s1')), false);
    // Required: refused with the field's path, nothing written.
    const required = await send('PATCH', '/s1', `${MERGE}; charset=utf-8`, { name: null });
    assert.equal(required.status, 422);
    testMatch.like(required.body, {
      name: 'leyyo.core.ValidationError',
      items: [{ name: 'leyyo.core.TypeMismatchError', params: { path: '$.name' } }],
    });
    assert.equal((await shops.get('s1'))['name'], 'Velo 2');

    // application/json: the input type drops a null of a type without `| null`; a nullable takes it.
    await shopOf('s2');
    const plain = await send('PATCH', '/s2', 'application/json', { note: null, memo: null });
    assert.equal(plain.status, 200);
    assert.equal(plain.body['note'], 'n');
    assert.equal(plain.body['memo'], null);
    // No body type (a client of an older contract): application/json.
    assert.equal((await send('PATCH', '/s2', undefined, { name: 'X' })).body['name'], 'X');
  });

  test('[entity-t887] objects of a merge patch merge into the stored ones, arrays replace', async () => {
    await shopOf('s3');
    const merged = await send('PATCH', '/s3', MERGE, {
      hours: { close: null, open: '10' },
      labels: { a: null, c: '3' },
      extra: { x: { y: null, w: 3 } },
      tags: ['c'],
    });
    assert.equal(merged.status, 200);
    testMatch.same(merged.body['hours'], { open: '10' });
    testMatch.same(merged.body['labels'], { b: '2', c: '3' });
    testMatch.same(merged.body['extra'], { x: { z: 2, w: 3 } });
    testMatch.same(merged.body['tags'], ['c']);
    // The same body as application/json replaces each field whole.
    await shopOf('s4');
    const plain = await send('PATCH', '/s4', 'application/json', {
      hours: { open: '10' },
      extra: { x: { w: 3 } },
    });
    testMatch.same(plain.body['hours'], { open: '10' });
    testMatch.same(plain.body['extra'], { x: { w: 3 } });
  });

  test('[entity-t898] a merge patch names one member of a nested class whose members are required; the merged record is checked', async () => {
    await shopOf('s7');
    const merged = await send('PATCH', '/s7', MERGE, { address: { city: 'Lyon' } });
    assert.equal(merged.status, 200);
    testMatch.same(merged.body['address'], { street: 'Rue 1', city: 'Lyon' });
    // Clearing a required member leaves a record its type refuses: 422, nothing written.
    const cleared = await send('PATCH', '/s7', MERGE, { address: { street: null } });
    assert.equal(cleared.status, 422);
    testMatch.same((await shops.get('s7'))['address'], { street: 'Rue 1', city: 'Lyon' });
    // application/json replaces the address whole, so a part of it is refused.
    const plain = await send('PATCH', '/s7', 'application/json', { address: { city: 'Nice' } });
    assert.equal(plain.status, 422);
  });

  test('[entity-t888] another body type is 415 with Accept-Patch, before the input is read', async () => {
    await shopOf('s5');
    for (const [type, body] of [
      ['application/xml', '<name>X</name>'],
      ['text/plain', 'X'],
      ['application/x-www-form-urlencoded', 'name=X'],
    ] as const) {
      const reply = await send('PATCH', '/s5', type, body);
      assert.equal(reply.status, 415, type);
      testMatch.like(reply.body, {
        name: 'leyyo.entity.http.PatchMediaTypeError',
        params: { mediaType: type },
      });
      assert.equal(
        reply.headers['Accept-Patch'],
        'application/merge-patch+json, application/json-patch+json, application/json',
      );
    }
    assert.equal((await shops.get('s5'))['name'], 'Velo');
  });

  test('[entity-t889] a merge patch passes the field rules and the revision of the call', async () => {
    await shopOf('s6');
    // `@CanClear({ role: ['admin'] })`: the caller may not clear the owner (security, 403).
    const denied = await send('PATCH', '/s6', MERGE, { owner: null });
    assert.equal(denied.status, 403);
    testMatch.like(denied.body, { name: 'leyyo.security.FieldAccessDeniedError' });
    assert.equal((await shops.get('s6'))['owner'], 'u9');
    // `If-Match` holds as for application/json.
    const stale = await send('PATCH', '/s6', MERGE, { note: null }, { 'If-Match': '"rev-9"' });
    assert.equal(stale.status, 412);
    const fresh = await send('PATCH', '/s6', MERGE, { note: null }, { 'If-Match': '"rev-1"' });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers['ETag'], '"rev-2"');
    // A controller that overrides patch and calls it without its context still merges and checks.
    const own = await sendTo('/own-shops', 'PATCH', '/s6', MERGE, { hours: { open: null } });
    assert.equal(own.status, 200);
    testMatch.same(own.body['hours'], { close: '18' });
    assert.equal((await sendTo('/own-shops', 'PATCH', '/s6', 'text/plain', 'X')).status, 415);
  });

  test('[entity-t890] the API document of PATCH names both media types', () => {
    const route = routesOf(ShopApi, '/shops').find((r) => r.member === 'patch');
    testMatch.like(route?.doc, {
      bodyMediaTypes: ['application/merge-patch+json', 'application/json'],
    });
    assert.match(route?.doc?.description ?? '', /RFC 7396/);
  });
});

describe('reserved ids', () => {
  test('[entity-t896] a client that creates a record with a reserved UUID is refused; reading one is fine', async () => {
    const system = uuidTool.reserved(1);
    const refused = await send('POST', '', 'application/json', {
      id: system,
      name: 'X',
      memo: null,
    });
    assert.equal(refused.status, 403);
    testMatch.like(refused.body, {
      name: 'leyyo.entity.ReservedIdError',
      params: { entity: 'test.merge.Shop', id: system },
    });
    // A seed made it (the scope of @leyyo/migrate, read by its shape); a client reads it.
    const key = Symbol.for('@leyyo/migrate/seed-scope');
    Reflect.set(globalThis, key, { isActive: true });
    try {
      await shops.insert({ id: system, name: 'System', memo: null });
    } finally {
      Reflect.deleteProperty(globalThis, key);
    }
    const read = await send('GET', `/${system}`, undefined);
    assert.equal(read.status, 200);
    assert.equal(read.body['name'], 'System');
  });
});
