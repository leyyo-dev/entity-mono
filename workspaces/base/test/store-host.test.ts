import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, healthChecks, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { EntityStoreHost, entityStores } from '@leyyo/entity';
import { MemoryEntityStore } from '@leyyo/entity/testing';

beforeEach(() => {
  config.load({ sources: [testTool.source()] });
});

afterEach(async () => {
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
