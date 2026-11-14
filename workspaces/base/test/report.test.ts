import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asl, defineLiteral, Field } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { MemoryEntityStore, repoOf } from '@leyyo/entity/testing';
import type { Repo } from '@leyyo/entity';
import {
  Entity,
  entityContext,
  Enum,
  Filterable,
  FilterFieldError,
  InHistory,
  InPair,
  InvalidFilterError,
  queryFilters,
  Relation,
  ReportSyntaxError,
  reportYaml,
  repositories,
  entityStores,
  StoreCollection,
} from '@leyyo/entity';

// samet-define:literal
const StatusItems = ['draft', 'active'] as const;
defineLiteral(StatusItems, 'test.report.ProductStatus');

@Entity('test.report.Supplier', { isolation: ['tenant'], mode: 'current' })
class Supplier {
  @Field('text') id!: string;
  @Field('text') @InPair('name') name!: string;
}

@Entity('test.report.Product', { isolation: ['tenant'], mode: 'current' })
class Product {
  @Field('text') id!: string;
  @Field('text') @InPair('name') title!: string;
  @Field('object') @Relation(() => Supplier, { inPortion: true }) supplier!: { id: string };
  @Field('object') @Enum(StatusItems, { inPortion: true }) status!: { id: string };
  /** An entity field, but neither filterable nor in the pair or the portion: others never read it. */
  @Field('text | undefined') @InHistory() cost?: string;
}

@Entity('test.report.OrderLine', { isolation: ['tenant'], mode: 'historical' })
class OrderLine {
  @Field('text') id!: string;
  @Field('object') @Relation(() => Product) @Filterable() product!: { id: string };
  @Field('integer') @Filterable() quantity!: number;
  @Field('text') note!: string;
}

const repo = (cls: new () => object, collection: string): Repo =>
  repoOf(cls, { collection, ids: 'given' });

let lines: Repo;

beforeAll(async () => {
  await MemoryEntityStore.create().attach().connect();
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
  entityStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[10.1] reports', () => {
  it('[10.1.1] a YAML report groups by a relation in a portion and names it', async () => {
    const report = await lines.report(`
from: test.report.OrderLine
select:
  - product.supplier
  - total: sum(quantity)
  - lines: count()
orderBy: [-total]
`);
    expect(report).toEqual({
      items: [
        { 'product.supplier': { id: 's2', name: 'Ege' }, total: 10, lines: 1 },
        { 'product.supplier': { id: 's1', name: 'Anadolu' }, total: 6, lines: 3 },
      ],
      pagination: { limit: 20, offset: 0, total: 2 },
    });
  });

  it('[10.1.2] a condition on a value filters the groups, the others the records', async () => {
    const report = await lines.report(`
select:
  - product.status
  - total: sum(quantity)
where:
  - product.supplier.id: { eq: s1 }
  - total: { gt: 1 }
`);
    expect(report.items).toEqual([
      { 'product.status': { id: 'active', name: 'active' }, total: 5 },
    ]);
  });

  it('[10.1.3] a request without groupBy is one row of all records, paged', async () => {
    const report = await lines.report(
      {
        values: [
          { as: 'lines', fn: 'count' },
          { as: 'most', fn: 'max', name: 'quantity' },
        ],
      },
      { limit: 1000 },
    );
    expect(report).toEqual({
      items: [{ lines: 4, most: 10 }],
      pagination: { limit: 100, offset: 0, total: 1 },
    });
  });

  it('[10.1.4] refuses fields that are not filterable, conditions on unknown values and YAML of another entity', async () => {
    await expect(lines.report('select: [note]')).rejects.toThrow(FilterFieldError);
    await expect(
      lines.report({ groupBy: ['product'], having: [{ name: 'quantity', op: 'gt', values: [1] }] }),
    ).rejects.toThrow(FilterFieldError);
    await expect(lines.report('from: test.report.Product\nselect: [product]')).rejects.toThrow(
      ReportSyntaxError,
    );
    await expect(lines.report('select: [product]\norderBy: [quantity]')).rejects.toThrow(
      FilterFieldError,
    );
  });
});

describe('[10.2] YAML', () => {
  it('[10.2.1] reads groups, values, conditions with and without values, order and window', () => {
    expect(
      reportYaml.parse(`
select: [product, { lines: count() }, { total: "sum( quantity )" }]
where:
  - product.status: { in: [draft, active], not-null: true }
orderBy: [-lines, product]
limit: 5
offset: 10
`),
    ).toEqual({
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
    });
  });

  it('[10.2.2] says what is wrong with a report', () => {
    const problem = (text: string): unknown => {
      try {
        reportYaml.parse(text);
        return undefined;
      } catch (e) {
        return e instanceof ReportSyntaxError ? e.params['problem'] : e;
      }
    };
    expect(problem('[a')).toBeTypeOf('string');
    expect(problem('select: [{ total: median(quantity) }]')).toBe(
      'total is not a value such as sum(field) or count()',
    );
    expect(problem('where: [{ status: { near: 1 } }]')).toBe('near of status is not an operator');
    expect(problem('where: [{ status: { null: 1 } }]')).toBe(
      'null of status takes no value: write true',
    );
    expect(problem('top: 1')).toBe('unknown key top');
  });
});

describe('[10.3] columns', () => {
  it('[10.3.1] a field below a grouped relation that its portion does not hold is read from the records', async () => {
    const report = await lines.report(`
select:
  - product
  - product.title
  - product.supplier.name
  - total: sum(quantity)
orderBy: [product]
`);
    expect(report.items).toEqual([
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

  it('[10.3.2] columns of a request: a relation at the end gives its pair; unknown fields are refused', async () => {
    const report = await lines.report({
      groupBy: ['product'],
      columns: ['product.supplier'],
      values: [{ as: 'lines', fn: 'count' }],
      orderBy: [{ name: 'lines', direction: 'desc' }],
    });
    expect(report.items[0]).toEqual({
      product: { id: 'p1', name: 'Gömlek' },
      'product.supplier': { id: 's1', name: 'Anadolu' },
      lines: 2,
    });
    await expect(lines.report({ groupBy: ['product'], columns: ['product.nope'] })).rejects.toThrow(
      FilterFieldError,
    );
    await expect(lines.report({ columns: ['product.title'] })).rejects.toThrow(FilterFieldError);
  });

  it('[10.3.3] with an explicit groupBy, the other fields of select are columns', () => {
    expect(
      reportYaml.parse('select: [product, product.supplier]\ngroupBy: [product]').request,
    ).toMatchObject({
      groupBy: ['product'],
      columns: ['product.supplier'],
    });
  });

  it('[10.3.4] each target of the columns is read once per step, the columns at the same time', async () => {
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
    expect(names.filter((n) => n === 'products')).toEqual(['products']);
    expect(names.filter((n) => n === 'suppliers')).toEqual(['suppliers']);
  });
});

describe('[10.4] requests from callers', () => {
  it('[10.4.1] a column is a field its entity shows: filterable, in its pair or its portion', async () => {
    await expect(
      lines.report({
        groupBy: ['product'],
        columns: ['product.cost'],
        values: [{ as: 'lines', fn: 'count' }],
      }),
    ).rejects.toThrow(FilterFieldError);
  });

  it('[10.4.2] the columns are read with the query filter of their entity', async () => {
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
      expect(report.items.map((r) => r['product.title'])).toEqual(['Gömlek', null, null]);
    } finally {
      queryFilters.$testReset();
    }
  });

  it('[10.4.3] a request of the wrong shape is InvalidFilterError', async () => {
    const refused = async (request: unknown): Promise<void> => {
      await expect(lines.report(request as never), JSON.stringify(request)).rejects.toThrow(
        InvalidFilterError,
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
