import { afterAll, beforeAll, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, DeveloperError, SchemaConfig } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { entityStores, type EntityStore, type StoreValue } from '@leyyo/entity';
import { RecordConflictError } from '../errors/record-conflict.error.ts';
import { RecordCollection, type RecordCollectionOptions } from '../record-collection.ts';

// Creating and removing the place of a run on a real server takes long (a scope, a database).
const SETUP_MS = 120_000;

/** The store of a run, attached under its name and connected, and how to remove its place. */
export interface RecordStoreSuiteTarget {
  readonly store: EntityStore;
  readonly dispose?: () => Promise<void>;
}

/** Opens a store in a place of its own whose name is unique per call. */
export type RecordStoreSuiteFactory = (name: string) => Promise<RecordStoreSuiteTarget>;

/** A record of the suite. */
interface Job extends StoreValue {
  state: string;
  n: number;
  dueAt?: number;
  claim?: string;
  claimUntil?: number | null;
  expiresAt?: number;
}

/**
 * The behaviour of the record layer every entity store must have (writes by revision, queries on
 * indexes, TTL, claims, the clock): `recordStoreSuite(async (name) => ({ store, dispose }))`. The
 * suite makes its tables in the store (`ensure`), named with the default prefix, and closes the
 * store at the end, after `dispose`.
 */
export function recordStoreSuite(create: RecordStoreSuiteFactory): void {
  let target: RecordStoreSuiteTarget | undefined;

  const define = async (
    name: string,
    options: Partial<RecordCollectionOptions> = {},
  ): Promise<RecordCollection<Job>> => {
    const records = RecordCollection.define<Job>({
      namespace: 'suite',
      name,
      store: target?.store.name ?? '',
      indexes: [{ name: 'state', fields: ['state'] }],
      clockRefreshMs: 0,
      ...options,
    });
    // Made first, so the start's check of the table finds it.
    await records.ensure();
    await records.start();
    return records;
  };
  const claims = { due: 'dueAt', token: 'claim', until: 'claimUntil' } as const;
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    });

  beforeAll(async () => {
    // The table prefix is read from the config; outside a lifecycle the suite loads it.
    if (!config.isLoaded) {
      config.load({ sources: [testTool.source({})] });
    }
    target = await create(`records_${String(process.pid)}_${String(Date.now() % 1_000_000)}`);
  }, SETUP_MS);

  afterAll(async () => {
    try {
      await target?.dispose?.();
    } finally {
      await target?.store.close();
      entityStores.$testReset();
    }
  }, SETUP_MS);

  describe('record layer', () => {
    test('[entity-t695] inserts once under the prefixed table and returns the record that is there', async () => {
      const records = await define('basic');
      assert.equal(records.table, 'leyyo_suite_basic');
      assert.equal(records.collection.name, 'leyyo_suite_basic');
      const first = await records.insertIfAbsent('a', { state: 'new', n: 1 });
      assert.equal(first.isInserted, true);
      assert.ok(first.record.revision !== '');
      const second = await records.insertIfAbsent('a', { state: 'other', n: 2 });
      assert.equal(second.isInserted, false);
      assert.equal(second.record.value.n, 1);
      assert.equal(second.record.revision, first.record.revision);
      assert.equal((await records.get('a'))?.value.state, 'new');
      assert.equal(await records.get('missing'), undefined);
    });

    test('[entity-t696] updates and removes by revision; a stale or missing one is a RecordConflictError', async () => {
      const records = await define('revisions');
      const { record } = await records.insertIfAbsent('a', { state: 'new', n: 1 });
      const updated = await records.update('a', { state: 'done', n: 2 }, record.revision);
      assert.notEqual(updated.revision, record.revision);
      await assert.rejects(
        records.update('a', { state: 'lost', n: 3 }, record.revision),
        RecordConflictError,
      );
      await assert.rejects(records.remove('a', record.revision), RecordConflictError);
      await records.remove('a', updated.revision);
      assert.equal(await records.get('a'), undefined);
      await assert.rejects(records.remove('a', updated.revision), RecordConflictError);
      await assert.rejects(
        records.update('a', { state: 'x', n: 0 }, updated.revision),
        RecordConflictError,
      );
    });

    test('[entity-t697] finds by indexed fields within a limit', async () => {
      const records = await define('queries');
      for (let n = 1; n <= 5; n++) {
        await records.insertIfAbsent(`k${String(n)}`, { state: n % 2 === 0 ? 'even' : 'odd', n });
      }
      const odd = await records.find({
        where: [{ path: 'state', op: 'eq', values: ['odd'] }],
        limit: 2,
      });
      assert.equal(odd.length, 2);
      assert.ok(odd.every((r) => r.value.state === 'odd'));
      const even = await records.find({
        where: [{ path: 'state', op: 'eq', values: ['even'] }],
        limit: 10,
      });
      assert.deepEqual(even.map((r) => r.key).sort(), ['k2', 'k4']);
    });

    test('[entity-t698] an expired record reads as missing, gives way to an insert and is removed by expire', async () => {
      const records = await define('ttl', { ttl: 'expiresAt' });
      const now = await records.now();
      await records.insertIfAbsent('old', { state: 'x', n: 1, expiresAt: now - 1_000 });
      await records.insertIfAbsent('gone', { state: 'x', n: 2, expiresAt: now - 1_000 });
      await records.insertIfAbsent('live', { state: 'x', n: 3, expiresAt: now + 600_000 });
      assert.equal(await records.get('old'), undefined);
      const found = await records.find({
        where: [{ path: 'state', op: 'eq', values: ['x'] }],
        limit: 10,
      });
      assert.deepEqual(found.map((r) => r.key).sort(), ['live']);
      const again = await records.insertIfAbsent('old', {
        state: 'y',
        n: 4,
        expiresAt: now + 600_000,
      });
      assert.equal(again.isInserted, true);
      const removed = await records.expire();
      assert.ok(removed === -1 || removed === 1, `removed ${String(removed)}`);
      assert.equal(await records.collection.get('gone'), undefined);
      assert.equal((await records.get('live'))?.value.n, 3);
      assert.equal((await records.get('old'))?.value.n, 4);
    });

    test('[entity-t699] claims only due, unclaimed records, the earliest first, and again once the lease ran out', async () => {
      const records = await define('claims', { claims });
      const now = await records.now();
      await records.insertIfAbsent('late', { state: 'ready', n: 1, dueAt: now - 1_000 });
      await records.insertIfAbsent('early', { state: 'ready', n: 2, dueAt: now - 5_000 });
      await records.insertIfAbsent('later', { state: 'ready', n: 3, dueAt: now + 600_000 });
      await records.insertIfAbsent('held', { state: 'other', n: 4, dueAt: now - 5_000 });
      const first = await records.claimDue({
        limit: 1,
        leaseMs: 60_000,
        token: 't1',
        where: [{ path: 'state', op: 'eq', values: ['ready'] }],
      });
      assert.deepEqual(
        first.map((r) => r.key),
        ['early'],
      );
      const claimed = first[0];
      assert.ok(claimed !== undefined);
      assert.equal(claimed.value.claim, 't1');
      assert.ok((claimed.value.claimUntil ?? 0) >= now + 60_000);
      assert.equal((await records.get('early'))?.revision, claimed.revision);
      const rest = await records.claimDue({
        limit: 10,
        leaseMs: 300,
        token: 't2',
        where: [{ path: 'state', op: 'eq', values: ['ready'] }],
      });
      assert.deepEqual(
        rest.map((r) => r.key),
        ['late'],
      );
      // Both ready records are held now.
      const none = await records.claimDue({
        limit: 10,
        leaseMs: 300,
        token: 't3',
        where: [{ path: 'state', op: 'eq', values: ['ready'] }],
      });
      assert.deepEqual(none, []);
      await sleep(600);
      const expired = await records.claimDue({
        limit: 10,
        leaseMs: 60_000,
        token: 't4',
        where: [{ path: 'state', op: 'eq', values: ['ready'] }],
      });
      assert.deepEqual(
        expired.map((r) => r.key),
        ['late'],
      );
      assert.equal(expired[0]?.value.claim, 't4');
    });

    test(
      '[entity-t700] claimers at once never get the same record',
      async () => {
        const records = await define('race', { claims });
        const now = await records.now();
        const total = 24;
        for (let n = 0; n < total; n++) {
          await records.insertIfAbsent(`r${String(n)}`, { state: 'ready', n, dueAt: now - n });
        }
        const seen: string[] = [];
        const claimer = async (token: string): Promise<void> => {
          for (let round = 0; round < 20; round++) {
            const got = await records.claimDue({ limit: 3, leaseMs: 600_000, token });
            if (got.length === 0) {
              return;
            }
            got.forEach((r) => {
              assert.equal(r.value.claim, token);
              seen.push(r.key);
            });
          }
        };
        await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((t) => claimer(t)));
        assert.equal(new Set(seen).size, seen.length, `claimed twice: ${seen.sort().join(',')}`);
        assert.equal(seen.length, total);
      },
      SETUP_MS,
    );

    test('[entity-t732] a start stops on a missing table or index, naming them, and passes once they are made', async () => {
      const records = RecordCollection.define<Job>({
        namespace: 'suite',
        name: 'unmade',
        store: target?.store.name ?? '',
        indexes: [{ name: 'state', fields: ['state'] }],
      });
      // The strict start of staging and production: no table is made at start.
      config.$testSet(SchemaConfig, { onStart: false });
      onTestFinished(() => {
        config.$testSet(SchemaConfig, {});
      });
      // Without the check it starts, as a store does that makes its collections right after.
      await records.start({ shouldCheck: false });
      if ((await records.collection.inspect()) === undefined) {
        // The store cannot tell (a memory collection is made on first use): not checked.
        await records.start();
        assert.equal(await records.collection.inspect(), undefined);
        return;
      }
      const missing = await testTool.rejectionOf(records.start());
      assert.ok(missing instanceof DeveloperError);
      assert.equal(missing.code, 'leyyo.entity.records.missing-collection');
      assert.equal(missing.params['table'], 'leyyo_suite_unmade');
      assert.equal(missing.params['hasCollection'], false);
      assert.match(String(missing.params['fix']), /core\.schema/);
      assert.match(String(missing.params['fix']), /shouldCreateCollections/);
      await records.collection.ensureCollection();
      const indexes = await testTool.rejectionOf(records.start());
      assert.ok(indexes instanceof DeveloperError);
      assert.equal(indexes.params['hasCollection'], true);
      assert.deepEqual(indexes.params['indexes'], ['ix_leyyo_suite_unmade_state']);
      await records.ensure();
      await records.start();
      const state = await records.collection.inspect();
      assert.ok(state?.indexes.includes('ix_leyyo_suite_unmade_state'));
    });

    test('[entity-t701] reads the store clock, close to the process clock and never going back', async () => {
      const records = await define('clock', { ttl: 'expiresAt' });
      const before = Date.now();
      const first = await records.now();
      const second = await records.now();
      assert.ok(Number.isInteger(first));
      assert.ok(Math.abs(first - before) < 120_000, `clock ${String(first)} vs ${String(before)}`);
      // A store that falls back to the server time of a write may round to the second.
      assert.ok(second >= first - 1_000);
      assert.ok(['native', 'fallback'].includes(records.store.recordCapabilities.clock));
    });
  });
}
