import { afterAll, afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  backgroundWork,
  Field,
  isolateBackgroundWorkHost,
  nodeBackgroundWorkHost,
  settings,
  testResets,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Entity,
  entityLoops,
  repositories,
  searchIndexHook,
  TrashSettings,
  type Repo,
  type SearchTombstones,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { EntityTrash, SearchTombstoneSettings } from '@leyyo/entity-trash';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { SearchMemory, searches } from '@leyyo/search';

@Entity('test.trash.Note', { mode: 'current' })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  text!: string;
}

/** An entity that deletes for good: it has no trash, yet its records leave search too. */
@Entity('test.trash.Log', { mode: 'current', softDelete: false })
class Log {
  @Field('leyyo.core.PlainText')
  id!: string;
}

const INDEX = 'leyyo_entity_search_trash';
let notes: Repo;

/** A keeper that counts its calls and answers `count`, or fails. */
const keeperOf = (
  count: number | Error,
  calls: Date[] = [],
): SearchTombstones & { readonly calls: Date[] } => ({
  calls,
  purgeTombstones: (before) => {
    calls.push(before);
    return count instanceof Error ? Promise.reject(count) : Promise.resolve(count);
  },
});

// The resets after each test drop the repositories too, so each test makes its own.
beforeEach(async () => {
  // Read once, so a value a test sets stays: the first read of a section loads it.
  settings.get(TrashSettings);
  settings.get(SearchTombstoneSettings);
  await MemoryRecordStore.create().attach().connect();
  notes = repoOf(Note, { collection: 'notes', ids: 'given' });
  repoOf(Log, { collection: 'logs', ids: 'given' });
});

afterEach(async () => {
  entityLoops.$testReset();
  await testResets.$testRun();
});

afterAll(() => {
  recordStores.$testReset();
  repositories.$testReset();
  searches.$testReset();
});

describe('a round', () => {
  test('[entity-t977] removes the trash that waited its retention and the tombstones that passed theirs, each on its own age', async () => {
    const engine = SearchMemory.create('trash-round').configure({}).attach();
    await engine.connect();
    const search = searchIndexHook(engine, { index: INDEX });
    await notes.insert({ id: 'n1', text: 'old' });
    await notes.trash('n1');
    // A record of an entity without a trash left search too.
    await search.documentDeleted({ entity: 'test.trash.Log', id: 'l1', revision: 1 });
    await search.documentDeleted({ entity: 'test.trash.Note', id: 'n1', revision: 2 });
    const trash = new EntityTrash({ tombstones: [search] });
    const tombstones = async (): Promise<number> =>
      (await engine.search(`${INDEX}_tombstone`, { limit: 1 })).total;
    // The defaults: 5 minutes marked deleted, 7 days as a tombstone. Nothing is that old.
    testMatch.same(await trash.purge(), { records: 0, tombstones: 0 });
    // The trash retention alone: the record goes, its tombstone stays.
    settings.$testSet(TrashSettings, { retentionMs: 0 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    testMatch.same(await trash.purge(), { records: 1, tombstones: 0 });
    assert.equal(await recordStores.get().collection('notes').get('n1'), undefined);
    assert.equal(await tombstones(), 2);
    // The tombstone retention: both go, the one of the entity without a trash too.
    settings.$testSet(SearchTombstoneSettings, { retentionDays: 0 });
    testMatch.same(await trash.purge(), { records: 0, tombstones: 2 });
    assert.equal(await tombstones(), 0);
    await engine.close();
  });

  test('[entity-t978] a keeper that fails is skipped and the others still run; purgesRecords: false leaves the trash to another loop', async () => {
    settings.$testSet(TrashSettings, { retentionMs: 0 });
    await notes.insert({ id: 'n2', text: 'kept' });
    await notes.trash('n2');
    await new Promise((resolve) => setTimeout(resolve, 5));
    const good = keeperOf(3);
    const trash = new EntityTrash({
      purgesRecords: false,
      tombstones: [keeperOf(new Error('the engine is down')), good],
    });
    testMatch.same(await trash.purge(), { records: 0, tombstones: 3 });
    assert.notEqual(await recordStores.get().collection('notes').get('n2'), undefined);
    // The time it asks with: the retention of the tombstones before now.
    const [before] = good.calls;
    const age = Date.now() - (before?.getTime() ?? 0);
    assert.ok(age >= 7 * 86_400_000 && age < 7 * 86_400_000 + 5000, String(age));
    testMatch.same(await new EntityTrash().purge(), { records: 1, tombstones: 0 });
  });
});

describe('the loop', () => {
  test('[entity-t979] start runs a round at once and after every interval until stop; added to entityLoops it starts and stops with them', async () => {
    settings.$testSet(TrashSettings, { intervalMs: 5 });
    const keeper = keeperOf(0);
    const trash = entityLoops.add(new EntityTrash({ tombstones: [keeper] }));
    await entityLoops.startAll();
    await testTool.until(() => keeper.calls.length >= 3);
    await entityLoops.stopAll();
    const rounds = keeper.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(keeper.calls.length, rounds);
    // Started again, it works again; a second start is the same loop.
    trash.start();
    trash.start();
    await testTool.until(() => keeper.calls.length > rounds);
    await trash.stop();
  });

  test('[entity-t980] a tick runs a round once per interval and none after the deadline or while the loop runs', async () => {
    const keeper = keeperOf(1);
    const trash = new EntityTrash({ tombstones: [keeper] });
    const none = { records: 0, tombstones: 0 };
    testMatch.same(await trash.tick(new Date(Date.now() - 1)), none);
    testMatch.same(await trash.tick(new Date(Date.now() + 60_000)), { records: 0, tombstones: 1 });
    // Within the interval (a minute by default): nothing.
    testMatch.same(await trash.tick(), none);
    settings.$testSet(TrashSettings, { intervalMs: 0 });
    testMatch.same(await trash.tick(), { records: 0, tombstones: 1 });
    assert.equal(keeper.calls.length, 2);
    settings.$testSet(TrashSettings, { intervalMs: 3_600_000 });
    trash.start();
    await testTool.until(() => keeper.calls.length === 3);
    testMatch.same(await trash.tick(), none);
    await trash.stop();
    assert.equal(keeper.calls.length, 3);
  });

  test('[entity-t1206] a tick ends at its deadline inside one repository, tells what it removed, and the next one goes on', async () => {
    settings.$testSet(TrashSettings, { retentionMs: 0, intervalMs: 0 });
    for (const id of ['d1', 'd2', 'd3']) {
      await notes.insert({ id, text: id });
      await notes.trash(id);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    // The deadline passes once the first record is gone.
    const late = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(late.signal);
    const inner = notes as unknown as { _removeIn(...args: unknown[]): Promise<boolean> };
    const removeIn = inner._removeIn.bind(notes);
    vi.spyOn(inner, '_removeIn').mockImplementation(async (...args) => {
      const isRemoved = await removeIn(...args);
      late.abort();
      return isRemoved;
    });
    const trash = new EntityTrash();
    try {
      testMatch.same(await trash.tick(new Date(Date.now() + 60_000)), {
        records: 1,
        tombstones: 0,
      });
    } finally {
      timeout.mockRestore();
    }
    testMatch.same(await trash.tick(new Date(Date.now() + 60_000)), { records: 2, tombstones: 0 });
  });

  test('[entity-t1007] under the isolate host a started trash runs no round and plans no wait; its rounds come at the ticks of entityLoops', async () => {
    settings.$testSet(TrashSettings, { intervalMs: 0 });
    const keeper = keeperOf(1);
    const waits = vi.spyOn(backgroundWork, 'retryLater');
    backgroundWork.use(isolateBackgroundWorkHost);
    try {
      assert.equal(entityLoops.isTickOnly, true);
      entityLoops.add(new EntityTrash({ tombstones: [keeper] }));
      await entityLoops.startAll();
      // Started, yet nothing runs: neither at once nor when the due work of the host runs.
      await new Promise((resolve) => setTimeout(resolve, 20));
      await backgroundWork.runDue(new Date(Date.now() + 3_600_000));
      assert.equal(keeper.calls.length, 0);
      assert.equal(waits.mock.calls.length, 0);
      await entityLoops.tick(new Date(Date.now() + 60_000));
      await entityLoops.tick();
      assert.equal(keeper.calls.length, 2);
      await entityLoops.stopAll();
    } finally {
      backgroundWork.use(nodeBackgroundWorkHost);
      waits.mockRestore();
    }
    assert.equal(entityLoops.isTickOnly, false);
  });
});
