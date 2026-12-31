import { strict as assert } from 'node:assert';
import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { config, Field, logger, settings } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache, CacheHost, CacheUnavailableError } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { Entity, EntityCacheSettings, LostClearHost, repositories, type Repo } from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';

// The stock levels of a warehouse. The process that wrote while the cache was away may be idle
// when it is back; the others must not read its old copy until the TTL.
@Entity('test.lostclears.StockLevel', { mode: 'current' })
class StockLevel {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('number')
  quantity!: number;
}

let levels: Repo;
let store: MemoryRecordStore;

/** The copies the cache holds, as another process sees them. */
const copies = (): string =>
  JSON.stringify([...(cache.get('main') as CacheMemory).native.entries.values()]);

/** Takes the cache away from the clears; returns what brings it back, and how many were refused. */
const cut = (): { back: () => void; tries: () => number } => {
  const retire = vi
    .spyOn(cache.get('main'), 'retire')
    .mockRejectedValue(new CacheUnavailableError());
  return {
    back: () => {
      retire.mockRestore();
    },
    tries: () => retire.mock.calls.length,
  };
};

beforeAll(async () => {
  config.load({ sources: [testTool.source()] });
  store = MemoryRecordStore.create().attach();
  await store.connect();
  await CacheMemory.create('main').configure({ prefix: 'lost' }).attach().connect();
  levels = repoOf(StockLevel, { collection: 'stock_levels', cache: 'main', ids: 'given' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  settings.$testReset();
});

afterAll(async () => {
  await store.close();
  cache.$testReset();
  recordStores.$testReset();
  repositories.$testReset();
  config.$testReset();
});

describe('clears lost in an outage of the cache', () => {
  test('[entity-t1281] are done again on their own once the cache is back, though the process uses it no more', async () => {
    await levels.insert({ id: 'bolts', quantity: 1001 });
    await levels.get('bolts');
    vi.useFakeTimers();
    const lines = logger.$testCapture();
    const outage = cut();
    await levels.update('bolts', { quantity: 1002 });
    await vi.advanceTimersByTimeAsync(60_000);
    // Tried again meanwhile, but not without end: at most about one try in 2.5 seconds.
    assert.ok(outage.tries() > 5 && outage.tries() < 30, String(outage.tries()));
    assert.ok(copies().includes('1001'));
    outage.back();
    await vi.advanceTimersByTimeAsync(5000);
    assert.ok(!copies().includes('1001'));
    testMatch.like(
      lines.filter((l) => l.message.includes('are done again')).map((l) => l.fields),
      [{ entity: 'test.lostclears.StockLevel', replayed: 1, waiting: 0 }],
    );
    // Nothing waits: no timer is left.
    assert.equal(vi.getTimerCount(), 0);
  });

  test('[entity-t1282] are done again at the shutdown, before the cache closes', async () => {
    await levels.insert({ id: 'nuts', quantity: 2001 });
    await levels.get('nuts');
    settings.$testSet(EntityCacheSettings, { replayIntervalMs: 600_000 });
    const outage = cut();
    await levels.update('nuts', { quantity: 2002 });
    outage.back();
    assert.ok(copies().includes('2001'));
    let atClose = '';
    const conn = cache.get('main');
    const close = conn.close.bind(conn);
    vi.spyOn(conn, 'close').mockImplementation(async () => {
      atClose = copies();
      await close();
    });
    const lifecycle = testTool.lifecycle([CacheHost, LostClearHost]);
    await lifecycle.start();
    await lifecycle.stop();
    assert.ok(atClose.length > 0 && !atClose.includes('2001'), atClose);
    await conn.connect();
  });

  test('[entity-t1283] that still find no cache at the shutdown are told, and hold nothing up', async () => {
    await levels.insert({ id: 'screws', quantity: 3001 });
    await levels.get('screws');
    settings.$testSet(EntityCacheSettings, { replayIntervalMs: 600_000 });
    const lines = logger.$testCapture();
    cut();
    await levels.update('screws', { quantity: 3002 });
    await new LostClearHost().close();
    testMatch.like(
      lines.filter((l) => l.message.startsWith('cache clears are lost')).map((l) => l.fields),
      [{ entity: 'test.lostclears.StockLevel', waiting: 1 }],
    );
  });
});
