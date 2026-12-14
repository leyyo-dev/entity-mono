import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { asl, Field } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  InLookup,
  lookupSources,
  Polymorphic,
  queryFilters,
  Relation,
  Repo,
  repositories,
  type QueryFilterAnswer,
} from '@leyyo/entity';
import { recordStores, StoreCollection } from '@leyyo/record';

// The lookups the views fill go through the caller's query filter of their target (entity-689):
// a related record the filter hides is named by its id only, as a gone one.

@Entity('test.lookup-filter.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InLookup('name')
  name!: string;
}

@Entity('test.lookup-filter.Brand', {
  mode: 'current',
  lookup: { color: { from: ['id'], compute: () => '#2e7d32' } },
})
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InLookup('name')
  name!: string;
  @Field('object | undefined')
  @Relation(() => Country, { inRef: true })
  country?: unknown;
}

/** An entity the query filter never restricts. */
@Entity('test.lookup-filter.Maker', { mode: 'current' })
class Maker {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InLookup('name')
  name!: string;
}

@Entity('test.lookup-filter.Bike', { mode: 'current' })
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
  @Relation(() => Maker)
  maker?: unknown;
  @Field('object | undefined')
  @Polymorphic()
  about?: unknown;
}

const repo = (cls: abstract new () => unknown, collection: string): Repo =>
  new (class extends Repo {
    constructor() {
      super(cls, { collection, ids: 'given' });
    }
  })();

let bikes: Repo;
/** What the filter answers for brands in the test that runs; `undefined` restricts nothing. */
let brandAnswer: QueryFilterAnswer;
/** The query of the ids only: the visibility check of the views. */
const isIdCheck = (query: unknown): boolean =>
  JSON.stringify((query as { select?: unknown }).select) === '["id"]';

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ language: () => 'en' });
  const countries = repo(Country, 'countries');
  const brands = repo(Brand, 'brands');
  const makers = repo(Maker, 'makers');
  bikes = repo(Bike, 'bikes');
  await countries.insert({ id: 'TR', name: 'Türkiye' });
  await brands.insert({ id: 'b-open', name: 'Open Cycles', country: { id: 'TR' } });
  await brands.insert({ id: 'b-hidden', name: 'Hidden Works', country: { id: 'TR' } });
  await brands.insert({ id: 'b-other', name: 'Other Hidden', country: { id: 'TR' } });
  await makers.insert({ id: 'm-1', name: 'Forge' });
  for (const [id, brand] of [
    ['k-1', 'b-open'],
    ['k-2', 'b-hidden'],
    ['k-3', 'b-open'],
    ['k-4', 'b-other'],
  ] as const) {
    await bikes.insert({
      id,
      model: id,
      brand: { id: brand },
      maker: { id: 'm-1' },
      about: { entity: 'test.lookup-filter.Brand', id: brand },
    });
  }
  queryFilters.use(({ entity, use }) =>
    entity === 'test.lookup-filter.Brand' && use !== 'write' ? brandAnswer : undefined,
  );
});

afterEach(() => {
  brandAnswer = undefined;
  vi.restoreAllMocks();
});

afterAll(() => {
  queryFilters.$testReset();
  recordStores.$testReset();
  repositories.$testReset();
  lookupSources.$testReset();
  entityContext.$testReset();
});

const HIDE: QueryFilterAnswer = [{ path: 'id', op: 'in', values: ['b-open'] }];

/** The full lookup of the visible brand, with the country its ref keeps. */
const OPEN = {
  id: 'b-open',
  name: 'Open Cycles',
  color: '#2e7d32',
  country: { id: 'TR', name: 'Türkiye' },
};

describe('lookups under the query filter of their target', () => {
  test('[entity-t690] a hidden related record is named by its id only in a single read; a visible one keeps its lookup', async () => {
    brandAnswer = HIDE;
    await asl.run('http', async () => {
      // The lookup cache is warm with the hidden brand: it is per isolation, never per caller.
      const hidden = await bikes.viewOf(await bikes.get('k-2'));
      testMatch.same(hidden['brand'], { id: 'b-hidden', name: '?b-hidden' });
      testMatch.same(hidden['about'], {
        entity: 'test.lookup-filter.Brand',
        id: 'b-hidden',
        name: '?b-hidden',
      });
      const shown = await bikes.viewOf(await bikes.get('k-1'));
      testMatch.same(shown['brand'], OPEN);
    });
  });

  test('[entity-t691] a list names each hidden related record by its id, with one query of ids per target entity', async () => {
    brandAnswer = HIDE;
    await asl.run('http', async () => {
      const docs = (await bikes.list({ orderBy: [{ name: 'id', direction: 'asc' }] })).items;
      const finds = vi.spyOn(StoreCollection.prototype, 'find');
      const views = await bikes.views(docs);
      // Brand is asked once for the page (brand and about share the target); Maker has no filter.
      assert.equal(finds.mock.calls.filter(([q]) => isIdCheck(q)).length, 1);
      testMatch.same(
        views.map((v) => v['brand']),
        [OPEN, { id: 'b-hidden', name: '?b-hidden' }, OPEN, { id: 'b-other', name: '?b-other' }],
      );
      testMatch.same(
        views.map((v) => v['maker']),
        views.map(() => ({ id: 'm-1', name: 'Forge' })),
      );
    });
  });

  test('[entity-t692] without a filter, without a caller and with none: no query, or everything hidden', async () => {
    const finds = vi.spyOn(StoreCollection.prototype, 'find');
    const doc = await bikes.get('k-2');
    await asl.run('http', async () => {
      testMatch.like((await bikes.viewOf(doc))['brand'], { name: 'Hidden Works' });
    });
    // The system (a job, no caller) sees every related record of its isolation.
    brandAnswer = HIDE;
    testMatch.like((await bikes.viewOf(doc))['brand'], { name: 'Hidden Works' });
    assert.equal(finds.mock.calls.filter(([q]) => isIdCheck(q)).length, 0);
    brandAnswer = 'none';
    await asl.run('http', async () => {
      const view = await bikes.viewOf(await bikes.get('k-1'));
      testMatch.same(view['brand'], { id: 'b-open', name: '?b-open' });
      testMatch.same(view['maker'], { id: 'm-1', name: 'Forge' });
    });
    assert.equal(finds.mock.calls.filter(([q]) => isIdCheck(q)).length, 0);
  });
});
