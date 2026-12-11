import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, Field, provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { HttpApi, Query, routesOf } from '@leyyo/common-http';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { Entity, entityContext, Filterable, Relation, Repo, repositories } from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { EntityApi, EntityController, LookupQuery } from '@leyyo/entity-http';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

/** A tree: a category under another one. */
@Entity('test.nodes.Category', { mode: 'current' })
class Category {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Filterable()
  kind?: string;
  @Field('object | undefined')
  @Filterable()
  @Relation(() => Category, { role: 'parent' })
  parent?: { id: string };
}

/** A flat entity: no lookup nodes. */
@Entity('test.nodes.Unit', { mode: 'current' })
class Unit {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

/** The options of the category lookups: their kind. */
class CategoryLookupOptions extends LookupQuery {
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  kind?: string;
}

class CategoryRepo extends Repo {
  constructor() {
    super(Category, { collection: 'categories', ids: 'given' });
  }
}

class UnitRepo extends Repo {
  constructor() {
    super(Unit, { collection: 'units', ids: 'given' });
  }
}

@HttpApi('/categories')
class CategoryApi extends EntityApi(Category, { lookupOptions: CategoryLookupOptions }) {}

@Controller()
class CategoryController extends EntityController(CategoryApi, Category) {}

@HttpApi('/units')
class UnitApi extends EntityApi(Unit) {}

@Controller()
class UnitController extends EntityController(UnitApi, Unit) {}

let http: MemoryHttpProvider;

interface Reply {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

async function get(path: string): Promise<Reply> {
  const reply = await http.inject({ method: 'GET', path: `/shop${path}` });
  return { status: reply.status, body: (reply.body ?? {}) as Record<string, unknown> };
}

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1' });
  const categories = new CategoryRepo();
  const units = new UnitRepo();
  // food > fruit > apple, food > bread; tools (a root without children).
  await categories.insert({ id: 'food', name: 'Food', kind: 'goods' });
  await categories.insert({ id: 'tools', name: 'Tools', kind: 'gear' });
  await categories.insert({ id: 'fruit', name: 'Fruit', kind: 'goods', parent: { id: 'food' } });
  await categories.insert({ id: 'bread', name: 'Bread', kind: 'baked', parent: { id: 'food' } });
  await categories.insert({ id: 'apple', name: 'Apple', kind: 'goods', parent: { id: 'fruit' } });
  await units.insert({ id: 'kg', name: 'Kilogram' });
  http = MemoryHttpProvider.create().http({ contextPath: 'shop' }).attach();
  httpServer.mount({ controllers: [CategoryController, UnitController] });
});

afterAll(() => {
  httpServer.$testReset();
  provider.$testClear('http-server');
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

/** The items of a list answer, sorted by id. */
const itemsOf = (reply: Reply): Record<string, unknown>[] =>
  [...((reply.body['items'] ?? []) as Record<string, unknown>[])].sort((a, b) =>
    String(a['id']).localeCompare(String(b['id'])),
  );

describe('lookup nodes', () => {
  test('[entity-t820] only an entity with a filterable parent relation to itself serves lookup-nodes', () => {
    const paths = (api: Parameters<typeof routesOf>[0], base: string): string[] =>
      routesOf(api, base).map((r) => `${r.method} ${r.path}`);
    assert.ok(paths(CategoryApi, '/categories').includes('GET /categories/lookup-nodes'));
    assert.ok(!paths(UnitApi, '/units').some((p) => p.includes('lookup-nodes')));
    assert.throws(() => EntityApi(Unit, { routes: ['lookupNodes'] }), DeveloperError);
  });

  test('[entity-t854] the lookup routes carry their doc: lookup-nodes marks the tree, each option says what an empty value asks for', () => {
    const byMember = (api: Parameters<typeof routesOf>[0], base: string) =>
      new Map(routesOf(api, base).map((r) => [r.member, r]));
    const categories = byMember(CategoryApi, '/categories');
    const nodes = categories.get('lookupNodes')?.doc;
    testMatch.same(nodes?.leyyo, { lookupTree: 'test.nodes.Category' });
    assert.ok(nodes?.params?.['parentId']?.includes('the roots'));
    assert.ok(nodes?.params?.['kind']?.includes('An empty value (`?kind=`)'));
    // Only the options of the entity get a text: no paging, no search.
    testMatch.same(Object.keys(categories.get('lookups')?.doc?.params ?? {}), ['kind']);
    assert.equal(categories.get('lookups')?.doc?.leyyo, undefined);
    // An entity without options or a tree: a summary only.
    const units = byMember(UnitApi, '/units');
    testMatch.same(units.get('lookups')?.doc, { summary: 'A page of the lookups' });
    assert.equal(units.get('lookupNodes'), undefined);
  });

  test('[entity-t821] loads a tree level by level, with the parent and whether a node has children', async () => {
    const roots = await get('/categories/lookup-nodes');
    assert.equal(roots.status, 200);
    testMatch.same(itemsOf(roots), [
      { id: 'food', name: 'Food', hasChildren: true },
      { id: 'tools', name: 'Tools', hasChildren: false },
    ]);
    // An empty parentId asks for the roots too.
    testMatch.same(itemsOf(await get('/categories/lookup-nodes?parentId=')), itemsOf(roots));
    testMatch.same(itemsOf(await get('/categories/lookup-nodes?parentId=food')), [
      { id: 'bread', name: 'Bread', parentId: 'food', hasChildren: false },
      { id: 'fruit', name: 'Fruit', parentId: 'food', hasChildren: true },
    ]);
    testMatch.same(itemsOf(await get('/categories/lookup-nodes?parentId=apple')), []);
    assert.equal((await get('/units/lookup-nodes')).status, 404);
  });

  test('[entity-t822] the options of the lookups narrow lookups and lookup nodes; an empty one asks for none', async () => {
    const ids = (reply: Reply): unknown[] => itemsOf(reply).map((i) => i['id']);
    testMatch.same(ids(await get('/categories/lookups?kind=goods')), ['apple', 'food', 'fruit']);
    testMatch.same(ids(await get('/categories/lookups')).length, 5);
    // Every category has a kind: none is without one.
    testMatch.same(ids(await get('/categories/lookups?kind=')), []);
    testMatch.same(ids(await get('/categories/lookup-nodes?parentId=food&kind=goods')), ['fruit']);
    // The units take the paging and the search only.
    testMatch.same(ids(await get('/units/lookups')), ['kg']);
  });

  test('[entity-t831] a self reference is a tree only as a parent, one and filterable', () => {
    @Entity('test.nodes.Version', { mode: 'current' })
    class Version {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object | undefined')
      @Relation(() => Version)
      replacedBy?: { id: string };
    }
    // A peer relation to itself makes no tree, and no error.
    assert.ok(
      !routesOf(EntityApi(Version), '/versions').some((r) => r.path.includes('lookup-nodes')),
    );

    @Entity('test.nodes.Twice', { mode: 'current' })
    class Twice {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object | undefined')
      @Filterable()
      @Relation(() => Twice, { role: 'parent' })
      parent?: { id: string };
      @Field('object | undefined')
      @Filterable()
      @Relation(() => Twice, { role: 'parent' })
      owner?: { id: string };
    }
    assert.throws(() => EntityApi(Twice), DeveloperError);

    @Entity('test.nodes.Loose', { mode: 'current' })
    class Loose {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object | undefined')
      @Relation(() => Loose, { role: 'parent' })
      parent?: { id: string };
    }
    assert.throws(() => EntityApi(Loose), DeveloperError);
  });

  test('[entity-t823] lookupOptions extends LookupQuery and names filterable fields', () => {
    class Loose {
      @Query()
      @Field('leyyo.core.PlainText | undefined')
      kind?: string;
    }
    assert.throws(() => EntityApi(Category, { lookupOptions: Loose }), DeveloperError);
    // An option names a filterable field of the entity.
    class Unknown extends LookupQuery {
      @Query()
      @Field('leyyo.core.PlainText | undefined')
      name?: string;
    }
    assert.throws(() => EntityApi(Category, { lookupOptions: Unknown }), DeveloperError);
  });
});
