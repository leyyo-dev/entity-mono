import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import '@leyyo/app-infra';
import { health } from '@leyyo/app-infra';
import { EntityStoreHost, entityStores } from '@leyyo/entity';
import { MemoryEntityStore } from '@leyyo/entity/testing';

/** The component of `name` in the health report, or `undefined`. */
async function componentOf(name: string): Promise<unknown> {
  const report = await health.check();
  return report.components[name];
}

beforeEach(() => {
  config.load({ sources: [testTool.source()] });
});

afterEach(() => {
  config.$testReset();
  entityStores.$testReset();
  connections.$testReset();
  health.$testReset();
});

describe('[21.1] health checks of the entity stores', () => {
  test('[21.1.1] every store gets a non-critical check once @leyyo/app-infra is loaded', async () => {
    MemoryEntityStore.create().attach();
    const host = new EntityStoreHost();
    try {
      await host.connect();
      const component = (await componentOf('entity-store-main')) as Record<string, unknown>;
      assert.equal(component['status'], 'UP');
      assert.equal(component['critical'], false);
    } finally {
      await host.close();
    }
  });

  test('[21.1.2] after a reset of the pool the host registers the check again', async () => {
    for (let round = 0; round < 2; round++) {
      MemoryEntityStore.create('again').attach();
      const host = new EntityStoreHost();
      try {
        await host.connect();
        assert.notEqual(
          await componentOf('entity-store-again'),
          undefined,
          `round ${String(round)}`,
        );
      } finally {
        await host.close();
      }
      entityStores.$testReset();
      connections.$testReset();
      health.$testReset();
    }
  });
});
