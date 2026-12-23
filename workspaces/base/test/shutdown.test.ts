import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  connections,
  Injectable,
  logger,
  OnServe,
  OnVerify,
  testResets,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { EntityLoopHost, entityLoops } from '@leyyo/entity';
import { recordStores, RecordStoreHost } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';

beforeEach(() => {
  config.load({ sources: [testTool.source()] });
});

afterEach(async () => {
  vi.useRealTimers();
  config.$testReset();
  recordStores.$testReset();
  connections.$testReset();
  // Unplugs the recorder of the core contracts (healthChecks, metricFactory, drainNeeds).
  await testResets.$testRun();
});

describe('entity shutdown', () => {
  test('[entity-t796] startup rollback stops the loops before closing their store', async () => {
    const store = MemoryRecordStore.create().attach();
    const events: string[] = [];
    const close = store.close.bind(store);
    vi.spyOn(store, 'close').mockImplementation(async () => {
      events.push('close store');
      await close();
    });
    entityLoops.add({
      start: () => {
        events.push('start loop');
      },
      stop: () => {
        events.push('stop loop');
        return Promise.resolve();
      },
      tick: () => Promise.resolve(),
    });

    // A serve hook after the loops' fails: the loops started and are stopped first.
    @Injectable()
    class Refused {
      @OnServe({ after: [EntityLoopHost] })
      check(): void {
        events.push('serve');
        throw new Error('injected verify failure');
      }
    }

    const lifecycle = testTool.lifecycle([EntityLoopHost, Refused, RecordStoreHost]);
    await assert.rejects(lifecycle.start());
    assert.equal(lifecycle.state, 'failed');
    assert.equal(entityLoops.isStarted, false);
    assert.deepEqual(events, ['start loop', 'serve', 'stop loop', 'close store']);
  });

  test('[entity-t871] a start that fails its checks never starts a loop: they start in @OnServe', async () => {
    MemoryRecordStore.create().attach();
    const events: string[] = [];
    entityLoops.add({
      start: () => {
        events.push('start loop');
      },
      stop: () => Promise.resolve(),
      tick: () => Promise.resolve(),
    });

    @Injectable()
    class Refused {
      @OnVerify()
      check(): void {
        events.push('verify');
        throw new Error('injected verify failure');
      }
    }

    await assert.rejects(testTool.lifecycle([EntityLoopHost, Refused, RecordStoreHost]).start());
    assert.deepEqual(events, ['verify']);
  });

  test('[entity-t797] a hung entity loop does not prevent the earlier loop from stopping', async () => {
    vi.useFakeTimers();
    const gate = Promise.withResolvers<undefined>();
    const events: string[] = [];
    const lines = logger.$testCapture();
    const host = new EntityLoopHost();
    entityLoops.add({
      start: () => undefined,
      stop: () => {
        events.push('stop first');
        return Promise.resolve();
      },
      tick: () => Promise.resolve(),
    });
    entityLoops.add({
      start: () => undefined,
      stop: () => {
        events.push('stop last');
        return gate.promise;
      },
      tick: () => Promise.resolve(),
    });
    await host.start();

    try {
      const stopped = host.stop({
        stage: 'drain',
        timeoutMs: 100,
        signal: new AbortController().signal,
      });
      await vi.advanceTimersByTimeAsync(100);
      await stopped;
      assert.deepEqual(events, ['stop last', 'stop first']);
      assert.ok(lines.some((line) => line.message === 'an entity loop did not stop in time'));
    } finally {
      gate.resolve(undefined);
    }
  });
});
