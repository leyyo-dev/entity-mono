import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  connections,
  healthChecks,
  Injectable,
  logger,
  OnVerify,
  testResets,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { EntityLoopHost, entityLoops, EntityStoreHost, entityStores } from '@leyyo/entity';
import { MemoryEntityStore } from '@leyyo/entity/testing';

beforeEach(() => {
  config.load({ sources: [testTool.source()] });
});

afterEach(async () => {
  vi.useRealTimers();
  config.$testReset();
  entityStores.$testReset();
  connections.$testReset();
  // Unplugs the recorder of the core contracts (healthChecks, metricFactory, drainNeeds).
  await testResets.$testRun();
});

describe('health checks of the entity stores', () => {
  test('[entity-t385] every store gets a non-critical check in healthChecks of the core', async () => {
    const infra = testTool.infra();
    MemoryEntityStore.create().attach();
    const host = new EntityStoreHost();
    try {
      await host.connect();
      const check = infra.checks.get('entity-store-main');
      assert.ok(check !== undefined);
      assert.equal(check.critical, false);
      assert.equal(check.connection?.name, 'main');
      await check.check(new AbortController().signal);
    } finally {
      await host.close();
    }
  });

  test('[entity-t386] after a reset of the core the host registers the check again', async () => {
    for (let round = 0; round < 2; round++) {
      const infra = testTool.infra();
      MemoryEntityStore.create('again').attach();
      const host = new EntityStoreHost();
      try {
        await host.connect();
        assert.ok(infra.checks.has('entity-store-again'), `round ${String(round)}`);
        assert.ok(healthChecks.has('entity-store-again'));
      } finally {
        await host.close();
      }
      entityStores.$testReset();
      connections.$testReset();
      await testResets.$testRun();
    }
  });
});

describe('entity shutdown', () => {
  test('[entity-t796] startup rollback stops the loops before closing their store', async () => {
    const store = MemoryEntityStore.create().attach();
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
    });

    @Injectable()
    class Refused {
      @OnVerify()
      check(): void {
        events.push('verify');
        throw new Error('injected verify failure');
      }
    }

    const lifecycle = testTool.lifecycle([EntityLoopHost, Refused, EntityStoreHost]);
    await assert.rejects(lifecycle.start());
    assert.equal(lifecycle.state, 'failed');
    assert.equal(entityLoops.isStarted, false);
    assert.deepEqual(events, ['start loop', 'verify', 'stop loop', 'close store']);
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
    });
    entityLoops.add({
      start: () => undefined,
      stop: () => {
        events.push('stop last');
        return gate.promise;
      },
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

  test('[entity-t798] store shutdown reports a rejected and a hung close while other stores close', async () => {
    vi.useFakeTimers();
    const gate = Promise.withResolvers<undefined>();
    const stuck = MemoryEntityStore.create('stuck').attach();
    const refused = MemoryEntityStore.create('refused').attach();
    const healthy = MemoryEntityStore.create('healthy').attach();
    vi.spyOn(stuck, 'close').mockReturnValueOnce(gate.promise);
    vi.spyOn(refused, 'close').mockRejectedValueOnce(new Error('injected close failure'));
    const healthyClose = vi.spyOn(healthy, 'close');
    const lines = logger.$testCapture();

    try {
      const stopped = new EntityStoreHost().close({
        stage: 'shutdown',
        timeoutMs: 100,
        signal: new AbortController().signal,
      });
      await vi.advanceTimersByTimeAsync(100);
      await stopped;
      assert.equal(healthyClose.mock.calls.length, 1);
      assert.ok(
        lines.some(
          (line) =>
            line.message === 'an entity store failed to close' &&
            line.fields?.['store'] === 'refused',
        ),
      );
      assert.ok(
        lines.some(
          (line) =>
            line.message === 'an entity store did not close in time' &&
            line.fields?.['store'] === 'stuck',
        ),
      );
    } finally {
      gate.resolve(undefined);
    }
  });
});
