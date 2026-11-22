import { afterAll, beforeAll, beforeEach, describe, test, vi, type MockInstance } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Container, DeveloperError, Field, PipelineSettings, settings } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryEntityStore, MemoryStoreCollection } from '@leyyo/entity/testing';
import {
  Entity,
  entityContext,
  entityStores,
  Enum,
  InPair,
  pairSources,
  Relation,
  RelationSettings,
  Repo,
  repositories,
  type EntityDocument,
  type RemotePairSource,
} from '@leyyo/entity';
import type { Pair } from '@leyyo/entity-types';
import { EntityResolver, pairTypes } from '@leyyo/entity-graphql';
import { graphqlEngine, GraphqlResolver, type GraphqlRuntime } from '@leyyo/graphql';
import { BikeCategoryItems, veloBrands, veloFqns, veloModels } from '@leyyo/test-velo';
import { printSchema } from 'graphql';

// The catalog service of Velo: bikes and their models are its own, the brands belong to the
// supplier service and are read through its remote.

/** A brand of another service: read through its remote only. */
@Entity(veloFqns.brand, { mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText') id!: string;
  @Field('leyyo.core.PlainText') name!: string;
}

@Entity(veloFqns.model, { mode: 'current' })
class BikeModel {
  @Field('leyyo.core.PlainText') id!: string;
  @Field('leyyo.core.PlainText') name!: string;
  @Field('object | undefined') @Relation(() => Brand, { inPortion: true }) brand?: unknown;
  @Field('object | undefined') @Enum(BikeCategoryItems, { inPortion: true }) category?: unknown;
}

@Entity(veloFqns.bike, { mode: 'current' })
class Bike {
  @Field('leyyo.core.PlainText') id!: string;
  @Field('leyyo.core.PlainText') @InPair('name') frameNumber!: string;
  @Field('object | undefined') @Relation(() => Brand) brand?: unknown;
  @Field('object | undefined') @Relation(() => BikeModel) model?: unknown;
  @Field('object[] | undefined') @Relation(() => BikeModel, { isMany: true }) fits?: unknown;
  @Field('object | undefined') @Enum(BikeCategoryItems) category?: unknown;
  @Field('object[] | undefined') @Enum(BikeCategoryItems, { isMany: true }) uses?: unknown;
}

@GraphqlResolver(Bike)
class BikeResolver extends EntityResolver(Bike) {}

/** Three brands of the dictionary, two models each. */
const BRANDS = veloBrands.slice(0, 3);
const MODELS = BRANDS.flatMap((b) => veloModels.filter((m) => m.brand === b.id).slice(0, 2));

/** The brands the supplier service has, by id; a test takes one away. */
const remoteBrands = new Map(BRANDS.map((b) => [b.id, b.name]));
/** The calls of the remote: the route and the ids of each. */
const remoteCalls: { route: string; ids: string[] }[] = [];
const brandRemote: RemotePairSource = {
  pairsOf: ({ ids }) => {
    remoteCalls.push({ route: 'pairsOf', ids });
    const items: Pair[] = ids.flatMap((id) => {
      const name = remoteBrands.get(id);
      return name === undefined ? [] : [{ id, name }];
    });
    return Promise.resolve({ items });
  },
  portionsOf: ({ ids }) => {
    remoteCalls.push({ route: 'portionsOf', ids });
    const items: EntityDocument[] = ids.flatMap((id) => (remoteBrands.has(id) ? [{ id }] : []));
    return Promise.resolve({ items });
  },
};

/** The reads of the store that are counted. */
const READS = ['get', 'getMany', 'find', 'count'] as const;
const spies = new Map<(typeof READS)[number], MockInstance>();

/** The reads of the store since the last clear, by collection and method: `models.getMany`. */
function storeReads(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [method, spy] of spies) {
    for (const context of spy.mock.contexts as MemoryStoreCollection[]) {
      const key = `${context.name}.${method}`;
      out[key] = (out[key] ?? 0) + 1;
    }
  }
  return out;
}

let runtime: GraphqlRuntime;
let bikes: Repo;
let bikeIds: string[] = [];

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
  await MemoryEntityStore.create().attach().connect();
  entityContext.use({ user: () => 'u1', language: () => 'en' });
  pairSources.remote(Brand, brandRemote);
  const models = new (class extends Repo {
    constructor() {
      super(BikeModel, { collection: 'models', ids: 'given' });
    }
  })();
  bikes = new (class extends Repo {
    constructor() {
      super(Bike, { collection: 'bikes' });
    }
  })();
  for (const m of MODELS) {
    await models.insert({
      id: m.id,
      name: m.name,
      brand: { id: m.brand },
      category: { id: 'road' },
    });
  }
  // Six bikes of three brands, two of each, each with its model.
  bikeIds = [];
  for (const [index, m] of [...MODELS].entries()) {
    const bike = await bikes.insert({
      frameNumber: `VL-2026-${String(index + 1).padStart(6, '0')}`,
      brand: { id: m.brand },
      model: { id: m.id },
      fits: [{ id: m.id }],
      category: { id: 'gravel' },
      uses: [{ id: 'city' }, { id: 'touring' }],
    });
    bikeIds.push(String(bike['id']));
  }
  runtime = graphqlEngine.create({
    resolvers: [BikeResolver],
    container: new Container({ classes: [BikeResolver] }),
    pipeline: new PipelineSettings(),
  });
});

beforeEach(() => {
  // No pair is kept, so every read goes to its source: the counts are those of a cold pair cache.
  settings.$testSet(RelationSettings, { pairCacheTtlMs: 0 });
});

afterAll(() => {
  entityStores.$testReset();
  repositories.$testReset();
  pairSources.$testReset();
  entityContext.$testReset();
  settings.$testReset();
  config.$testReset();
});

/** The block of one type in the SDL, e.g. `type BikePair implements Pair { ... }`. */
function block(sdl: string, head: string): string {
  const start = sdl.indexOf(`${head} {`);
  assert.ok(start >= 0, head);
  return sdl.slice(start, sdl.indexOf('}', start) + 1);
}

describe('schema', () => {
  test('[entity-t444] one interface Pair, a pair type per entity, relations typed as their pairs', () => {
    const sdl = printSchema(runtime.schema);
    assert.equal(
      block(sdl, 'interface Pair'),
      'interface Pair {\n  id: ID!\n  name: String!\n  icon: String\n  color: String\n  bgColor: String\n  url: String\n}',
    );
    // Nothing tells a related record that is gone from one that never existed.
    assert.ok(!sdl.includes('isDeleted'));
    // A relation of the model's portion is a field of its pair type.
    assert.ok(block(sdl, 'type BikeModelPair implements Pair').includes('  brand: BrandPair\n'));
    const bike = block(sdl, 'type Bike');
    for (const field of [
      '  brand: BrandPair\n',
      '  model: BikeModelPair\n',
      '  fits: [BikeModelPair!]\n',
      '  brandRecord: Brand\n',
      '  category: BikeCategoryPair\n',
      '  uses: [BikeCategoryPair!]\n',
    ]) {
      assert.ok(bike.includes(field), field);
    }
    assert.ok(sdl.includes('  bikePair(id: String!): BikePair\n'));
    assert.ok(sdl.includes('  bikePairsOf(\n'));
    assert.ok(sdl.includes('): BikePairHttpList\n'));
  });
});

describe('pairs', () => {
  test('[entity-t445] pairsOf answers the pairs of the ids in their order, without missing ones', async () => {
    const [first, second, third] = bikeIds;
    const result = await run(
      'query ($ids: [String!]!) { bikePairsOf(ids: $ids) { items { id name } pagination { limit total } } }',
      { ids: [third, 'gone', first, second] },
    );
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      bikePairsOf: {
        items: [
          { id: third, name: 'VL-2026-000003' },
          { id: first, name: 'VL-2026-000001' },
          { id: second, name: 'VL-2026-000002' },
        ],
        pagination: { limit: null, total: null },
      },
    });
  });

  test('[entity-t446] pairsOf takes at most 1000 ids', async () => {
    const ids = Array.from({ length: 1001 }, (_, i) => `bike-${String(i)}`);
    const result = await run(
      'query ($ids: [String!]!) { bikePairsOf(ids: $ids) { items { id } } }',
      {
        ids,
      },
    );
    testMatch.same(result.data, { bikePairsOf: null });
    assert.equal(result.errors?.length, 1);
  });

  test('[entity-t447] pair answers one pair; a missing record is an error', async () => {
    const one = await run('query ($id: String!) { bikePair(id: $id) { __typename id name } }', {
      id: bikeIds[0],
    });
    testMatch.same(one.data, {
      bikePair: { __typename: 'BikePair', id: bikeIds[0], name: 'VL-2026-000001' },
    });
    const gone = await run('{ bikePair(id: "gone") { id } }');
    testMatch.same(gone.data, { bikePair: null });
    assert.equal(gone.errors?.length, 1);
  });

  test('[entity-t448] a relation is its pair, nested relations too; one fragment reads any pair', async () => {
    const result = await run(
      `query ($id: String!) {
        bike(id: $id) {
          brand { ...short }
          model { ...short brand { ...short } }
          fits { __typename name }
        }
      }
      fragment short on Pair { id name }`,
      { id: bikeIds[0] },
    );
    assert.equal(result.errors, undefined);
    const [brand] = BRANDS;
    const [model] = MODELS;
    testMatch.same(result.data, {
      bike: {
        brand: { id: brand?.id, name: brand?.name },
        model: { id: model?.id, name: model?.name, brand: { id: brand?.id, name: brand?.name } },
        fits: [{ __typename: 'BikeModelPair', name: model?.name }],
      },
    });
  });

  test('[entity-t449] a related record that is gone is named by its id, like one that never existed', async () => {
    const [, , last] = BRANDS;
    remoteBrands.delete(last?.id ?? '');
    try {
      const result = await run('query ($id: String!) { bike(id: $id) { brand { id name } } }', {
        id: bikeIds[5],
      });
      testMatch.same(result.data, {
        bike: { brand: { id: last?.id, name: `?${last?.id ?? ''}` } },
      });
    } finally {
      remoteBrands.set(last?.id ?? '', last?.name ?? '');
    }
  });
});

describe('reads', () => {
  beforeEach(() => {
    // Spies of this test only: the config restores the mocks after each test.
    for (const method of READS) {
      spies.set(method, vi.spyOn(MemoryStoreCollection.prototype, method));
    }
    remoteCalls.length = 0;
  });

  test('[entity-t450] N bikes of M brands: one page, one read per target entity, none per bike', async () => {
    const result = await run(
      '{ bikes(limit: 10) { items { brand { name } model { name brand { name } } fits { name } } } }',
    );
    assert.equal(result.errors, undefined);
    const items = (result.data?.['bikes'] as { items: unknown[] }).items;
    assert.equal(items.length, 6);
    // The page (its records and its total), then the models once: brand, model and fits of all
    // six bikes, and the brands nested in the models, are read once per target entity.
    testMatch.same(storeReads(), {
      'bikes.find': 1,
      'bikes.count': 1,
      'models.getMany': 1,
    });
    // The three brands of the six bikes in one call of the remote.
    testMatch.same(
      remoteCalls.map((c) => ({ route: c.route, ids: [...c.ids].sort() })),
      [{ route: 'pairsOf', ids: BRANDS.map((b) => b.id).sort() }],
    );
  });

  test('[entity-t451] the full record of a relation is one more read per field for all the parents', async () => {
    const result = await run(
      '{ bikes(limit: 10) { items { model { name } modelRecord { id } } } }',
    );
    assert.equal(result.errors, undefined);
    testMatch.same(storeReads(), {
      'bikes.find': 1,
      'bikes.count': 1,
      // The pairs of the views, then the records of modelRecord.
      'models.getMany': 2,
    });
  });
});

describe('enums', () => {
  test('[entity-t452] an enum list has its own pair type with the key as ID', () => {
    const sdl = printSchema(runtime.schema);
    assert.equal(
      block(sdl, 'type BikeCategoryPair implements Pair'),
      'type BikeCategoryPair implements Pair {\n  id: ID!\n  name: String!\n  icon: String\n  color: String\n  bgColor: String\n  url: String\n}',
    );
    // An enum of a portion is a field of its pair type.
    assert.ok(
      block(sdl, 'type BikeModelPair implements Pair').includes('  category: BikeCategoryPair\n'),
    );
    assert.equal(pairTypes.ofEnum(BikeCategoryItems), pairTypes.ofEnum(BikeCategoryItems));
  });

  test('[entity-t453] enum fields answer the pairs the views fill', async () => {
    const result = await run(
      `query ($id: String!) {
        bike(id: $id) {
          category { __typename id name }
          uses { id }
          model { category { id } }
        }
      }`,
      { id: bikeIds[0] },
    );
    assert.equal(result.errors, undefined);
    const bike = result.data?.['bike'] as Record<string, Record<string, unknown> | undefined>;
    const category = bike['category'] ?? {};
    testMatch.like(category, { __typename: 'BikeCategoryPair', id: 'gravel' });
    assert.equal(typeof category['name'], 'string');
    testMatch.same(bike['uses'], [{ id: 'city' }, { id: 'touring' }]);
    testMatch.same(bike['model'], { category: { id: 'road' } });
  });

  test('[entity-t454] an enum list without an FQN is a developer error', () => {
    assert.throws(() => pairTypes.ofEnum(['a', 'b']), DeveloperError);
  });
});
