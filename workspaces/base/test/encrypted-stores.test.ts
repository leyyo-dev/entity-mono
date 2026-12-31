import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { config, Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Encrypted,
  entities,
  Entity,
  entityContext,
  repositories,
  WorkerStoppedError,
  type BulkOptions,
  type BulkProgress,
  type Repo,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { recordStores } from '@leyyo/record';
import { dataProtection, keyRing } from '@leyyo/protect';
import { applySchema, openStores, SETUP_TIMEOUT_MS, useStoreRun } from './stores.ts';

// The accounts of a bank whose IBAN became encrypted after they were written: the job that
// protects them, on the memory store or on the server whose keys are set.
@Entity('test.encrypted.Account', { isolation: ['tenant'], mode: 'current' })
class Account {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Encrypted()
  iban!: string;
}

const ids = ['a1', 'a2', 'a3', 'a4', 'a5'];

let accounts: Repo;
let closeStores: () => Promise<void>;

useStoreRun();

/** The stored IBAN of each account, by id. */
async function stored(): Promise<Map<string, string>> {
  const records = await recordStores
    .get()
    .collection('accounts')
    .find({ limit: 100, isConsistent: true });
  return new Map(records.map((r) => [String(r.value['id']), String(r.value['iban'])]));
}

beforeAll(async () => {
  config.load({
    sources: [testTool.source({ PROTECT_MASTER_KEYS: randomBytes(32).toString('base64') })],
  });
  dataProtection.attachMemory();
  await keyRing.refresh();
  closeStores = await openStores(['accounts', 'leyyo_broker_outbox'], 'encrypted');
  entityContext.use({ user: () => 'teller-7', isolation: { tenant: () => 'kadikoy' } });
  accounts = repoOf(Account, { collection: 'accounts', cache: 'main', ids: 'given' });
  await applySchema();
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  entities.$testReset();
  await closeStores();
  repositories.$testReset();
  entityContext.$testReset();
  dataProtection.$testReset();
  config.$testReset();
}, SETUP_TIMEOUT_MS);

describe('protecting stored clear values on every store', () => {
  test('[entity-t1103] encryptStored goes on after the last record handled when its signal ended the run before, and protects every record once', async () => {
    const collection = recordStores.get().collection('accounts');
    for (const id of ids) {
      await accounts.insert({ id, iban: `TR-${id}` });
    }
    // In clear, as before the field was encrypted.
    for (const { key, value } of await collection.find({
      limit: 100,
      isConsistent: true,
    })) {
      await collection.replace(key, { ...value, iban: `TR-${String(value['id'])}` });
    }
    const clear = async (): Promise<string[]> =>
      [...(await stored())].filter(([, iban]) => iban.startsWith('TR-')).map(([id]) => id);
    testMatch.same((await clear()).sort(), ids);

    // Stopped once two records are done.
    const stopper = new AbortController();
    const progress: BulkProgress = { count: 0 };
    const options: BulkOptions = { batchSize: 2, signal: stopper.signal, progress };
    let count = 0;
    Object.defineProperty(progress, 'count', {
      get: () => count,
      set: (value: number) => {
        count = value;
        if (value >= 2) {
          stopper.abort();
        }
      },
    });
    await assert.rejects(accounts.encryptStored(options), WorkerStoppedError);
    const first = progress.count;
    assert.ok(first >= 2 && first < ids.length, `the run ended after ${String(first)}`);
    testMatch.same((await clear()).sort(), ids.slice(first));

    assert.equal(await accounts.encryptStored({ batchSize: 2, progress }), ids.length - first);
    assert.equal(progress.count, ids.length);
    testMatch.same(await clear(), []);
    for (const id of ids) {
      assert.equal((await accounts.get(id))['iban'], `TR-${id}`);
    }
    assert.equal(await accounts.encryptStored(), 0, 'a second run finds nothing');
  });
});
