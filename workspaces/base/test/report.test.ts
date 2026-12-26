import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { asl, defineLiteral, Field, fieldGuard } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import type { Repo } from '@leyyo/entity';
import {
  Entity,
  entityContext,
  Enum,
  Filterable,
  FilterFieldError,
  IgnoreHistory,
  InLookup,
  InvalidFilterError,
  queryFilters,
  Relation,
  ReportSyntaxError,
  reportYaml,
  Sortable,
  repositories,
} from '@leyyo/entity';
import { recordStores, StoreCollection } from '@leyyo/record';

// leyyo-define:literal
const StatusItems = ['draft', 'active'] as const;
defineLiteral(StatusItems, 'test.report.ProductStatus');

@Entity('test.report.Supplier', { isolation: ['tenant'], mode: 'current' })
class Supplier {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InLookup('name')
  name!: string;
}

@Entity('test.report.Product', { isolation: ['tenant'], mode: 'current' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InLookup('name')
  title!: string;
  @Field('object')
  @Relation(() => Supplier, { inRef: true })
  supplier!: { id: string };
  @Field('object')
  @Enum(StatusItems, { inRef: true })
  status!: { id: string };
  /** An entity field, but neither filterable nor in the lookup or the ref: others never read it. */
  @Field('leyyo.core.PlainText | undefined')
  @IgnoreHistory()
  cost?: string;
}

@Entity('test.report.OrderLine', { isolation: ['tenant'], mode: 'historical' })
class OrderLine {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Product)
  @Filterable()
  product!: { id: string };
  @Field('leyyo.core.Integer')
  @Filterable()
  @Sortable()
  quantity!: number;
  @Field('leyyo.core.PlainText')
  note!: string;
}

const repo = (cls: new () => object, collection: string): Repo =>
  repoOf(cls, { collection, ids: 'given' });

let lines: Repo;

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  await CacheMemory.create().configure({ prefix: 'report' }).attach().connect();
  entityContext.use({ isolation: { tenant: () => 't1' } });
  const suppliers = repo(Supplier, 'suppliers');
  const products = repo(Product, 'products');
  lines = repo(OrderLine, 'order_lines');
  await suppliers.insert({ id: 's1', name: 'Anadolu' });
  await suppliers.insert({ id: 's2', name: 'Ege' });
  await products.insert({
    id: 'p1',
    title: 'Gömlek',
    supplier: { id: 's1' },
    status: { id: 'active' },
    cost: '42',
  });
  await products.insert({
    id: 'p2',
    title: 'Etek',
    supplier: { id: 's1' },
    status: { id: 'draft' },
  });
  await products.insert({
    id: 'p3',
    title: 'Ceket',
    supplier: { id: 's2' },
    status: { id: 'active' },
  });
  for (const [id, product, quantity] of [
    ['l1', 'p1', 2],
    ['l2', 'p1', 3],
    ['l3', 'p2', 1],
    ['l4', 'p3', 10],
  ] as const) {
    await lines.insert({ id, product: { id: product }, quantity, note: '' });
  }
});

afterAll(() => {
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('reports', () => {
  test('[entity-t354] a YAML report groups by a relation in a ref and names it', async () => {
    const report = await lines.report(`
from: test.report.OrderLine
select:
  - product.supplier
  - total: sum(quantity)
  - lines: count()
orderBy: [-total]
`);
    testMatch.same(report, {
      items: [
        { 'product.supplier': { id: 's2', name: 'Ege' }, total: 10, lines: 1 },
        { 'product.supplier': { id: 's1', name: 'Anadolu' }, total: 6, lines: 3 },
      ],
      pagination: { limit: 20, offset: 0, total: 2 },
    });
  });

  test('[entity-t355] a condition on a value filters the groups, the others the records', async () => {
    const report = await lines.report(`
select:
  - product.status
  - total: sum(quantity)
where:
  - product.supplier.id: { eq: s1 }
  - total: { gt: 1 }
`);
    testMatch.same(report.items, [
      { 'product.status': { id: 'active', name: 'active' }, total: 5 },
    ]);
  });

  test('[entity-t356] a request without groupBy is one row of all records, paged', async () => {
    const report = await lines.report(
      {
        values: [
          { as: 'lines', fn: 'count' },
          { as: 'most', fn: 'max', name: 'quantity' },
        ],
      },
      { limit: 1000 },
    );
    testMatch.same(report, {
      items: [{ lines: 4, most: 10 }],
      pagination: { limit: 100, offset: 0, total: 1 },
    });
  });

  test('[entity-t946] count=false answers more in place of total; a report takes no page token', async () => {
    const bySupplier = {
      groupBy: ['product.supplier'],
      values: [{ as: 'lines', fn: 'count' as const }],
      orderBy: [{ name: 'lines', direction: 'desc' as const }],
    };
    testMatch.same((await lines.report(bySupplier, { limit: 1, shouldCount: false })).pagination, {
      limit: 1,
      offset: 0,
      more: true,
    });
    testMatch.same(
      (await lines.report(bySupplier, { limit: 1, offset: 1, shouldCount: false })).pagination,
      { limit: 1, offset: 1, more: false },
    );
    await assert.rejects(
      lines.report(bySupplier, { pageToken: 'x' }),
      testMatch.error({ name: 'InvalidPageTokenError' }),
    );
  });

  test('[entity-t357] refuses fields that are not filterable, conditions on unknown values and YAML of another entity', async () => {
    await assert.rejects(lines.report('select: [note]'), FilterFieldError);
    await assert.rejects(
      lines.report({ groupBy: ['product'], having: [{ name: 'quantity', op: 'gt', values: [1] }] }),
      FilterFieldError,
    );
    await assert.rejects(
      lines.report('from: test.report.Product\nselect: [product]'),
      ReportSyntaxError,
    );
    await assert.rejects(lines.report('select: [product]\norderBy: [quantity]'), FilterFieldError);
  });
});

describe('YAML', () => {
  test('[entity-t358] reads groups, values, conditions with and without values, order and window', () => {
    testMatch.same(
      reportYaml.parse(`
select: [product, { lines: count() }, { total: "sum( quantity )" }]
where:
  - product.status: { in: [draft, active], not-null: true }
orderBy: [-lines, product]
limit: 5
offset: 10
`),
      {
        request: {
          groupBy: ['product'],
          values: [
            { as: 'lines', fn: 'count' },
            { as: 'total', fn: 'sum', name: 'quantity' },
          ],
          where: [
            { name: 'product.status', op: 'in', values: ['draft', 'active'] },
            { name: 'product.status', op: 'not-null' },
          ],
          having: [],
          orderBy: [
            { name: 'lines', direction: 'desc' },
            { name: 'product', direction: 'asc' },
          ],
        },
        limit: 5,
        offset: 10,
      },
    );
  });

  test('[entity-t359] says what is wrong with a report', () => {
    const problem = (text: string): unknown => {
      try {
        reportYaml.parse(text);
        return undefined;
      } catch (e) {
        return e instanceof ReportSyntaxError ? e.params['problem'] : e;
      }
    };
    assert.equal(typeof problem('[a'), 'string');
    assert.equal(
      problem('select: [{ total: median(quantity) }]'),
      'total is not a value such as sum(field) or count()',
    );
    assert.equal(problem('where: [{ status: { near: 1 } }]'), 'near of status is not an operator');
    assert.equal(
      problem('where: [{ status: { null: 1 } }]'),
      'null of status takes no value: write true',
    );
    assert.equal(problem('top: 1'), 'unknown key top');
  });

  test('[entity-t1120] a value reads the spaces around its field, and a long run of them takes no time', () => {
    const { request } = reportYaml.parse(
      'select: [{ total: "sum(  product.price  )" }, { n: "count( )" }]',
    );
    assert.deepEqual(request.values, [
      { as: 'total', fn: 'sum', name: 'product.price' },
      { as: 'n', fn: 'count' },
    ]);
    const startedAt = performance.now();
    assert.throws(() => reportYaml.parse(`select: [{ total: "sum(${' '.repeat(50_000)}x(" }]`));
    assert.ok(performance.now() - startedAt < 1_000);
  });
});

describe('columns', () => {
  test('[entity-t360] a field below a grouped relation that its ref does not hold is read from the records', async () => {
    const report = await lines.report(`
select:
  - product
  - product.title
  - product.supplier.name
  - total: sum(quantity)
orderBy: [product]
`);
    testMatch.same(report.items, [
      {
        product: { id: 'p1', name: 'Gömlek' },
        'product.title': 'Gömlek',
        'product.supplier.name': 'Anadolu',
        total: 5,
      },
      {
        product: { id: 'p2', name: 'Etek' },
        'product.title': 'Etek',
        'product.supplier.name': 'Anadolu',
        total: 1,
      },
      {
        product: { id: 'p3', name: 'Ceket' },
        'product.title': 'Ceket',
        'product.supplier.name': 'Ege',
        total: 10,
      },
    ]);
  });

  test('[entity-t361] columns of a request: a relation at the end gives its lookup; unknown fields are refused', async () => {
    const report = await lines.report({
      groupBy: ['product'],
      columns: ['product.supplier'],
      values: [{ as: 'lines', fn: 'count' }],
      orderBy: [{ name: 'lines', direction: 'desc' }],
    });
    testMatch.same(report.items[0], {
      product: { id: 'p1', name: 'Gömlek' },
      'product.supplier': { id: 's1', name: 'Anadolu' },
      lines: 2,
    });
    await assert.rejects(
      lines.report({ groupBy: ['product'], columns: ['product.nope'] }),
      FilterFieldError,
    );
    await assert.rejects(lines.report({ columns: ['product.title'] }), FilterFieldError);
  });

  test('[entity-t362] with an explicit groupBy, the other fields of select are columns', () => {
    testMatch.like(
      reportYaml.parse('select: [product, product.supplier]\ngroupBy: [product]').request,
      {
        groupBy: ['product'],
        columns: ['product.supplier'],
      },
    );
  });

  test('[entity-t363] each target of the columns is read once per step, the columns at the same time', async () => {
    const spy = vi.spyOn(StoreCollection.prototype, 'getMany');
    const single = vi.spyOn(StoreCollection.prototype, 'get');
    await asl.$test({}, async () => {
      await lines.report(`
select:
  - product
  - product.title
  - product.supplier.name
  - product.supplier
  - total: sum(quantity)
`);
    });
    const names = [...spy.mock.contexts, ...single.mock.contexts].map(
      (c) => (c as StoreCollection).name,
    );
    spy.mockRestore();
    single.mockRestore();
    testMatch.same(
      names.filter((n) => n === 'products'),
      ['products'],
    );
    testMatch.same(
      names.filter((n) => n === 'suppliers'),
      ['suppliers'],
    );
  });
});

describe('requests from callers', () => {
  test('[entity-t364] a column is a field its entity shows: filterable, in its lookup or its ref', async () => {
    await assert.rejects(
      lines.report({
        groupBy: ['product'],
        columns: ['product.cost'],
        values: [{ as: 'lines', fn: 'count' }],
      }),
      FilterFieldError,
    );
  });

  test('[entity-t365] the columns are read with the query filter of their entity', async () => {
    queryFilters.use((q) =>
      q.entity === 'test.report.Product' && q.use === 'read'
        ? [{ path: 'id', op: 'eq', values: ['p1'] }]
        : undefined,
    );
    try {
      const report = await lines.report({
        groupBy: ['product'],
        columns: ['product.title'],
        values: [{ as: 'lines', fn: 'count' }],
        orderBy: [{ name: 'product', direction: 'asc' }],
      });
      testMatch.same(
        report.items.map((r) => r['product.title']),
        ['Gömlek', null, null],
      );
    } finally {
      queryFilters.$testReset();
    }
  });

  test('[entity-t366] a request of the wrong shape is InvalidFilterError', async () => {
    const refused = async (request: unknown): Promise<void> => {
      await assert.rejects(
        lines.report(request as never),
        InvalidFilterError,
        JSON.stringify(request),
      );
    };
    await refused({ groupBy: 'product' });
    await refused({ groupBy: ['product.__proto__'] });
    await refused({ values: [{ as: 'total', fn: 'median', name: 'quantity' }] });
    await refused({ values: [{ as: 'a-b', fn: 'count' }] });
    await refused({ values: [{ as: 'total', fn: 'sum' }] });
    await refused({
      values: [
        { as: 'n', fn: 'count' },
        { as: 'n', fn: 'count' },
      ],
    });
    await refused({
      groupBy: ['product'],
      values: [{ as: 'n', fn: 'count' }],
      having: [{ name: 'n', op: 'starts', values: ['1'] }],
    });
    await refused({
      groupBy: ['product'],
      values: [{ as: 'n', fn: 'count' }],
      orderBy: [{ name: 'n', direction: 'up' }],
    });
    await refused({});
  });
});

describe('field rules of the caller', () => {
  /** The classes the hook was asked about, one entry per `viewerOf`. */
  const asked: string[] = [];
  const hidden = (e: object): object =>
    testMatch.error({ name: 'FilterFieldError', params: { ...e } });

  beforeAll(() => {
    // A caller who may see neither the quantity of a line nor the name of a supplier.
    fieldGuard.use({
      viewerOf: (cls) => {
        asked.push(cls.name);
        return (field) =>
          !(cls === OrderLine && field === 'quantity') && !(cls === Supplier && field === 'name');
      },
      mayHide: () => true,
    });
  });

  afterAll(() => {
    fieldGuard.$testReset();
  });

  test('[entity-t594] a caller cannot filter or sort by a field it may not see; the system can', async () => {
    await asl.run('http', async () => {
      asked.length = 0;
      await assert.rejects(
        lines.list({ where: [{ name: 'quantity', op: 'gt', values: [1] }] }),
        hidden({ field: 'quantity', use: 'filter' }),
      );
      // Asked once for the call, not once per field.
      testMatch.same(asked, ['OrderLine']);
      await assert.rejects(
        lines.list({ orderBy: [{ name: 'quantity', direction: 'desc' }] }),
        hidden({ field: 'quantity', use: 'sort' }),
      );
      const page = await lines.list({ where: [{ name: 'product.id', op: 'eq', values: ['p1'] }] });
      assert.equal(page.pagination.total, 2);
    });
    // A job reads as the system: every field.
    const page = await lines.list({
      where: [{ name: 'quantity', op: 'gt', values: [2] }],
      orderBy: [{ name: 'quantity', direction: 'desc' }],
    });
    testMatch.same(
      page.items.map((i) => i['id']),
      ['l4', 'l2'],
    );
  });

  test('[entity-t934] a page token never pages by a hidden field: a token of the system is refused to a caller', async () => {
    const byQuantity = { orderBy: [{ name: 'quantity', direction: 'desc' as const }] };
    // The system sees every field, so it may page by quantity.
    const page = await lines.list(byQuantity, { limit: 1, shouldCount: false, isConsistent: true });
    const pageToken = page.pagination.nextPageToken;
    assert.ok(pageToken !== undefined);
    await asl.run('http', async () => {
      await assert.rejects(
        lines.list(byQuantity, { limit: 1, shouldCount: false }),
        hidden({ field: 'quantity', use: 'sort' }),
      );
      // The sort is checked before the token is read, so its value never reaches a filter.
      await assert.rejects(
        lines.list(byQuantity, { pageToken }),
        hidden({ field: 'quantity', use: 'sort' }),
      );
      await assert.rejects(
        lines.list({}, { pageToken }),
        testMatch.error({ name: 'InvalidPageTokenError' }),
      );
    });
  });

  test('[entity-t595] a report of a caller never groups, sums, filters or reads a hidden field', async () => {
    await asl.run('http', async () => {
      const count = [{ as: 'n', fn: 'count' as const }];
      await assert.rejects(
        lines.report({ groupBy: ['quantity'], values: count }),
        hidden({ field: 'quantity', use: 'group' }),
      );
      await assert.rejects(
        lines.report({ values: [{ as: 'total', fn: 'sum', name: 'quantity' }] }),
        hidden({ field: 'quantity', use: 'filter' }),
      );
      await assert.rejects(
        lines.report({ values: count, where: [{ name: 'quantity', op: 'gt', values: [5] }] }),
        hidden({ field: 'quantity', use: 'filter' }),
      );
      await assert.rejects(
        lines.report({ groupBy: ['product'], columns: ['product.supplier.name'], values: count }),
        hidden({ field: 'product.supplier.name', use: 'select' }),
      );
      // A grouped relation keeps its id; the hidden fields of its ref are left out.
      const report = await lines.report({
        groupBy: ['product.supplier'],
        values: count,
        orderBy: [{ name: 'n', direction: 'desc' }],
      });
      testMatch.same(report.items, [
        { 'product.supplier': { id: 's1' }, n: 3 },
        { 'product.supplier': { id: 's2' }, n: 1 },
      ]);
    });
  });

  test('[entity-t596] without a security package every field may be filtered and reported', async () => {
    // The last test of the suite: the hook is gone.
    fieldGuard.$testReset();
    await asl.run('http', async () => {
      const report = await lines.report({
        groupBy: ['product.supplier'],
        values: [{ as: 'total', fn: 'sum', name: 'quantity' }],
        where: [{ name: 'quantity', op: 'gt', values: [0] }],
        orderBy: [{ name: 'total', direction: 'desc' }],
      });
      testMatch.same(report.items, [
        { 'product.supplier': { id: 's2', name: 'Ege' }, total: 10 },
        { 'product.supplier': { id: 's1', name: 'Anadolu' }, total: 6 },
      ]);
    });
  });
});
