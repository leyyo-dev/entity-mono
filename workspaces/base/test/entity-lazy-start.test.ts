import { afterAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Field, Injectable } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { Entity, entityContext, EntitySchemaHost, Repo, repositories } from '@leyyo/entity';
import { recordStores, RecordStoreHost } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';

@Entity('test.lazy.Saddle', { mode: 'current', softDelete: false })
class Saddle {
  @Field('leyyo.core.PlainText')
  id!: string;
}

/** Declared, never asked for, as an application's repository without `eager`. */
@Injectable()
class SaddleRepo extends Repo {
  constructor() {
    super(Saddle, { collection: 'saddles' });
  }
}

afterAll(() => {
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  config.$testReset();
});

describe('a start without the schema', () => {
  test('[entity-t865] makes the declared repositories, so the start finds them as on a developer machine', async () => {
    // As in staging and production: the schema is the deploy step's, not the start's.
    config.load({ sources: [testTool.source({ ENTITY_SCHEMA_ON_START: 'false' })] });
    MemoryRecordStore.create().attach();
    entityContext.use({ user: () => 'u1' });
    assert.equal(repositories.find(Saddle), undefined);
    const run = testTool.lifecycle([RecordStoreHost, EntitySchemaHost]);
    await run.start();
    await run.stop();
    assert.ok(repositories.find(Saddle) instanceof SaddleRepo);
  });
});
