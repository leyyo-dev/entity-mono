import { beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  Entity,
  entityContext,
  entityMeta,
  Filterable,
  Relation,
  Rollup,
  type Repo,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';

@Entity('test.rollup.Catalog', { mode: 'current' })
class Catalog {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('number | undefined')
  @Rollup(() => Product, {
    via: 'catalog',
    where: [{ name: 'isActive', op: 'true' }],
    fn: 'count',
  })
  activeCount?: number;
  @Field('number | null | undefined')
  @Rollup(() => Product, {
    via: 'catalog',
    where: [{ name: 'isActive', op: 'true' }],
    fn: 'avg',
    name: 'price',
  })
  activePriceAvg?: number | null;
}

@Entity('test.rollup.Product', { mode: 'current' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Filterable()
  @Relation(() => Catalog)
  catalog!: { id: string };
  @Field('boolean')
  @Filterable()
  isActive!: boolean;
  @Field('number')
  @Filterable()
  price!: number;
}

let catalogs: Repo;
let products: Repo;
const ids: Record<string, string> = {};

/** The id of a catalog made before the tests. */
function idOf(name: string): string {
  const id = ids[name];
  assert.ok(id !== undefined);
  return id;
}

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ client: () => 'test', user: () => 'test' });
  catalogs = repoOf(Catalog, { collection: 'catalogs' });
  products = repoOf(Product, { collection: 'products' });
  for (const name of ['bikes', 'parts', 'empty']) {
    ids[name] = (await catalogs.insert({ name }))['id'] as string;
  }
  const rows: [string, boolean, number][] = [
    ['bikes', true, 100],
    ['bikes', true, 300],
    ['bikes', false, 900],
    ['parts', true, 10],
  ];
  for (const [catalog, isActive, price] of rows) {
    await products.insert({ catalog: { id: ids[catalog] }, isActive, price });
  }
});

describe('rollup fields', () => {
  test('[entity-t834] a whole record answers its rollups, computed over the counted records', async () => {
    const bikes = await catalogs.get(idOf('bikes'));
    const view = (await catalogs.views([bikes]))[0] ?? {};
    assert.equal(view['activeCount'], 2);
    assert.equal(view['activePriceAvg'], 200);
    const empty = (await catalogs.views([await catalogs.get(idOf('empty'))]))[0] ?? {};
    assert.equal(empty['activeCount'], 0);
    assert.equal(empty['activePriceAvg'], null);
    // Never stored.
    assert.equal(bikes['activeCount'], undefined);
  });

  test('[entity-t835] a list answers them only when asked, one report per field for the page', async () => {
    const page = await catalogs.list({}, { limit: 10, offset: 0 });
    const plain = await catalogs.views(page.items, { rollups: [] });
    assert.equal(
      plain.some((v) => 'activeCount' in v),
      false,
    );
    const select = catalogs.selectOf('name,activeCount', 'list');
    const cut = await catalogs.list(
      {},
      { limit: 10, offset: 0, ...(select === undefined ? {} : { select }) },
    );
    const views = await catalogs.views(
      cut.items.map((d) => catalogs.pick(d, select)),
      { rollups: [] },
    );
    const byName = new Map(views.map((v) => [v['name'], v]));
    assert.deepEqual([...byName.keys()].sort(), ['bikes', 'empty', 'parts']);
    assert.equal(byName.get('bikes')?.['activeCount'], 2);
    assert.equal(byName.get('parts')?.['activeCount'], 1);
    assert.equal(byName.get('empty')?.['activeCount'], 0);
    assert.equal(byName.get('bikes')?.['activePriceAvg'], undefined);
  });

  test('[entity-t836] a rollup names a filterable relation of its target to the entity, and a field of it', () => {
    @Entity('test.rollup.Shelf', { mode: 'current' })
    class Shelf {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('number | undefined')
      @Rollup(() => Book, { via: 'shelf', fn: 'count' })
      books?: number;
    }
    @Entity('test.rollup.Book', { mode: 'current' })
    class Book {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object')
      @Relation(() => Shelf)
      shelf!: { id: string };
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([Shelf, Book]);
      }),
      'leyyo.entity.invalid-rollup',
    );
    assert.equal(
      testTool.codeOf(() => Rollup(() => Book, { via: 'shelf', fn: 'sum' })),
      'leyyo.entity.invalid-rollup',
    );
    assert.equal(
      testTool.codeOf(() => Rollup(() => Book, { via: 'shelf', fn: 'count', name: 'id' })),
      'leyyo.entity.invalid-rollup',
    );
  });
});
