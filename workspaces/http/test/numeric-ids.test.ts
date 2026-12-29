import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { HttpApi, Query } from '@leyyo/common-http';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { Entity, entityContext, Filterable, Relation, Repo, repositories } from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { EntityApi, EntityController, LookupQuery } from '@leyyo/entity-http';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

// A path and a query carry an id as a text; the ids of a counter are stored as numbers.

@Entity('test.numbers.Depot', { mode: 'current' })
class Depot {
  @Field('number')
  id!: number;
  @Field('leyyo.core.PlainText')
  name!: string;
}

/** A tree whose ids are numbers. */
@Entity('test.numbers.Shelf', { mode: 'current' })
class Shelf {
  @Field('number')
  id!: number;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('object | undefined')
  @Filterable()
  @Relation(() => Depot)
  depot?: { id: number };
  @Field('object | undefined')
  @Filterable()
  @Relation(() => Shelf, { role: 'parent' })
  parent?: { id: number };
}

class ShelfLookupOptions extends LookupQuery {
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  depot?: string;
}

class DepotRepo extends Repo {
  constructor() {
    super(Depot, { collection: 'depots', ids: 'counter' });
  }
}

class ShelfRepo extends Repo {
  constructor() {
    super(Shelf, { collection: 'shelves', ids: 'counter' });
  }
}

@HttpApi('/shelves')
class ShelfApi extends EntityApi(Shelf, { lookupOptions: ShelfLookupOptions }) {}

@Controller()
class ShelfController extends EntityController(ShelfApi, Shelf) {}

let http: MemoryHttpProvider;
let shelves: Repo;

interface Reply {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

async function call(
  method: 'GET' | 'PATCH' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
): Promise<Reply> {
  const reply = await http.inject({
    method,
    path: `/shop/shelves${path}`,
    ...(body === undefined ? {} : { body }),
  });
  return { status: reply.status, body: (reply.body ?? {}) as Record<string, unknown> };
}

/** The names of a list answer, sorted, and the total of its paging. */
function read(reply: Reply): { status: number; names: unknown[]; total: unknown } {
  const items = (reply.body['items'] ?? []) as Record<string, unknown>[];
  return {
    status: reply.status,
    names: items.map((i) => i['name']).sort(),
    total: (reply.body['pagination'] as { total?: unknown } | undefined)?.total,
  };
}

const EMPTY = { status: 200, names: [], total: 0 };

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1' });
  const depots = new DepotRepo();
  shelves = new ShelfRepo();
  const north = await depots.insert({ name: 'North' });
  // 1 wall > (2 left > 4 box, 3 right); 5 floor is a root without children.
  await shelves.insert({ name: 'wall', depot: { id: north['id'] } });
  await shelves.insert({ name: 'left', parent: { id: 1 }, depot: { id: north['id'] } });
  await shelves.insert({ name: 'right', parent: { id: 1 } });
  await shelves.insert({ name: 'box', parent: { id: 2 } });
  await shelves.insert({ name: 'floor' });
  http = MemoryHttpProvider.create().http({ contextPath: 'shop' }).attach();
  httpServer.mount({ controllers: [ShelfController] });
});

afterAll(() => {
  httpServer.$testReset();
  provider.$testClear('http-server');
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('numeric ids over HTTP', () => {
  test('[entity-t1251] lookup nodes: the roots and the children of a node, with whether each has children', async () => {
    const nodesOf = (reply: Reply): unknown =>
      ((reply.body['items'] ?? []) as Record<string, unknown>[])
        .map((i) => [i['name'], i['parentId'], i['hasChildren']])
        .sort();
    const roots = await call('GET', '/lookup-nodes');
    assert.equal(roots.status, 200);
    testMatch.same(nodesOf(roots), [
      ['floor', undefined, false],
      ['wall', undefined, true],
    ]);
    const children = await call('GET', '/lookup-nodes?parentId=1');
    assert.equal(children.status, 200);
    testMatch.same(nodesOf(children), [
      ['left', '1', true],
      ['right', '1', false],
    ]);
  });

  test('[entity-t1252] a parentId no record can have is answered like an unknown one: an empty page', async () => {
    for (const id of ['99', 'abc', '01', '1.0', 'NaN']) {
      testMatch.same(read(await call('GET', `/lookup-nodes?parentId=${id}`)), EMPTY);
    }
  });

  test('[entity-t1253] a lookup option of a relation finds the records by the text of the id', async () => {
    testMatch.same(read(await call('GET', '/lookups?depot=1')), {
      status: 200,
      names: ['left', 'wall'],
      total: 2,
    });
    testMatch.same(read(await call('GET', '/lookup-nodes?parentId=1&depot=1')).names, ['left']);
    testMatch.same(read(await call('GET', '/lookups?depot=abc')), EMPTY);
  });

  test('[entity-t1254] a path id finds its record, and a write by it keeps the id a number', async () => {
    const made = await shelves.insert({ name: 'spare' });
    const id = made['id'] as number;
    const path = `/${String(id)}`;
    testMatch.like((await call('PATCH', path, { name: 'patched' })).body, { id, name: 'patched' });
    testMatch.like((await call('PUT', path, { name: 'replaced' })).body, { id, name: 'replaced' });
    testMatch.like((await call('GET', path)).body, { id, name: 'replaced' });
    assert.equal((await call('GET', `/lookups${path}`)).body['name'], 'replaced');
    const many = await call('POST', '/lookups', { ids: [String(id), 'abc'] });
    testMatch.same(read(many).names, ['replaced']);
    assert.equal((await call('GET', '/abc')).status, 404);
  });
});
