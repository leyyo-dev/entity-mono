import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, developerWarnings, Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import {
  Entity,
  entityContext,
  EntityNotification,
  entitySchema,
  NOTIFICATION_TOPIC,
  Repo,
  repositories,
  type NotificationContent,
  type OutboxEvent,
  type RecordBeforeHookContext,
  type RecordHookContext,
} from '@leyyo/entity';
import { recordStores, type RecordStore } from '@leyyo/record';
import { openStores, useStoreRun } from './stores.ts';

// The parcels of a courier. Nothing reads their events (no relation, no feed, no reader), so the
// schema step plans no outbox for them; only a call brings an event: `events` of a write, or a
// notification of a hook. On a store that makes nothing by itself (a SQL database) the outbox table
// is then missing. On the SQL server whose keys are set, or on SQLite in memory.
@Entity('test.callev.Parcel', { mode: 'current' })
class Parcel {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  place!: string;
  @Field('leyyo.core.PlainText | undefined')
  receiver?: string;
}

/** The notification of a parcel that reached its receiver. */
class ParcelArrived extends EntityNotification {
  readonly name = 'test.callev.ParcelArrived';
  override readonly channels = ['inbox'];

  toData(): NotificationContent {
    return { arrived: true };
  }
}

class ParcelRepo extends Repo<Parcel> {
  constructor() {
    super(Parcel, { collection: 'parcels', ids: 'given' });
  }

  protected override async beforeUpdate(
    next: Parcel,
    _current: Parcel,
    ctx: RecordBeforeHookContext,
  ): Promise<void> {
    if (next.place === 'door' && next.receiver !== undefined) {
      await ctx.notify({ id: next.receiver }, new ParcelArrived());
    }
  }

  protected override async afterRemove(record: Parcel, ctx: RecordHookContext): Promise<void> {
    if (record.receiver !== undefined) {
      await ctx.notify({ id: record.receiver }, new ParcelArrived());
    }
  }
}

const isSqlRun =
  testTool.envOf('DOCUMENT_COUCHBASE')['url'] === undefined &&
  testTool.envOf('DOCUMENT_MONGODB')['url'] === undefined &&
  ['SQL_POSTGRES', 'SQL_MYSQL', 'SQL_MSSQL', 'SQL_ORACLE'].some(
    (prefix) => testTool.envOf(prefix)['host'] !== undefined,
  );

// On its own SQLite the run is against no server.
if (isSqlRun) {
  useStoreRun();
}

let parcels: ParcelRepo;
let store: RecordStore;
let closeStores: () => Promise<void>;

/** Opens SQLite in memory as the store `main`, with a memory cache. */
async function openSqlite(): Promise<() => Promise<void>> {
  const { SqlSqlite } = await import('@leyyo/sql-sqlite');
  const { SqliteRecordStore } = await import('@leyyo/record-sqlite');
  const database = SqlSqlite.create('call-events').configure({ file: ':memory:' }).attach();
  await database.connect();
  await SqliteRecordStore.create().database(database).attach().connect();
  await CacheMemory.create('main').configure({ prefix: 'callev' }).attach().connect();
  return async () => {
    await cache.find('main')?.close();
    await database.close();
  };
}

/** The developer error a call ends in. */
async function refusalOf(call: Promise<unknown>): Promise<DeveloperError> {
  const error = await testTool.rejectionOf(call);
  assert.ok(error instanceof DeveloperError, String(error));
  return error;
}

/** The topics waiting in the outbox. */
async function waiting(): Promise<string[]> {
  const records = await store.collection('leyyo_broker_outbox').find({ isConsistent: true });
  return records.map((r) => (r.value as unknown as OutboxEvent).topic).sort();
}

beforeAll(async () => {
  // No collection is made here: the schema step below makes what it plans, as a deploy does.
  closeStores = isSqlRun ? await openStores([], 'callev') : await openSqlite();
  store = recordStores.get();
  entityContext.use({ client: () => 'courier-app', user: () => 'tomas-novak' });
  parcels = new ParcelRepo();
  await entitySchema.apply();
}, 180_000);

afterAll(async () => {
  entitySchema.$testReset();
  await closeStores();
  repositories.$testReset();
  entityContext.$testReset();
}, 180_000);

describe('an event only a call brings, on a store without an outbox collection', () => {
  test('[entity-t1080] events of an insert or an update are refused with a developer error that names the event, the store and the missing relay; nothing is written', async () => {
    // The plan knows no writer of events and no relay: no outbox collection.
    testMatch.same(
      entitySchema.plan().map((c) => c.collection),
      ['parcels'],
    );
    await parcels.insert({ id: 'p1', place: 'depot' });
    const topic = 'velo.courier.parcel-moved';
    const updated = await refusalOf(
      parcels.update('p1', { place: 'van' }, { events: [{ topic, data: { id: 'p1' } }] }),
    );
    assert.equal(updated.code, 'leyyo.entity.outbox.no-collection');
    testMatch.like(updated.params, {
      entity: 'test.callev.Parcel',
      topic,
      store: 'main',
      driver: store.tech,
      collection: 'leyyo_broker_outbox',
      hasRelay: false,
    });
    assert.ok(updated.message.includes(topic));
    assert.ok(updated.message.includes(`main (${store.tech})`));
    assert.ok(updated.message.includes('no outbox relay is attached'));
    assert.ok(String(updated.params['fix']).includes('EntityOutbox.create()'));
    assert.ok(String(updated.params['fix']).includes('leyyo run entity.schema'));
    const inserted = await refusalOf(
      parcels.insert({ id: 'p2', place: 'depot' }, { events: [{ topic, data: { id: 'p2' } }] }),
    );
    assert.equal(inserted.code, 'leyyo.entity.outbox.no-collection');
    // Refused before the write: the record is as it was, the other one never made.
    assert.equal((await parcels.get('p1')).place, 'depot');
    assert.equal((await parcels.get('p1'))._revision, 1);
    assert.equal(await parcels.find('p2'), undefined);
    // A write without events of the call needs no outbox, inside a transaction of the call too.
    await repositories.transaction(async () => {
      await parcels.update('p1', { place: 'hub' });
    });
    assert.equal((await parcels.get('p1')).place, 'hub');
  });

  test('[entity-t1081] a notification of a before hook is refused the same way; one of an after hook fails after the write, which stays', async () => {
    await parcels.insert({ id: 'p3', place: 'van', receiver: 'r-1' });
    const before = await refusalOf(parcels.update('p3', { place: 'door' }));
    assert.equal(before.code, 'leyyo.entity.outbox.no-collection');
    assert.equal(before.params['topic'], NOTIFICATION_TOPIC);
    assert.equal((await parcels.get('p3')).place, 'van');
    // An after hook runs once the write is done: its failure is logged with the same developer
    // error (`an after hook of a record failed; the write stays`) and the remove stays.
    await parcels.remove('p3');
    assert.equal(await parcels.find('p3'), undefined);
  });

  test('[entity-t1086] with the relay known to the schema and the step run again, the same calls write their events; a relay attached without the step says to run it', async () => {
    await parcels.insert({ id: 'p4', place: 'depot', receiver: 'r-2' });
    const topic = 'velo.courier.parcel-moved';
    // What EntityOutbox.attach() tells the schema.
    entitySchema.useOutbox('main', 'leyyo_broker_outbox');
    const waitingStep = await refusalOf(
      parcels.update('p4', { place: 'van' }, { events: [{ topic, data: { id: 'p4' } }] }),
    );
    assert.equal(waitingStep.code, 'leyyo.entity.outbox.no-collection');
    assert.equal(waitingStep.params['hasRelay'], true);
    assert.ok(String(waitingStep.params['fix']).startsWith('The relay is attached'));
    await entitySchema.apply();
    await parcels.update('p4', { place: 'van' }, { events: [{ topic, data: { id: 'p4' } }] });
    await repositories.transaction(async () => {
      await parcels.update('p4', { place: 'door' });
    });
    testMatch.same(await waiting(), [NOTIFICATION_TOPIC, topic].sort());
    await parcels.remove('p4');
    assert.equal((await waiting()).length, 3);
  });

  test('[entity-t1109] a store that cannot tell its collections takes the event and warns once that no relay of the process sends it; a relay told to the schema silences it', async () => {
    const collectionOf = store.collection.bind(store);
    const collections = vi.spyOn(store, 'collection').mockImplementation((name) => {
      const collection = collectionOf(name);
      vi.spyOn(collection, 'inspect').mockResolvedValue(undefined);
      return collection;
    });
    const warn = vi.spyOn(developerWarnings, 'warn');
    const relays = vi.spyOn(entitySchema, 'hasOutbox');
    const codes = (): unknown[] =>
      warn.mock.calls.map((c) => c[0]).filter((c) => c === 'leyyo.entity.outbox.unrelayed');
    try {
      const events = [{ topic: 'velo.courier.parcel-moved', data: {} }];
      relays.mockReturnValue(false);
      repositories.$testReset();
      const silent = new ParcelRepo();
      await silent.insert({ id: 'p5', place: 'depot' }, { events });
      await silent.update('p5', { place: 'van' }, { events });
      assert.equal(codes().length, 1);
      relays.mockReturnValue(true);
      repositories.$testReset();
      await new ParcelRepo().update('p5', { place: 'hub' }, { events });
      assert.equal(codes().length, 1);
    } finally {
      relays.mockRestore();
      warn.mockRestore();
      collections.mockRestore();
    }
  });
});
