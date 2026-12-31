import { afterAll, beforeAll, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, hub } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { brokerHubTopics, brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import { recordStores } from '@leyyo/record';
import type { Outbox } from '@leyyo/outbox';
import {
  Entity,
  entityContext,
  EntityWorker,
  Enum,
  Filterable,
  Polymorphic,
  polymorphicParents,
  Relation,
  repositories,
  Rollup,
  type Repo,
} from '@leyyo/entity';
import { EntityOutbox } from '@leyyo/entity/outbox';
import { drainOutbox, repoOf } from '@leyyo/entity/testing';
import { openStores, SETUP_TIMEOUT_MS, useStoreRun } from './stores.ts';

// A source whose ids are numbers (`ids: 'counter'`): an event names it as a text, the refs of its
// owners hold the number.

const DEPOT = 'test.numeric.Depot';
// leyyo-define:literal
const RegionItems = ['europe', 'asia'] as const;
// leyyo-define:literal
const GoodsItems = ['food', 'paper'] as const;

@Entity(DEPOT, { isolation: ['tenant'], mode: 'current' })
class Depot {
  @Field('number')
  id!: number;
  @Field('object')
  @Enum(RegionItems, { inRef: true })
  region!: { id: string };
  @Field('object[] | undefined')
  @Enum(GoodsItems, { inRef: true, isMany: true })
  goods?: { id: string }[];
  @Field('number | undefined')
  @Rollup(() => Van, { via: 'depot', fn: 'count', when: 'always' })
  vanCount?: number;
  @Field('number | undefined')
  @Rollup(() => Van, { via: 'depot', fn: 'count' })
  vansNow?: number;
}

@Entity('test.numeric.Van', { isolation: ['tenant'], mode: 'current' })
class Van {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Depot, { inRef: true, onDelete: 'mark' })
  @Filterable()
  depot!: { id: number };
}

/** Holds the depot in a nested ref (`van.depot`). */
@Entity('test.numeric.Trip', { isolation: ['tenant'], mode: 'current' })
class Trip {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Van)
  van!: { id: string };
}

@Entity('test.numeric.Route', { isolation: ['tenant'], mode: 'current' })
class Route {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object[]')
  @Relation(() => Depot, { isMany: true, onDelete: 'mark' })
  depots!: { id: number }[];
}

@Entity('test.numeric.Parcel', { isolation: ['tenant'], mode: 'current' })
class Parcel {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Depot, { onDelete: 'cascade' })
  depot!: { id: number };
}

@Entity('test.numeric.Remark', { isolation: ['tenant'] })
class Remark {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Polymorphic({ role: 'parent', targets: () => [Depot] })
  subject!: string;
}

/** Its ids are given texts, also ones that look like numbers. */
@Entity('test.numeric.Bay', { isolation: ['tenant'], mode: 'current' })
class Bay {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.numeric.Crate', { isolation: ['tenant'], mode: 'current' })
class Crate {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Bay, { onDelete: 'cascade' })
  bay!: { id: string };
}

let depots: Repo;
let bays: Repo;
let crates: Repo;
let vans: Repo;
let trips: Repo;
let routes: Repo;
let parcels: Repo;
let remarks: Repo;
let relay: Outbox;
let broker: BrokerMemory;
let worker: EntityWorker;
let closeStores: () => Promise<void>;
/** The depot of the test and another one, which no job may touch. */
let id: number;
let other: number;

/** Lets the worker handle what waits in the outbox, until nothing is left. */
async function settle(): Promise<void> {
  await drainOutbox(relay, () => broker.drain());
}

useStoreRun();

beforeAll(async () => {
  closeStores = await openStores(
    [
      'depots',
      'vans',
      'trips',
      'routes',
      'parcels',
      'remarks',
      'bays',
      'crates',
      'leyyo_broker_outbox',
    ],
    'numeric',
  );
  broker = BrokerMemory.create().configure({}).attach();
  await broker.connect();
  relay = EntityOutbox.create('relay-1').configure({ broker }).attach();
  hub.useTopics(brokerHubTopics(broker));
  await hub.start();
  entityContext.use({ isolation: { tenant: () => 't1' } });
  depots = repoOf(Depot, { collection: 'depots', ids: 'counter' });
  vans = repoOf(Van, { collection: 'vans' });
  trips = repoOf(Trip, { collection: 'trips' });
  routes = repoOf(Route, { collection: 'routes' });
  parcels = repoOf(Parcel, { collection: 'parcels' });
  remarks = repoOf(Remark, { collection: 'remarks' });
  bays = repoOf(Bay, { collection: 'bays', ids: 'given' });
  crates = repoOf(Crate, { collection: 'crates' });
  worker = new EntityWorker({ purgesTrash: false, batchSize: 2 });
  await worker.start();
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  await worker.stop();
  await hub.stop();
  hub.$testReset();
  await closeStores();
  recordStores.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

beforeEach(async () => {
  id = (await depots.insert({ region: { id: 'europe' } }))['id'] as number;
  other = (await depots.insert({ region: { id: 'europe' } }))['id'] as number;
  assert.equal(typeof id, 'number');
});

describe('a source whose id is a number', () => {
  test('[entity-t1244] cascade: its owners go to the trash with it, and are removed with it', async () => {
    const trashed = await parcels.insert({ depot: { id } });
    const kept = await parcels.insert({ depot: { id: other } });
    await depots.trash(id);
    await settle();
    assert.equal(await parcels.find(trashed['id'] as string), undefined);
    const removed = await parcels.insert({ depot: { id: other } });
    await depots.remove(other);
    await settle();
    testMatch.same(await parcels.getMany([kept['id'] as string, removed['id'] as string]), [
      undefined,
      undefined,
    ]);
  });

  test('[entity-t1245] mark: the ref of an owner gets the trash id, in a list only the one of the source', async () => {
    const van = await vans.insert({ depot: { id } });
    const route = await routes.insert({ depots: [{ id }, { id: other }] });
    const trashId = await depots.trash(id);
    await settle();
    testMatch.like((await vans.get(van['id'] as string))['depot'], { id, _trashId: trashId });
    const [first, second] = (await routes.get(route['id'] as string))['depots'] as object[];
    testMatch.like(first, { id, _trashId: trashId });
    assert.ok(second !== undefined && !('_trashId' in second));
  });

  test('[entity-t1246] ref refresh: a changed ref reaches its owners, single, nested and in a list', async () => {
    const van = await vans.insert({ depot: { id } });
    const trip = await trips.insert({ van: { id: van['id'] } });
    const route = await routes.insert({ depots: [{ id: other }, { id }] });
    await depots.update(id, { region: { id: 'asia' } });
    await settle();
    const now = { id, region: { id: 'asia' } };
    testMatch.like((await vans.get(van['id'] as string))['depot'], now);
    testMatch.like((await trips.get(trip['id'] as string))['van'], { depot: now });
    testMatch.like((await routes.get(route['id'] as string))['depots'], [
      { id: other, region: { id: 'europe' } },
      now,
    ]);
  });

  test('[entity-t1247] ref refresh of a list and of a cleared field, which have conditions of their own', async () => {
    const van = await vans.insert({ depot: { id } });
    const goods = async (): Promise<unknown> =>
      ((await vans.get(van['id'] as string))['depot'] as { goods?: unknown }).goods;
    await depots.update(id, { goods: [{ id: 'food' }, { id: 'paper' }] });
    await settle();
    testMatch.same(await goods(), [{ id: 'food' }, { id: 'paper' }]);
    await depots.update(id, {}, { unset: ['goods'] });
    await settle();
    assert.equal(await goods(), undefined);
  });

  test('[entity-t1248] a polymorphic parent: the URN is a text, so its children go with it', async () => {
    const remark = await remarks.insert({ subject: polymorphicParents.urnOf(DEPOT, String(id)) });
    await depots.trash(id);
    await settle();
    assert.equal(await remarks.find(remark['id'] as string), undefined);
  });

  test('[entity-t1249] a rollup counts the records that point to it, stored and computed on read', async () => {
    await vans.insert({ depot: { id } });
    await vans.insert({ depot: { id } });
    await settle();
    assert.equal((await depots.get(id))['vanCount'], 2);
    const [view] = await depots.views([await depots.get(id)]);
    assert.equal(view?.['vansNow'], 2);
  });

  test('[entity-t1250] a text id that looks like a number still finds its owners, and only them', async () => {
    await bays.insert({ id: '7' });
    await bays.insert({ id: '07' });
    const gone = await crates.insert({ bay: { id: '7' } });
    const kept = await crates.insert({ bay: { id: '07' } });
    await bays.trash('7');
    await settle();
    assert.equal(await crates.find(gone['id'] as string), undefined);
    testMatch.like(await crates.find(kept['id'] as string), { bay: { id: '07' } });
  });
});
