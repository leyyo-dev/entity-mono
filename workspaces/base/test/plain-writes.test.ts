import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { asl, Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Entity,
  entities,
  entityContext,
  RecordNotFoundError,
  repositories,
  RevisionConflictError,
  Unique,
  UniqueConflictError,
  type Repo,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { recordStores, type RecordStore, type StoreValue } from '@leyyo/record';
import { applySchema, openStores, useStoreRun } from './stores.ts';

// The meters of a water utility, read by many field workers at once. Nothing reads their events
// (no relation to them, no rollup, no search, no hook), so a write is its record alone: one
// insert, one replace under the CAS of the read. Isolated, so the key carries the tenant. On the
// memory store, or on the server whose keys are set.
@Entity('test.plain.Meter', { isolation: ['tenant'], mode: 'current' })
class Meter {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  label!: string;
  @Field('number')
  reading!: number;
}

// A valve with a unique tag: where the store has no unique indexes its key document is written
// with the record, in a transaction.
@Entity('test.plain.Valve', { mode: 'current' })
class Valve {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  tag!: string;
  @Field('leyyo.core.PlainText')
  label!: string;
}

let meters: Repo;
let valves: Repo;
let store: RecordStore;
let closeStores: () => Promise<void>;

/** The stored documents of a collection that carry the id. */
async function storedOf(collection: string, id: string): Promise<StoreValue[]> {
  const records = await store.collection(collection).find({ isConsistent: true });
  return records.map((r) => r.value).filter((v) => v['id'] === id);
}

/** The errors of the calls that failed, and how many went through. */
async function settle(calls: readonly Promise<unknown>[]): Promise<[number, unknown[]]> {
  const results = await Promise.allSettled(calls);
  const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
  return [results.length - errors.length, errors];
}

useStoreRun();

beforeAll(async () => {
  closeStores = await openStores(['meters', 'valves', 'leyyo_broker_outbox'], 'plain');
  store = recordStores.get();
  entityContext.use({
    client: () => 'aqua-field',
    user: () => 'leila-haddad',
    isolation: { tenant: () => 'aqua' },
  });
  meters = repoOf(Meter, { collection: 'meters', ids: 'given' });
  valves = repoOf(Valve, { collection: 'valves', ids: 'given' });
  await applySchema();
}, 180_000);

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  entities.$testReset();
  await closeStores();
  repositories.$testReset();
  entityContext.$testReset();
}, 180_000);

describe('a write that is its record alone, on the store of the run', () => {
  test('[entity-t1045] insert, update, replace and setInternal open no transaction, leave no event and still advance the revision and updatedAt', async () => {
    const transaction = vi.spyOn(store, 'transaction');
    const created = await meters.insert({ id: 'm1', label: 'Pump house', reading: 10 });
    assert.equal(created._revision, 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const updated = await meters.update('m1', { reading: 11 });
    assert.equal(updated._revision, 2);
    assert.ok(String(updated.updatedAt) > String(created.createdAt));
    testMatch.same(updated.updatedBy, { client: 'aqua-field', user: 'leila-haddad' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const replaced = await meters.replace('m1', { label: 'Pump house 2', reading: 12 });
    assert.equal(replaced._revision, 3);
    assert.ok(String(replaced.updatedAt) > String(updated.updatedAt));
    const marked = await meters.setInternal('m1', '_seal', 'ok');
    assert.equal(marked._revision, 4);
    // Every store gives the CAS the replace is guarded with, so none falls back to a transaction.
    assert.equal(transaction.mock.calls.length, 0);
    // What the store holds, read again.
    const stored = await meters.get('m1');
    assert.equal(stored._revision, 4);
    assert.equal(stored['reading'], 12);
    assert.equal(stored['label'], 'Pump house 2');
    assert.equal(stored.updatedAt, replaced.updatedAt);
    const [raw] = await storedOf('meters', 'm1');
    assert.equal(raw?.['_seal'], 'ok');
    testMatch.same(await store.collection('leyyo_broker_outbox').find({ isConsistent: true }), []);
    await meters.remove('m1');
  }, 60_000);

  test('[entity-t1046] concurrent changes of one record lose no write: each lands or fails with the revision conflict after its tries', async () => {
    await meters.insert({ id: 'm2', label: 'North gate', reading: 0 });
    const [landed, errors] = await settle(
      Array.from({ length: 12 }, () =>
        meters.change('m2', (current) => ({ reading: (current['reading'] as number) + 1 })),
      ),
    );
    errors.forEach((e) => {
      assert.ok(e instanceof RevisionConflictError, String(e));
    });
    assert.ok(landed > 0);
    // A lost write would leave the reading below the number of calls that went through.
    const stored = await meters.get('m2');
    assert.equal(stored['reading'], landed);
    assert.equal(stored._revision, 1 + landed);
    await meters.remove('m2');
  }, 120_000);

  test('[entity-t1047] concurrent setInternal calls of one record lose no write: the ones that lost the CAS fail with the revision conflict', async () => {
    await meters.insert({ id: 'm3', label: 'South gate', reading: 0 });
    const names = ['_a', '_b', '_c', '_d', '_e', '_f'];
    const results = await Promise.allSettled(names.map((n) => meters.setInternal('m3', n, n)));
    const [raw] = await storedOf('meters', 'm3');
    let landed = 0;
    results.forEach((r, index) => {
      const name = names[index] ?? '';
      if (r.status === 'fulfilled') {
        landed++;
        assert.equal(raw?.[name], name);
      } else {
        assert.ok(r.reason instanceof RevisionConflictError, String(r.reason));
        assert.equal(raw?.[name], undefined);
      }
    });
    assert.ok(landed > 0);
    assert.equal(raw?.['_revision'], 1 + landed);
    await meters.remove('m3');
  }, 120_000);

  test('[entity-t1280] two calls that read, write with the revision they read and read again after a conflict both land', async () => {
    await meters.insert({ id: 'race', label: 'West gate', reading: 0 });
    /** Adds one in a call of its own, as a request does: at most one try is lost to the other. */
    const add = (): Promise<number> =>
      asl.$test({ kind: 'http' }, async () => {
        for (let attempt = 1; ; attempt++) {
          const read = await meters.get('race');
          try {
            await meters.update(
              'race',
              { reading: (read['reading'] as number) + 1 },
              { revision: read._revision ?? 0 },
            );
            return attempt;
          } catch (e) {
            if (!(e instanceof RevisionConflictError) || attempt === 4) {
              throw e;
            }
          }
        }
      });
    const attempts: number[] = [];
    for (let round = 0; round < 40; round++) {
      attempts.push(...(await Promise.all([add(), add()])));
    }
    assert.ok(attempts.includes(2), 'no round met a conflict');
    assert.equal((await meters.get('race'))['reading'], 80);
    await meters.remove('race');
  }, 120_000);

  test('[entity-t1048] a stale revision, a record gone and a taken id are refused as before', async () => {
    await meters.insert({ id: 'm4', label: 'East gate', reading: 1 });
    await meters.update('m4', { reading: 2 });
    assert.ok(
      (await testTool.rejectionOf(meters.update('m4', { reading: 3 }, { revision: 1 }))) instanceof
        RevisionConflictError,
    );
    assert.ok(
      (await testTool.rejectionOf(meters.setInternal('m4', '_seal', 1, { revision: 1 }))) instanceof
        RevisionConflictError,
    );
    const taken = await testTool.rejectionOf(
      meters.insert({ id: 'm4', label: 'Again', reading: 0 }),
    );
    assert.ok(taken instanceof UniqueConflictError, String(taken));
    assert.equal(taken.params['field'], 'id');
    assert.equal((await meters.get('m4'))['reading'], 2);
    await meters.remove('m4');
    assert.ok(
      (await testTool.rejectionOf(meters.update('m4', { reading: 9 }))) instanceof
        RecordNotFoundError,
    );
    assert.ok(
      (await testTool.rejectionOf(meters.setInternal('m4', '_seal', 1))) instanceof
        RecordNotFoundError,
    );
  }, 60_000);

  test('[entity-t1049] inside repositories.transaction the same writes join it: they roll back together and commit together', async () => {
    await meters.insert({ id: 'm5', label: 'West gate', reading: 1 });
    const transaction = vi.spyOn(store, 'transaction');
    const failure = await testTool.rejectionOf(
      repositories.transaction(async () => {
        await meters.update('m5', { reading: 2 });
        await meters.insert({ id: 'm6', label: 'Depot', reading: 0 });
        return Promise.reject(new RecordNotFoundError({ entity: 'test.plain.Meter', id: 'stop' }));
      }),
    );
    assert.ok(failure instanceof RecordNotFoundError);
    assert.equal(transaction.mock.calls.length, 1);
    assert.equal((await meters.get('m5'))['reading'], 1);
    assert.equal(await meters.find('m6'), undefined);
    await repositories.transaction(async () => {
      await meters.update('m5', { reading: 3 });
      await meters.insert({ id: 'm6', label: 'Depot', reading: 0 });
    });
    assert.equal(transaction.mock.calls.length, 2);
    const stored = await meters.get('m5');
    assert.equal(stored['reading'], 3);
    assert.equal(stored._revision, 2);
    assert.equal((await meters.get('m6'))['label'], 'Depot');
    testMatch.same(await store.collection('leyyo_broker_outbox').find({ isConsistent: true }), []);
    await meters.remove('m5');
    await meters.remove('m6');
  }, 60_000);

  test('[entity-t1050] a unique value is still claimed with the record: in a transaction where the store keeps key documents, by its index elsewhere', async () => {
    const isKeyed = !store.capabilities.hasUniqueIndexes;
    const transaction = vi.spyOn(store, 'transaction');
    await valves.insert({ id: 'v1', tag: 'A-1', label: 'Main' });
    await valves.insert({ id: 'v2', tag: 'A-2', label: 'Spare' });
    // The key documents need the transaction; a unique index takes the plain insert.
    assert.equal(transaction.mock.calls.length, isKeyed ? 2 : 0);
    const conflict = async (call: Promise<unknown>): Promise<unknown> => {
      const error = await testTool.rejectionOf(call);
      assert.ok(error instanceof UniqueConflictError, String(error));
      return error.params['field'];
    };
    assert.equal(await conflict(valves.insert({ id: 'v3', tag: 'A-1', label: 'Copy' })), 'tag');
    assert.equal(await valves.find('v3'), undefined);
    // A change that leaves the unique value alone is the record alone.
    transaction.mockClear();
    await valves.update('v2', { label: 'Spare 2' });
    assert.equal(transaction.mock.calls.length, 0);
    // A change to a taken value is refused by its field; to a free one it moves the claim.
    assert.equal(await conflict(valves.update('v2', { tag: 'A-1' })), 'tag');
    assert.equal((await valves.get('v2'))['tag'], 'A-2');
    transaction.mockClear();
    await valves.update('v2', { tag: 'A-9' });
    assert.equal(transaction.mock.calls.length, isKeyed ? 1 : 0);
    await valves.insert({ id: 'v4', tag: 'A-2', label: 'Reuse' });
    // Of the inserts of one value at once exactly one lands.
    const [landed, errors] = await settle(
      ['v5', 'v6', 'v7', 'v8'].map((id) => valves.insert({ id, tag: 'B-1', label: id })),
    );
    assert.equal(landed, 1);
    errors.forEach((e) => {
      assert.ok(e instanceof UniqueConflictError, String(e));
    });
    for (const id of ['v1', 'v2', 'v4', 'v5', 'v6', 'v7', 'v8']) {
      if ((await valves.find(id)) !== undefined) {
        await valves.remove(id);
      }
    }
  }, 120_000);
});
