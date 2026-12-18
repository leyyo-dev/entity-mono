import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  AUTH_CLAIMS,
  CALL_REQUEST,
  defineCheck,
  defineInterceptor,
  Field,
  ForbiddenError,
  Fqn,
  provider,
  settings,
  type HandlerContext,
} from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { HttpApi, routesOf } from '@leyyo/common-http';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { Entity, entityContext, Repo, repositories, type EntityDocument } from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { EntityApi, EntityController, PatchSettings, type RevisionInput } from '@leyyo/entity-http';
import { Authenticate, CanClear, PlainSecurityProvider } from '@leyyo/security';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

// The PATCH route of an entity takes a JSON Patch (RFC 6902) with
// `Content-Type: application/json-patch+json` (entity-37).

/** The opening hours of a shop: every field optional, so a part of it passes its type. */
@Fqn('test.jpatch.Hours')
class Hours {
  @Field('leyyo.core.PlainText | undefined')
  open?: string;
  @Field('leyyo.core.PlainText | undefined')
  close?: string;
}

/** The address of a shop: both fields required, so only a merge patch may name one of them. */
@Fqn('test.jpatch.Address')
class Address {
  @Field('leyyo.core.PlainText')
  street!: string;
  @Field('leyyo.core.PlainText')
  city!: string;
}

@Entity('test.jpatch.Shop', { mode: 'current' })
class Shop {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  note?: string;
  @Field('leyyo.core.PlainText | null')
  memo!: string | null;
  @Field('test.jpatch.Hours | undefined')
  hours?: Hours;
  @Field('test.jpatch.Address | undefined')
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
    super(Shop, { collection: 'json_patch_shops', ids: 'given' });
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

/** What the interceptor of the checked route saw: the class name of each input. */
const seen: string[] = [];

/** An input-stage check of the checked route: no operation on `/name`. */
const notNameDef = defineCheck({
  fqn: 'test.jpatch.NotName',
  contexts: ['http'],
  stage: 'input',
  failure: ForbiddenError,
  callback: (ctx: HandlerContext): boolean => {
    const operations = (ctx.input as { operations?: unknown } | undefined)?.operations;
    return (
      !Array.isArray(operations) ||
      operations.every((o) => (o as { path?: unknown }).path !== '/name')
    );
  },
});
const NotName = notNameDef.factory(() => notNameDef.decorate(undefined));

/** A handler-scope interceptor of the checked route: records the class of the input. */
const recordInputDef = defineInterceptor({
  fqn: 'test.jpatch.RecordInput',
  contexts: ['http'],
  callback: (ctx: HandlerContext, _options: undefined, call: () => Promise<unknown>) => {
    seen.push((ctx.input as object).constructor.name);
    return call();
  },
});
const RecordInput = recordInputDef.factory(() => recordInputDef.decorate(undefined));

/** The same routes with an input-stage check and an interceptor on `patch`. */
@HttpApi('/checked-shops')
class CheckedShopApi extends EntityApi(Shop) {}

@Controller()
@Authenticate()
class CheckedShopController extends EntityController(CheckedShopApi, Shop) {
  @NotName()
  @RecordInput()
  override patch(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
    return super.patch(input);
  }
}

const JSON_PATCH = 'application/json-patch+json';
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
  httpServer.mount({ controllers: [ShopController, OwnShopController, CheckedShopController] });
});

afterAll(() => {
  provider.$testClear('security');
  httpServer.$testReset();
  provider.$testClear('http-server');
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('JSON Patch', () => {
  test('[entity-t922] the operations of a JSON Patch run in order on the record; a removed field is cleared by its type', async () => {
    await shopOf('j1');
    const reply = await send('PATCH', '/j1', JSON_PATCH, [
      { op: 'test', path: '/name', value: 'Velo' },
      { op: 'replace', path: '/name', value: 'Velo 2' },
      { op: 'remove', path: '/note' },
      { op: 'remove', path: '/memo' },
      { op: 'remove', path: '/hours/close' },
      { op: 'add', path: '/labels/c~1d', value: '3' },
      { op: 'move', from: '/tags/0', path: '/tags/-' },
      { op: 'copy', from: '/address/city', path: '/extra/city' },
    ]);
    assert.equal(reply.status, 200);
    assert.equal(reply.body['name'], 'Velo 2');
    assert.equal('note' in reply.body, false);
    assert.equal(reply.body['memo'], null);
    testMatch.same(reply.body['hours'], { open: '09' });
    testMatch.same(reply.body['labels'], { a: '1', b: '2', 'c/d': '3' });
    testMatch.same(reply.body['tags'], ['b', 'a']);
    testMatch.same(reply.body['extra'], { x: { y: 1, z: 2 }, city: 'Paris' });
    assert.equal(reply.headers['ETag'], '"rev-2"');
    testMatch.same((await shops.get('j1'))['tags'], ['b', 'a']);
    // A media type parameter changes nothing.
    const plain = await send('PATCH', '/j1', `${JSON_PATCH}; charset=utf-8`, [
      { op: 'replace', path: '/name', value: 'Velo 3' },
    ]);
    assert.equal(plain.body['name'], 'Velo 3');
  });

  test('[entity-t923] a malformed patch is 400, a missing location 422, a failing test 409, a system field 400; nothing is written', async () => {
    await shopOf('j2');
    const cases: readonly (readonly [unknown, number, string, Record<string, unknown>])[] = [
      [{ op: 'add' }, 400, 'leyyo.entity.JsonPatchMalformedError', { at: '$' }],
      [
        [{ op: 'merge', path: '/name' }],
        400,
        'leyyo.entity.JsonPatchMalformedError',
        { at: '$[0].op' },
      ],
      [
        [{ op: 'add', path: '/__proto__/polluted', value: 1 }],
        400,
        'leyyo.entity.JsonPatchMalformedError',
        { at: '$[0].path' },
      ],
      [
        [
          { op: 'replace', path: '/name', value: 'X' },
          { op: 'remove', path: '/hours/none' },
        ],
        422,
        'leyyo.entity.JsonPatchTargetMissingError',
        { index: 1, path: '/hours/none' },
      ],
      [
        [
          { op: 'replace', path: '/name', value: 'X' },
          { op: 'test', path: '/owner', value: 'u1' },
        ],
        409,
        'leyyo.entity.JsonPatchTestFailedError',
        { index: 1, path: '/owner' },
      ],
      [
        [{ op: 'replace', path: '/createdAt', value: '2020-01-01T00:00:00.000Z' }],
        400,
        'leyyo.entity.FieldNotWritableError',
        { fields: ['createdAt'] },
      ],
      [[{ op: 'remove', path: '/name' }], 422, 'leyyo.core.ValidationError', {}],
    ];
    for (const [body, status, name, params] of cases) {
      const reply = await send('PATCH', '/j2', JSON_PATCH, body);
      assert.equal(reply.status, status, name);
      testMatch.like(reply.body, { name, params });
    }
    assert.equal(Reflect.get(Object.prototype, 'polluted'), undefined);
    const stored = await shops.get('j2');
    assert.equal(stored['name'], 'Velo');
    assert.equal(stored._revision, 1);
  });

  test('[entity-t924] a JSON Patch passes the security of the route, the field rules and the revision of the call', async () => {
    await shopOf('j3');
    // No token: the security of the route answers first.
    const anonymous = await http.inject({
      method: 'PATCH',
      path: '/shops/j3',
      headers: { 'Content-Type': JSON_PATCH },
      body: [{ op: 'replace', path: '/name', value: 'X' }],
    });
    assert.equal(anonymous.status, 401);
    // `@CanClear({ role: ['admin'] })`: the caller may not remove the owner (403).
    const denied = await send('PATCH', '/j3', JSON_PATCH, [{ op: 'remove', path: '/owner' }]);
    assert.equal(denied.status, 403);
    testMatch.like(denied.body, { name: 'leyyo.security.FieldAccessDeniedError' });
    assert.equal((await shops.get('j3'))['owner'], 'u9');
    const ops = [{ op: 'replace', path: '/name', value: 'X' }];
    assert.equal(
      (await send('PATCH', '/j3', JSON_PATCH, ops, { 'If-Match': '"rev-9"' })).status,
      412,
    );
    assert.equal((await send('PATCH', '/j3?revision=7', JSON_PATCH, ops)).status, 409);
    const fresh = await send('PATCH', '/j3?revision=1', JSON_PATCH, ops, { 'If-Match': '"rev-1"' });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers['ETag'], '"rev-2"');
    // A controller that overrides patch and calls it without its context still applies it.
    const own = await sendTo('/own-shops', 'PATCH', '/j3', JSON_PATCH, [
      { op: 'remove', path: '/hours/open' },
    ]);
    assert.equal(own.status, 200);
    testMatch.same(own.body['hours'], { close: '18' });
  });

  test('[entity-t971] a JSON Patch goes through the input-stage checks and the interceptors of the route with its own input type', async () => {
    await shopOf('j9');
    seen.length = 0;
    const refused = await sendTo('/checked-shops', 'PATCH', '/j9', JSON_PATCH, [
      { op: 'replace', path: '/name', value: 'X' },
    ]);
    assert.equal(refused.status, 403);
    assert.equal((await shops.get('j9'))['name'], 'Velo');
    const taken = await sendTo('/checked-shops', 'PATCH', '/j9?revision=1', JSON_PATCH, [
      { op: 'replace', path: '/note', value: 'x' },
    ]);
    assert.equal(taken.status, 200);
    assert.equal(taken.body['note'], 'x');
    const merged = await sendTo('/checked-shops', 'PATCH', '/j9', 'application/merge-patch+json', {
      memo: 'y',
    });
    assert.equal(merged.status, 200);
    testMatch.same(seen, ['JsonPatchInputDto', 'Change']);
  });

  test('[entity-t925] a JSON Patch longer than PatchSettings.maxOperations is 413 before it is read', async () => {
    await shopOf('j4');
    settings.$testSet(PatchSettings, { maxOperations: 2 });
    try {
      const long = await send('PATCH', '/j4', JSON_PATCH, [
        { op: 'test', path: '/name', value: 'Velo' },
        { op: 'test', path: '/name', value: 'Velo' },
        { op: 'bad' },
      ]);
      assert.equal(long.status, 413);
      testMatch.like(long.body, {
        name: 'leyyo.entity.http.JsonPatchTooLongError',
        params: { count: 3, max: 2 },
      });
      const short = await send('PATCH', '/j4', JSON_PATCH, [
        { op: 'replace', path: '/name', value: 'X' },
      ]);
      assert.equal(short.status, 200);
    } finally {
      settings.$testSet(PatchSettings, { maxOperations: 100 });
    }
    assert.equal(settings.get(PatchSettings).maxOperations, 100);
  });

  test('[entity-t926] Accept-Patch names the three media types', async () => {
    await shopOf('j5');
    const reply = await send('PATCH', '/j5', 'text/plain', 'X');
    assert.equal(reply.status, 415);
    assert.equal(
      reply.headers['Accept-Patch'],
      'application/merge-patch+json, application/json-patch+json, application/json',
    );
    const route = routesOf(ShopApi, '/shops').find((r) => r.member === 'patch');
    assert.match(route?.doc?.description ?? '', /RFC 6902/);
  });
});
