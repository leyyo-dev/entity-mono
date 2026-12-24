import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { container, Field, Injectable, OnBootstrap, tasks } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  Entity,
  entityContext,
  entitySchema,
  EntitySchemaHost,
  Repo,
  repositories,
} from '@leyyo/entity';
import { recordStores, RecordStoreHost } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';

@Entity('test.early.Key', { mode: 'current', softDelete: false })
class Key {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.early.Bike', { mode: 'current', softDelete: false })
class Bike {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.early.Wheel', { mode: 'current', softDelete: false })
class Wheel {
  @Field('leyyo.core.PlainText')
  id!: string;
}

/** Made with `new` when the file loads, like the key store of `@leyyo/protect-entity`. */
class KeyRepo extends Repo {
  constructor() {
    super(Key, { collection: 'keys' });
  }
}

/** Declared, never asked for: `entitySchema` makes it to plan its collection. */
@Injectable()
class BikeRepo extends Repo {
  constructor() {
    super(Bike, { collection: 'bikes' });
  }
}

/** Declared and made with `new` too: never made a second time. */
@Injectable()
class WheelRepo extends Repo {
  constructor() {
    super(Wheel, { collection: 'wheels' });
  }
}

/** What a bootstrap hook ordered after the schema found, like `ProtectionHost.load`. */
const found: boolean[] = [];

@Injectable()
class KeyReader {
  @OnBootstrap({ after: [RecordStoreHost, EntitySchemaHost] })
  read(): Promise<void> {
    found.push(main.native.has('keys'));
    return Promise.resolve();
  }
}

let main: MemoryRecordStore;

/** A run of a task through the bootstrap stage, with the reader of the keys. */
async function runTask(name: string, args: readonly string[]): Promise<string> {
  const written = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  tasks.$testRequest(name, args);
  await testTool.lifecycle([RecordStoreHost, EntitySchemaHost, KeyReader]).start();
  const out = written.mock.calls.map((c) => String(c[0])).join('');
  written.mockRestore();
  return out;
}

beforeAll(() => {
  main = MemoryRecordStore.create().attach();
  entityContext.use({ user: () => 'u1' });
  new KeyRepo();
  new WheelRepo();
});

afterEach(async () => {
  tasks.$testReset();
  entitySchema.$testReset();
  vi.restoreAllMocks();
  found.length = 0;
  if (!main.isConnected) {
    await main.connect();
  }
  main.native.clear();
  await main.close();
});

afterAll(() => {
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('the repositories planned', () => {
  test('[entity-t858] the plan has the collection of a declared repository nothing asked for, and makes no second one of a repository made with new', () => {
    assert.equal(repositories.find(Bike), undefined);
    const made = repositories.find(Wheel);
    const collections = entitySchema.plan().map((c) => c.collection);
    assert.ok(collections.includes('bikes'));
    assert.ok(collections.includes('keys'));
    assert.ok(collections.includes('wheels'));
    assert.ok(repositories.find(Bike) instanceof BikeRepo);
    assert.equal(repositories.find(Wheel), made);
    assert.equal(container.isResolved(BikeRepo), true);
  });
});

describe('the schema of a task at bootstrap', () => {
  test('[entity-t856] entity.schema makes the collections before a bootstrap hook ordered after EntitySchemaHost reads them, once', async () => {
    const apply = vi.spyOn(entitySchema, 'apply');
    const out = await runTask('entity.schema', []);
    assert.deepEqual(found, [true]);
    // The pass at bootstrap and the task's own, which finds nothing new.
    assert.equal(apply.mock.calls.length, 2);
    assert.deepEqual(await apply.mock.results[1]?.value, []);
    assert.ok(out.includes('entity.schema: ensured\n'));
    assert.ok(out.includes('collection keys'));
  });

  test('[entity-t857] core.schema with the step entity does it too; --dry-run and another step do not', async () => {
    const apply = vi.spyOn(entitySchema, 'apply');
    const out = await runTask('core.schema', ['--step', 'entity']);
    assert.deepEqual(found, [true]);
    assert.equal(apply.mock.calls.length, 2);
    assert.deepEqual(await apply.mock.results[1]?.value, []);
    assert.ok(out.includes('entity: ensured\n'));
    main.native.clear();
    await runTask('entity.schema', ['--dry-run']);
    await runTask('core.schema', ['--dry-run']);
    assert.deepEqual(found, [true, false, false]);
    assert.equal(apply.mock.calls.length, 2);
  });
});
