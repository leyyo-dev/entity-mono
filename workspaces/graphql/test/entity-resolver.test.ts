import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config, Container, DeveloperError, Field, PipelineSettings } from '@leyyo/core';
import { documents } from '@leyyo/document';
import { MemoryDocumentStore } from '@leyyo/document/testing';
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
import { EntityResolver } from '@leyyo/entity-graphql';
import { graphqlEngine, GraphqlResolver, type GraphqlRuntime } from '@leyyo/graphql';
import { printSchema } from 'graphql';

@Entity('test.graphql.Country', { mode: 'current' })
class Country {
  @Field('text') id!: string;
  @Field('text') name!: string;
}

@Entity('test.graphql.Product', { mode: 'current' })
class Product {
  @Field('text') id!: string;
  @Field('text') @Filterable() @Sortable() @Clonable() name!: string;
  @Field('integer | undefined') @Filterable() price?: number;
  @Field('object | undefined') @Relation(() => Country) country?: unknown;
  @Field('object[] | undefined') @Relation(() => Country, { isMany: true }) markets?: unknown;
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
class ProductResolver extends EntityResolver(Product) {}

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
  config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
  await MemoryDocumentStore.create().attach().connect();
  entityContext.use({ user: () => 'u1' });
  const countries = new CountryRepo();
  const getMany = countries.getMany.bind(countries);
  countries.getMany = (ids) => {
    countryLoads++;
    return getMany(ids);
  };
  new ProductRepo();
  await countries.insert({ id: 'TR', name: 'Türkiye' });
  await countries.insert({ id: 'DE', name: 'Germany' });
  runtime = graphqlEngine.create({
    resolvers: [ProductResolver],
    container: new Container({ classes: [ProductResolver] }),
    pipeline: new PipelineSettings(),
  });
});

afterAll(() => {
  documents.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  config.$testReset();
});

describe('[1.1] schema', () => {
  it('[1.1.1] has the standard fields of the entity under its names', () => {
    const sdl = printSchema(runtime.schema);
    expect(sdl).toContain('  product(id: String!): Product\n');
    expect(sdl).toContain('  products(limit: Int! = 20, offset: Int! = 0): ProductHttpList\n');
    expect(sdl).toContain('productsFilter(');
    expect(sdl).toContain('where: [FilterConditionInput!]');
    expect(sdl).toContain('productPairs(');
    for (const mutation of [
      'createProduct',
      'replaceProduct',
      'patchProduct',
      'removeProduct',
      'cloneProduct',
    ]) {
      expect(sdl).toContain(`  ${mutation}(`);
    }
    expect(sdl).toContain('  countryRecord: Country\n');
    expect(sdl).toContain('  marketsRecord: [Country!]\n');
    expect(sdl).toContain('  op: FilterOp!');
    expect(sdl).toContain('NOT_EQ');
  });

  it('[1.1.2] relations and enums need @Field to be served', () => {
    @Entity('test.graphql.Loose', { mode: 'current' })
    class Loose {
      @Field('text') id!: string;
      @Relation(() => Country) country!: unknown;
    }
    let error: unknown;
    try {
      EntityResolver(Loose);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DeveloperError);
    expect((error as DeveloperError).code).toBe('leyyo.entity.graphql.missing-field-type');
  });
});

describe('[1.2] operations', () => {
  it('[1.2.1] creates, reads, patches, clones and removes a record', async () => {
    const created = await run(
      'mutation ($name: String!) { createProduct(name: $name, price: 10, country: { id: "TR" }) { id name price } }',
      { name: 'Tea' },
    );
    expect(created.errors).toBeUndefined();
    const product = created.data?.['createProduct'] as { id: string };
    expect(product).toMatchObject({ name: 'Tea', price: 10 });

    const one = await run(
      'query ($id: String!) { product(id: $id) { name countryRecord { name } } }',
      {
        id: product.id,
      },
    );
    expect(one.data).toEqual({ product: { name: 'Tea', countryRecord: { name: 'Türkiye' } } });

    const patched = await run(
      'mutation ($id: String!) { patchProduct(id: $id, price: 12) { price } }',
      {
        id: product.id,
      },
    );
    expect(patched.data).toEqual({ patchProduct: { price: 12 } });

    const cloned = await run(
      'mutation ($id: String!) { cloneProduct(id: $id, price: 5) { name price } }',
      { id: product.id },
    );
    expect(cloned.data).toEqual({ cloneProduct: { name: 'Tea', price: 5 } });

    const removed = await run('mutation ($id: String!) { removeProduct(id: $id) }', {
      id: product.id,
    });
    expect(removed.data).toEqual({ removeProduct: true });
    const gone = await run('query ($id: String!) { product(id: $id) { id } }', { id: product.id });
    expect(gone.data).toEqual({ product: null });
    expect(gone.errors?.[0]?.message).toBeTypeOf('string');
  });

  it('[1.2.2] lists, filters and pairs with paging', async () => {
    await run('mutation { createProduct(name: "Coffee", price: 30) { id } }');
    await run('mutation { createProduct(name: "Cocoa", price: 20) { id } }');
    const list = await run('{ products(limit: 1) { items { name } pagination { limit total } } }');
    expect(list.data?.['products']).toMatchObject({ items: [{}], pagination: { limit: 1 } });

    const filtered = await run(
      '{ productsFilter(where: [{ name: "price", op: GTE, values: [20] }], orderBy: [{ name: "name", direction: "asc" }]) { items { name } } }',
    );
    expect(filtered.errors).toBeUndefined();
    expect(filtered.data).toEqual({
      productsFilter: { items: [{ name: 'Cocoa' }, { name: 'Coffee' }] },
    });

    const pairs = await run('{ productPairs { items { id name } } }');
    expect(
      (pairs.data?.['productPairs'] as { items: { name: string }[] }).items.map((p) => p.name),
    ).toEqual(expect.arrayContaining(['Coffee', 'Cocoa']));
  });

  it('[1.2.3] loads the records of a relation once for every parent', async () => {
    await run(
      'mutation { createProduct(name: "Bread", country: { id: "DE" }, markets: [{ id: "TR" }, { id: "DE" }]) { id } }',
    );
    await run('mutation { createProduct(name: "Salt", country: { id: "TR" }) { id } }');
    const where =
      'where: [{ name: "name", op: IN, values: ["Bread", "Salt"] }], orderBy: [{ name: "name", direction: "asc" }]';
    // The views of the products read their countries too (portions of the current mode).
    countryLoads = 0;
    await run(`{ productsFilter(${where}) { items { name } } }`);
    const baseline = countryLoads;
    countryLoads = 0;
    const result = await run(
      '{ productsFilter(where: [{ name: "name", op: IN, values: ["Bread", "Salt"] }], orderBy: [{ name: "name", direction: "asc" }]) { items { name countryRecord { id } marketsRecord { id } } } }',
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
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
    expect(countryLoads - baseline).toBe(2);
  });
});
