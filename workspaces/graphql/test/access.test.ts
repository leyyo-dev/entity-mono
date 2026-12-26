import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  asl,
  config,
  Container,
  defineCheck,
  Field,
  ForbiddenError,
  PipelineSettings,
  registry,
  token,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  Enum,
  InLookup,
  lookupSources,
  queryFilters,
  Relation,
  Repo,
  repositories,
  type EntityDocument,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { EntityResolver, type IdInput } from '@leyyo/entity-graphql';
import { graphqlEngine, GraphqlResolver, type GraphqlRuntime } from '@leyyo/graphql';
import { BikeCategoryItems } from '@leyyo/test-velo';

// A class guard on an entity resolver (finding graphql-229): it covers the resolver's own
// operations; the generated lookup fields follow the access of their parent.

const USER = token<string>('access_test.User');

/** A class guard as `@Authenticate` of a security package: refuses a call without a user. */
const guardDef = defineCheck({
  fqn: 'access_test.Guard',
  contexts: ['graphql'],
  tags: ['security'],
  failure: ForbiddenError,
});
guardDef.setCallback(() => asl.find(USER) !== undefined);
const Guard = guardDef.factory(() => guardDef.decorate());

/** `@Public` of a security package: the handler compiler finds it by the tag `opens-security`. */
const publicDef = registry.define({
  fqn: 'access_test.Public',
  targets: ['class', 'method'],
  tags: ['security', 'opens-security'],
});
const Public = publicDef.factory(() => publicDef.decorate());

@Entity('accesstest.Brand', { mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InLookup('name')
  name!: string;
}

@Entity('accesstest.Bike', { mode: 'current' })
class Bike {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InLookup('name')
  model!: string;
  @Field('object | undefined')
  @Relation(() => Brand)
  brand?: unknown;
  @Field('object | undefined')
  @Enum(BikeCategoryItems)
  category?: unknown;
}

@GraphqlResolver(Bike)
@Guard()
class BikeResolver extends EntityResolver(Bike, { records: ['brand'] }) {
  /** Everyone reads a bike; the rest of the resolver is behind the class guard. */
  @Public()
  override one(input: IdInput): Promise<EntityDocument> {
    return super.one(input);
  }
}

/** The brand the query filter hides from every caller but `desk`. */
const HIDDEN = 'b-hidden';

let runtime: GraphqlRuntime;

async function run(
  query: string,
  user?: string,
): Promise<{
  data?: Record<string, unknown> | null;
  errors?: readonly { extensions?: unknown }[];
}> {
  const result = await runtime.execute({ query }, (ctx) => {
    if (user !== undefined) {
      ctx.set(USER, user);
    }
  });
  return result;
}

beforeAll(async () => {
  config.load({ sources: [testTool.source()] });
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1', language: () => 'en' });
  const brands = new (class extends Repo {
    constructor() {
      super(Brand, { collection: 'brands', ids: 'given' });
    }
  })();
  const bikes = new (class extends Repo {
    constructor() {
      super(Bike, { collection: 'bikes', ids: 'given' });
    }
  })();
  await brands.insert({ id: 'b-open', name: 'Open Cycles' });
  await brands.insert({ id: HIDDEN, name: 'Hidden Works' });
  await bikes.insert({
    id: 'k-1',
    model: 'Rover',
    brand: { id: 'b-open' },
    category: { id: 'road' },
  });
  await bikes.insert({
    id: 'k-2',
    model: 'Shade',
    brand: { id: HIDDEN },
    category: { id: 'road' },
  });
  queryFilters.use(({ entity, use }) =>
    entity === 'accesstest.Brand' && use !== 'write' && asl.find(USER) !== 'desk'
      ? [{ path: 'id', op: 'not-eq', values: [HIDDEN] }]
      : undefined,
  );
  runtime = graphqlEngine.create({
    resolvers: [BikeResolver],
    container: new Container({ classes: [BikeResolver] }),
    pipeline: new PipelineSettings(),
  });
});

afterAll(() => {
  queryFilters.$testReset();
  recordStores.$testReset();
  repositories.$testReset();
  lookupSources.$testReset();
  entityContext.$testReset();
  config.$testReset();
});

describe('a class guard on an entity resolver', () => {
  test('[entity-t679] an item read by everyone answers with its lookups; the guard still covers the own operations and the record fields', async () => {
    const read = await run('{ bike(id: "k-1") { model brand { id name } category { id } } }');
    assert.equal(read.errors, undefined);
    testMatch.same(read.data, {
      bike: {
        model: 'Rover',
        brand: { id: 'b-open', name: 'Open Cycles' },
        category: { id: 'road' },
      },
    });
    // The list and the record field read on their own: the class guard refuses an anonymous caller.
    const list = await run('{ bikes { items { model } } }');
    testMatch.like(list.errors?.[0]?.extensions, { status: 403 });
    const record = await run('{ bike(id: "k-1") { model brandRecord { name } } }');
    testMatch.like(record.errors?.[0]?.extensions, { status: 403 });
    const signed = await run('{ bike(id: "k-1") { brandRecord { name } } }', 'ada');
    assert.equal(signed.errors, undefined);
    testMatch.same(signed.data, { bike: { brandRecord: { name: 'Open Cycles' } } });
  });

  test('[entity-t680] a related record the query filter hides stays hidden behind the record field', async () => {
    const hidden = await run('{ bike(id: "k-2") { model brandRecord { name } } }', 'ada');
    assert.equal(hidden.errors, undefined);
    testMatch.same(hidden.data, { bike: { model: 'Shade', brandRecord: null } });
    const desk = await run('{ bike(id: "k-2") { brandRecord { name } } }', 'desk');
    testMatch.same(desk.data, { bike: { brandRecord: { name: 'Hidden Works' } } });
  });

  test('[entity-t693] the lookup of a related record the query filter hides names it by its id only', async () => {
    const hidden = await run('{ bike(id: "k-2") { brand { id name } } }', 'ada');
    assert.equal(hidden.errors, undefined);
    testMatch.same(hidden.data, {
      bike: { brand: { id: HIDDEN, name: `?${HIDDEN}` } },
    });
    // Anonymous, through the open `one`: the same filter.
    const open = await run('{ bike(id: "k-2") { brand { name } } }');
    testMatch.same(open.data, { bike: { brand: { name: `?${HIDDEN}` } } });
    const desk = await run('{ bike(id: "k-2") { brand { id name } } }', 'desk');
    testMatch.same(desk.data, { bike: { brand: { id: HIDDEN, name: 'Hidden Works' } } });
  });
});
