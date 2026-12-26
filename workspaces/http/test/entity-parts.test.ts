import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { AUTH_CLAIMS, CALL_REQUEST, Field, provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { HttpApi } from '@leyyo/common-http';
import {
  Derived,
  Entity,
  entityContext,
  EntityPart,
  Filterable,
  Relation,
  repositories,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { EntityApi, EntityController } from '@leyyo/entity-http';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { Authenticate, PlainSecurityProvider } from '@leyyo/security';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

// The routes of an entity with a part of another package (`@EntityPart`), declared before the api.

@Entity('test.parts.http.Rating', { mode: 'current' })
class Rating {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.parts.http.Item', { mode: 'current' })
class Item {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@EntityPart('test.parts.http.DoorEng', { of: Item, at: 'extensions.doorEng.data' })
export class DoorEng {
  @Field('leyyo.core.Integer')
  @Filterable()
  widthCm!: number;
  @Field('object | undefined')
  @Relation(() => Rating)
  rating?: unknown;
  @Field('leyyo.core.Integer | undefined')
  @Derived((d) => (d['widthCm'] as number) * 10, { from: ['widthCm'], when: 'read' })
  widthMm?: number;
}

@HttpApi('/items')
class ItemApi extends EntityApi(Item) {}

@Controller()
@Authenticate()
class ItemController extends EntityController(ItemApi, Item) {}

let http: MemoryHttpProvider;

async function send(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const reply = await http.inject({
    method: method as 'GET',
    path: `/items${path}`,
    headers: { Authorization: `Bearer ${JSON.stringify({ sub: 'u1' })}` },
    ...(body === undefined ? {} : { body }),
  });
  return { status: reply.status, body: (reply.body ?? {}) as Record<string, unknown> };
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
  await repoOf(Rating, { collection: 'ratings', ids: 'given' }).insert({ id: 'r1', name: 'EI60' });
  repoOf(Item, { collection: 'items', ids: 'given' });
  http = MemoryHttpProvider.create().http({}).attach();
  httpServer.mount({ controllers: [ItemController] });
});

afterAll(() => {
  provider.$testClear('security');
  httpServer.$testReset();
  provider.$testClear('http-server');
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('the routes of an entity with parts', () => {
  test('[entity-t1187] take, check, filter and answer the fields of a part', async () => {
    const door = (data: unknown): unknown => ({ doorEng: { schema: '1.0.0', data } });
    const made = await send('POST', '', {
      id: 'i1',
      name: 'Door',
      extensions: door({ widthCm: 90, rating: { id: 'r1' } }),
    });
    assert.equal(made.status, 201);
    const extensions = {
      doorEng: {
        schema: '1.0.0',
        data: { widthCm: 90, rating: { id: 'r1', name: 'EI60' }, widthMm: 900 },
      },
    };
    testMatch.same((await send('GET', '/i1')).body['extensions'], extensions);
    // Its own types hold in a body, and a part may be missing.
    const wrong = await send('POST', '', {
      id: 'i2',
      name: 'x',
      extensions: door({ widthCm: 'w' }),
    });
    assert.equal(wrong.status, 422);
    assert.equal((await send('POST', '', { id: 'i3', name: 'Plain' })).status, 201);
    // An update that names another key of the way leaves the part.
    const other = await send('PATCH', '/i1', { extensions: { other: { on: true } } });
    testMatch.same(other.body['extensions'], { ...extensions, other: { on: true } });
    const found = await send('POST', '/filter', {
      where: [{ name: 'extensions.doorEng.data.widthCm', op: 'gte', values: [80] }],
    });
    assert.equal(found.status, 200);
    testMatch.same(
      (found.body['items'] as { id: string }[]).map((i) => i.id),
      ['i1'],
    );
  });
});
