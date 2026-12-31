import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { searchIndexHook } from '@leyyo/entity';
import { searchWriteTurn } from '@leyyo/entity-trash/lock';
import { LockHeldError, locks } from '@leyyo/lock';
import { SearchMemory, searches, type SearchBase } from '@leyyo/search';

const INDEX = 'leyyo_entity_search_turn';
const KEY = { entity: 'test.trash.Note', id: 'n1' };

/** A document of the note at a revision. */
const document = (revision: number, text: string) => ({
  ...KEY,
  revision,
  high: ['text'],
  middle: [],
  data: { text },
});

/**
 * The engine as another process sees it: the same indexes, its reads of the main index held
 * until `release` is called, so a write of this "process" stands between its read and its write.
 */
function slowed(engine: SearchBase): { engine: SearchBase; release: () => void; waiting: number } {
  let open: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const state = { engine, release: () => open?.(), waiting: 0 };
  state.engine = new Proxy(engine, {
    get(target, property, receiver) {
      if (property !== 'get') {
        return Reflect.get(target, property, receiver) as unknown;
      }
      return async (index: string, ids: readonly string[]) => {
        const found = await target.get(index, ids);
        if (index === INDEX) {
          state.waiting++;
          await gate;
        }
        return found;
      };
    },
  });
  return state;
}

afterEach(async () => {
  await searches.find('turns')?.close();
  searches.$testReset();
  locks.$testReset();
  await testResets.$testRun();
});

describe('the turn of a search write', () => {
  test('[entity-t981] two processes write a record one after the other, so the older document never lands last; without the turn it does', async () => {
    const engine = SearchMemory.create('turns').configure({}).attach();
    await engine.connect();
    locks.attachMemory();
    const race = async (
      id: string,
      writeTurn: ReturnType<typeof searchWriteTurn> | undefined,
    ): Promise<unknown> => {
      const slow = slowed(engine);
      // Two hooks: the turns of one hook are per process, these two share only the lock.
      const options = { index: INDEX, ...(writeTurn === undefined ? {} : { writeTurn }) };
      const first = searchIndexHook(slow.engine, options);
      const second = searchIndexHook(engine, options);
      // The first process read "nothing stored" for revision 1 and waits before its write.
      const older = first.documentUpserted({ ...document(1, 'older'), id });
      await testTool.until(() => slow.waiting > 0);
      const newer = second.documentUpserted({ ...document(2, 'newer'), id });
      await testTool.settle(20);
      slow.release();
      await Promise.all([older, newer]);
      const found = await engine.search(INDEX, {
        where: [{ name: 'rid', op: 'eq', values: [id] }],
        limit: 1,
      });
      return found.items[0]?.['revision'];
    };
    // Without a turn the older document lands last; with it the newer one stays.
    assert.equal(await race('n1', undefined), 1);
    assert.equal(await race('n2', searchWriteTurn()), 2);
  });

  test('[entity-t982] a write that waits for its turn longer than waitMs fails with LockHeldError, so its event is tried again', async () => {
    const engine = SearchMemory.create('turns').configure({}).attach();
    await engine.connect();
    locks.attachMemory();
    const keys: string[] = [];
    const hook = searchIndexHook(engine, {
      index: INDEX,
      writeTurn: (key, write) => {
        keys.push(key);
        return searchWriteTurn({ waitMs: 20 })(key, write);
      },
    });
    await hook.documentUpserted(document(1, 'first'));
    // Another process holds the turn of the record.
    const lease = await locks.acquire(`entity-search:${keys[0] ?? ''}`, { leaseMs: 5000 });
    const error = await testTool.rejectionOf(hook.documentUpserted(document(2, 'second')));
    assert.ok(error instanceof LockHeldError, String(error));
    await locks.release(lease);
    await hook.documentUpserted(document(2, 'second'));
    const found = await engine.search(INDEX, { where: [], limit: 1 });
    testMatch.like(found.items[0], { revision: 2, high: ['second'] });
  });
});
