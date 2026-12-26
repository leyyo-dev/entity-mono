import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Container, DeveloperError, Field, PipelineSettings } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Clonable,
  Entity,
  entityContext,
  Filterable,
  Relation,
  Repo,
  repositories,
  Sortable,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { EntityResolver } from '@leyyo/entity-graphql';
import { graphqlEngine, GraphqlResolver, type GraphqlRuntime } from '@leyyo/graphql';
import { GraphQLNonNull, printSchema } from 'graphql';
import { createRequire } from 'node:module';

@Entity('test.graphql.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.graphql.Product', { mode: 'current' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  @Sortable()
  @Clonable()
  name!: string;
  @Field('leyyo.core.Integer | undefined')
  @Filterable()
  price?: number;
  @Field('object | undefined')
  @Relation(() => Country)
  country?: unknown;
  @Field('object[] | undefined')
  @Relation(() => Country, { isMany: true })
  markets?: unknown;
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

@GraphqlResolver(Product)
class ProductResolver extends EntityResolver(Product, { records: true }) {}

/** A memo whose writes must name the revision they read. */
@Entity('test.graphql.Memo', { mode: 'current', requireRevision: true })
class Memo {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  text!: string;
}

class MemoRepo extends Repo {
  constructor() {
    super(Memo, { collection: 'memos' });
  }
}

@GraphqlResolver(Memo)
class MemoResolver extends EntityResolver(Memo) {}

/** A ledger: its records are never changed or deleted (entity-825). */
@Entity('test.graphql.Ledger', { traits: ['immutable'] })
class Ledger {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('number')
  amount!: number;
}

@GraphqlResolver(Ledger)
class LedgerResolver extends EntityResolver(Ledger) {}

let runtime: GraphqlRuntime;
let countryLoads = 0;

async function run(
  query: string,
  variables?: Record<string, unknown>,
): Promise<{ data?: Record<string, unknown>; errors?: readonly { message: string }[] }> {
  const result = await runtime.execute({
    query,
    ...(variables === undefined ? {} : { variables }),
  });
  return result as { data?: Record<string, unknown>; errors?: readonly { message: string }[] };
}

beforeAll(async () => {
  config.load({ sources: [testTool.source()] });
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1' });
  const countries = new CountryRepo();
  const getMany = countries.getMany.bind(countries);
  countries.getMany = (ids) => {
    countryLoads++;
    return getMany(ids);
  };
  new ProductRepo();
  new MemoRepo();
  await countries.insert({ id: 'TR', name: 'Türkiye' });
  await countries.insert({ id: 'DE', name: 'Germany' });
  runtime = graphqlEngine.create({
    resolvers: [ProductResolver, MemoResolver, LedgerResolver],
    container: new Container({ classes: [ProductResolver, MemoResolver, LedgerResolver] }),
    pipeline: new PipelineSettings(),
  });
});

afterAll(() => {
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  config.$testReset();
});

describe('graphql', () => {
  test('[entity-t1093] the tests load the copy of graphql that Node gives @leyyo/graphql, whatever server keys are set', () => {
    const native = createRequire(import.meta.url)('graphql') as { GraphQLNonNull: unknown };
    assert.equal(GraphQLNonNull, native.GraphQLNonNull);
  });
});

describe('schema', () => {
  test('[entity-t842] an immutable entity takes no replace, patch or remove mutation', () => {
    const sdl = printSchema(runtime.schema);
    assert.ok(sdl.includes('  createLedger('));
    for (const mutation of ['replaceLedger', 'patchLedger', 'removeLedger']) {
      assert.ok(!sdl.includes(`  ${mutation}(`), mutation);
    }
  });

  test('[entity-t439] has the standard fields of the entity under its names', () => {
    const sdl = printSchema(runtime.schema);
    assert.ok(sdl.includes('  product(id: String!): Product\n'));
    // The scalar of the paging arguments follows their bounds (Int with them, Float without);
    // the bounds are printed as the descriptions of the arguments.
    assert.match(
      sdl,
      / {2}products\(\n(?: {4}""".*"""\n)? {4}limit: (Int|Float)! = 20\n\n?(?: {4}""".*"""\n)? {4}offset: (Int|Float)! = 0\n {4}pageToken: String\n {4}count: Boolean\n {2}\): ProductHttpList\n/,
    );
    assert.ok(sdl.includes('productsFilter('));
    assert.ok(sdl.includes('where: [FilterConditionInput!]'));
    assert.ok(sdl.includes('productLookups('));
    for (const mutation of [
      'createProduct',
      'replaceProduct',
      'patchProduct',
      'removeProduct',
      'cloneProduct',
    ]) {
      assert.ok(sdl.includes(`  ${mutation}(`));
    }
    assert.ok(sdl.includes('  country: CountryLookup\n'));
    assert.ok(sdl.includes('  markets: [CountryLookup!]\n'));
    assert.ok(sdl.includes('  countryRecord: Country\n'));
    assert.ok(sdl.includes('  marketsRecord: [Country!]\n'));
    assert.ok(sdl.includes('  op: FilterOp!'));
    assert.ok(sdl.includes('NOT_EQ'));
  });

  test('[entity-t440] relations and enums need @Field to be served', () => {
    @Entity('test.graphql.Loose', { mode: 'current' })
    class Loose {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Relation(() => Country)
      country!: unknown;
    }
    let error: unknown;
    try {
      EntityResolver(Loose);
    } catch (e) {
      error = e;
    }
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.entity.graphql.missing-field-type');
  });
});

/** The record fields a resolver class got, by the names of its methods. */
const recordFieldsOf = (cls: { prototype: unknown }): string[] => {
  const names: string[] = [];
  let at = cls.prototype as object | null;
  while (at !== null && at !== Object.prototype) {
    names.push(...Object.getOwnPropertyNames(at).filter((n) => n.endsWith('Record')));
    at = Object.getPrototypeOf(at) as object | null;
  }
  return names.sort();
};

describe('record fields', () => {
  test('[entity-t1142] no relation gets one by default; records takes the named ones or all', () => {
    testMatch.same(recordFieldsOf(EntityResolver(Product)), []);
    testMatch.same(recordFieldsOf(EntityResolver(Product, { records: true })), [
      'countryRecord',
      'marketsRecord',
    ]);
    testMatch.same(recordFieldsOf(EntityResolver(Product, { records: ['markets'] })), [
      'marketsRecord',
    ]);
  });
});

describe('operations', () => {
  test('[entity-t441] creates, reads, patches, clones and removes a record', async () => {
    const created = await run(
      'mutation ($name: String!) { createProduct(name: $name, price: 10, country: { id: "TR" }) { id name price } }',
      { name: 'Tea' },
    );
    assert.equal(created.errors, undefined);
    const product = created.data?.['createProduct'] as { id: string };
    testMatch.like(product, { name: 'Tea', price: 10 });

    const one = await run(
      'query ($id: String!) { product(id: $id) { name countryRecord { name } } }',
      {
        id: product.id,
      },
    );
    testMatch.same(one.data, { product: { name: 'Tea', countryRecord: { name: 'Türkiye' } } });

    const patched = await run(
      'mutation ($id: String!) { patchProduct(id: $id, price: 12) { price } }',
      {
        id: product.id,
      },
    );
    testMatch.same(patched.data, { patchProduct: { price: 12 } });

    const cloned = await run(
      'mutation ($id: String!) { cloneProduct(id: $id, price: 5) { name price } }',
      { id: product.id },
    );
    testMatch.same(cloned.data, { cloneProduct: { name: 'Tea', price: 5 } });

    const removed = await run('mutation ($id: String!) { removeProduct(id: $id) }', {
      id: product.id,
    });
    testMatch.same(removed.data, { removeProduct: true });
    const gone = await run('query ($id: String!) { product(id: $id) { id } }', { id: product.id });
    testMatch.same(gone.data, { product: null });
    assert.equal(typeof gone.errors?.[0]?.message, 'string');
  });

  test('[entity-t897] patch is a JSON Merge Patch: an argument given as null clears its field, a required one cannot be cleared, an absent one stays', async () => {
    const created = await run(
      'mutation { createProduct(name: "Mate", price: 8, country: { id: "TR" }) { id } }',
    );
    const { id } = created.data?.['createProduct'] as { id: string };
    const cleared = await run(
      'mutation ($id: String!) { patchProduct(id: $id, price: null) { name price countryRecord { name } } }',
      { id },
    );
    assert.equal(cleared.errors, undefined);
    testMatch.same(cleared.data, {
      patchProduct: { name: 'Mate', price: null, countryRecord: { name: 'Türkiye' } },
    });
    const required = await run(
      'mutation ($id: String!) { patchProduct(id: $id, name: null) { name } }',
      { id },
    );
    assert.ok((required.errors?.length ?? 0) > 0);
    const kept = await run('query ($id: String!) { product(id: $id) { name price } }', { id });
    testMatch.same(kept.data, { product: { name: 'Mate', price: null } });
  });

  test('[entity-t442] lists, filters and lookups with paging', async () => {
    await run('mutation { createProduct(name: "Coffee", price: 30) { id } }');
    await run('mutation { createProduct(name: "Cocoa", price: 20) { id } }');
    const list = await run('{ products(limit: 1) { items { name } pagination { limit total } } }');
    testMatch.like(list.data?.['products'], { items: [{}], pagination: { limit: 1 } });

    const filtered = await run(
      '{ productsFilter(where: [{ name: "price", op: GTE, values: [20] }], orderBy: [{ name: "name", direction: "asc" }]) { items { name } } }',
    );
    assert.equal(filtered.errors, undefined);
    testMatch.same(filtered.data, {
      productsFilter: { items: [{ name: 'Cocoa' }, { name: 'Coffee' }] },
    });

    const lookups = await run('{ productLookups { items { id name } } }');
    testMatch.same(
      (lookups.data?.['productLookups'] as { items: { name: string }[] }).items.map((p) => p.name),
      testMatch.someOf(['Coffee', 'Cocoa']),
    );
  });

  test('[entity-t944] products and productsFilter page by page tokens (AIP-158) and count: false', async () => {
    const page = '{ items { name } pagination { limit offset total more nextPageToken } }';
    const first = await run(`{ products(limit: 1, count: false) ${page} }`);
    assert.equal(first.errors, undefined);
    const paging = (first.data?.['products'] as { pagination: Record<string, unknown> }).pagination;
    testMatch.like(paging, { limit: 1, offset: 0, total: null, more: true });
    const token = paging['nextPageToken'];
    assert.equal(typeof token, 'string');
    const second = await run(`query($t: String) { products(limit: 1, pageToken: $t) ${page} }`, {
      t: token,
    });
    assert.equal(second.errors, undefined);
    testMatch.like(second.data?.['products'], { pagination: { total: null, more: true } });

    const sort = 'orderBy: [{ name: "name", direction: "asc" }]';
    const filtered = await run(`{ productsFilter(${sort}, limit: 1) ${page} }`);
    const next = (filtered.data?.['productsFilter'] as { pagination: { nextPageToken: string } })
      .pagination.nextPageToken;
    const after = await run(
      `query($t: String) { productsFilter(${sort}, limit: 1, pageToken: $t) ${page} }`,
      { t: next },
    );
    assert.equal(after.errors, undefined);
    const names = [filtered, after].map(
      (r) => (r.data?.['productsFilter'] as { items: { name: string }[] }).items[0]?.name,
    );
    testMatch.same(names, [...names].sort());
    assert.notEqual(names[0], names[1]);
  });

  test('[entity-t945] a page token of another sort is refused; the lookups answer no token', async () => {
    const first = await run('{ products(limit: 1) { pagination { nextPageToken } } }');
    const token = (first.data?.['products'] as { pagination: { nextPageToken: string } }).pagination
      .nextPageToken;
    const other = await run(
      'query($t: String) { productsFilter(orderBy: [{ name: "name", direction: "desc" }], pageToken: $t) { items { name } } }',
      { t: token },
    );
    assert.ok(other.errors !== undefined && other.errors.length > 0);
    const lookups = await run('{ productLookups(limit: 1) { pagination { nextPageToken } } }');
    testMatch.same(lookups.data, { productLookups: { pagination: { nextPageToken: null } } });
  });

  test('[entity-t443] loads the records of a relation once for every parent', async () => {
    await run(
      'mutation { createProduct(name: "Bread", country: { id: "DE" }, markets: [{ id: "TR" }, { id: "DE" }]) { id } }',
    );
    await run('mutation { createProduct(name: "Salt", country: { id: "TR" }) { id } }');
    const where =
      'where: [{ name: "name", op: IN, values: ["Bread", "Salt"] }], orderBy: [{ name: "name", direction: "asc" }]';
    // The views of the products read their countries too (refs of the current mode).
    countryLoads = 0;
    await run(`{ productsFilter(${where}) { items { name } } }`);
    const baseline = countryLoads;
    countryLoads = 0;
    const result = await run(
      '{ productsFilter(where: [{ name: "name", op: IN, values: ["Bread", "Salt"] }], orderBy: [{ name: "name", direction: "asc" }]) { items { name countryRecord { id } marketsRecord { id } } } }',
    );
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      productsFilter: {
        items: [
          {
            name: 'Bread',
            countryRecord: { id: 'DE' },
            marketsRecord: [{ id: 'TR' }, { id: 'DE' }],
          },
          { name: 'Salt', countryRecord: { id: 'TR' }, marketsRecord: [] },
        ],
      },
    });
    // One load per relation field for both products, besides what the views read.
    assert.equal(countryLoads - baseline, 2);
  });
});

describe('revisions', () => {
  test('[entity-t790] an entity that requires the revision refuses replace, patch and remove without one; with one they write', async () => {
    const created = await run('mutation { createMemo(text: "Draft") { id } }');
    const id = (created.data?.['createMemo'] as { id: string }).id;
    for (const write of [
      'mutation ($id: String!) { patchMemo(id: $id, text: "X") { text } }',
      'mutation ($id: String!) { replaceMemo(id: $id, text: "X") { text } }',
      'mutation ($id: String!) { removeMemo(id: $id) }',
    ]) {
      const refused = await run(write, { id });
      assert.match(refused.errors?.[0]?.message ?? '', /must name the revision/);
    }
    const patched = await run(
      'mutation ($id: String!) { patchMemo(id: $id, revision: 1, text: "Two") { text _revision } }',
      { id },
    );
    testMatch.same(patched.data, { patchMemo: { text: 'Two', _revision: 2 } });
    // A stale revision deletes nothing; the current one deletes.
    const stale = await run('mutation ($id: String!) { removeMemo(id: $id, revision: 1) }', { id });
    assert.equal(typeof stale.errors?.[0]?.message, 'string');
    const removed = await run('mutation ($id: String!) { removeMemo(id: $id, revision: 2) }', {
      id,
    });
    testMatch.same(removed.data, { removeMemo: true });
  });
});
