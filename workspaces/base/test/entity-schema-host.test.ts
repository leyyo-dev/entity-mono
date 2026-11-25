import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { entitySchema, EntitySchemaHost } from '@leyyo/entity';

afterEach(() => {
  vi.restoreAllMocks();
  config.$testReset();
});

/** Whether the host made the schema, with these environment values. */
async function appliedWith(values: Record<string, string>): Promise<boolean> {
  config.$testReset();
  config.load({ sources: [testTool.source(values, 'env')] });
  const apply = vi.spyOn(entitySchema, 'apply').mockResolvedValue([]);
  await new EntitySchemaHost().apply();
  const isCalled = apply.mock.calls.length > 0;
  apply.mockRestore();
  return isCalled;
}

describe('the schema at start', () => {
  test('[entity-t559] is made in development and test, not in staging and production, unless ENTITY_SCHEMA_ON_START says', async () => {
    assert.equal(await appliedWith({ DEPLOY_ENV: 'development' }), true);
    assert.equal(await appliedWith({ DEPLOY_ENV: 'test' }), true);
    assert.equal(await appliedWith({ DEPLOY_ENV: 'staging' }), false);
    assert.equal(await appliedWith({ DEPLOY_ENV: 'production' }), false);
    assert.equal(
      await appliedWith({ DEPLOY_ENV: 'production', ENTITY_SCHEMA_ON_START: 'true' }),
      true,
    );
    assert.equal(
      await appliedWith({ DEPLOY_ENV: 'development', ENTITY_SCHEMA_ON_START: 'false' }),
      false,
    );
  });
});
