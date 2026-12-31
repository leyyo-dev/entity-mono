import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { DeveloperError, Field, hub } from '@leyyo/core';
import { brokerHubTopics, brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import {
  Entity,
  entityContext,
  EntityWorker,
  Repo,
  repositories,
  sysUserUpgrade,
  Unique,
  type EntityDocument,
  entitySchema,
} from '@leyyo/entity';
import { recordStores, type StoreCollection } from '@leyyo/record';
import { openStores, useStoreRun, SETUP_TIMEOUT_MS } from './stores.ts';
import { repoOf, drainOutbox } from '@leyyo/entity/testing';
import { EntityOutbox } from '@leyyo/entity/outbox';
import type { Outbox } from '@leyyo/outbox';

// Version 1 had `title`; 2 renamed it to `label`; 3 writes codes in capitals.
@Entity('test.upgrade.Item', {
  isolation: ['tenant'],
  mode: 'current',
  schema: 3,
  upgrades: {
    2: (d) => {
      d['label'] = d['title'];
      delete d['title'];
    },
    3: (d) => {
      d['code'] = String(d['code']).toUpperCase();
    },
  },
})
class Item {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  label!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  code!: string;
}

// Version 1 holds `createdBy` / `updatedBy` as tuples `[client, user?, actor?]`.
@Entity('test.upgrade.Note', { mode: 'current', schema: 2, upgrades: { 2: sysUserUpgrade() } })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
}

// Version 1 tuples written before 2026-11-08T10:00 hold the older order `[user, client?, actor?]`.
@Entity('test.upgrade.Memo', {
  mode: 'current',
  schema: 2,
  upgrades: { 2: sysUserUpgrade({ userFirstBefore: '2026-11-08T10:00:00Z' }) },
})
class Memo {
  @Field('leyyo.core.PlainText')
  id!: string;
}

class ItemRepo extends Repo {
  constructor() {
    super(Item, { collection: 'items', cache: 'main', ids: 'given' });
  }
}

let items: ItemRepo;
let col: StoreCollection;
let broker: BrokerMemory;
let relay: Outbox;
let closeStores: () => Promise<void>;

/** A record as an old deploy stored it, with its unique key. */
async function stored(tenant: string, id: string, doc: EntityDocument): Promise<void> {
  const value: EntityDocument = {
    id,
    tenant: { id: tenant },
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...doc,
  };
  await col.insert(`${tenant}::${id}`, value);
  if (isKeyed() && value['_trashId'] === undefined) {
    await col.insert(`unique::code::${tenant}::${String(value['code'])}`, { id });
  }
}

/** Whether the store keeps unique values with key documents (no unique indexes). */
function isKeyed(): boolean {
  return !col.store.capabilities.hasUniqueIndexes;
}

async function settle(): Promise<void> {
  await drainOutbox(relay, () => broker.drain());
}

useStoreRun();

beforeAll(async () => {
  closeStores = await openStores(['items', 'notes', 'memos', 'leyyo_broker_outbox'], 'upgrade');
  col = recordStores.get().collection('items');
  broker = BrokerMemory.create().configure({}).attach();
  await broker.connect();
  relay = EntityOutbox.create('relay-1').configure({ broker }).attach();
  hub.useTopics(brokerHubTopics(broker));
  await hub.start();
  entityContext.use({ isolation: { tenant: () => 't1' } });
  items = new ItemRepo();
  await entitySchema.apply();
  await stored('t1', 'a', { title: 'A', code: 'a1', _revision: 1 });
  await stored('t1', 'b', { label: 'B', code: 'b1', _schema: 2, _revision: 4 });
  await stored('t2', 'c', { title: 'C', code: 'c1', _revision: 1, _trashId: 'x' });
  // Upgraded, `d` would take the code `D1` of `e`.
  await stored('t1', 'd', { title: 'D', code: 'd1', _revision: 1 });
  await stored('t1', 'e', { label: 'E', code: 'D1', _schema: 3, _revision: 1 });
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  await hub.stop();
  hub.$testReset();
  await closeStores();
  recordStores.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('upgrade of stored records', () => {
  test('[entity-t406] a worker that starts asks for it, and a worker of the group upgrades every isolation', async () => {
    // Without its purge: the stored records are of January, long past the wait of a marked one.
    const worker = new EntityWorker({ batchSize: 2, purgesTrash: false });
    await worker.start();
    await settle();
    await worker.stop();
    const raw = async (key: string): Promise<EntityDocument | undefined> =>
      (await col.get(key))?.value;
    testMatch.like(await raw('t1::a'), { label: 'A', code: 'A1', _schema: 3, _revision: 2 });
    assert.ok(!('title' in ((await raw('t1::a')) ?? {})));
    assert.equal((await raw('t1::a'))?.['updatedAt'], '2026-01-01T00:00:00.000Z');
    testMatch.like(await raw('t1::b'), { code: 'B1', _schema: 3, _revision: 5 });
    // A trashed one is upgraded too, without unique keys.
    testMatch.like(await raw('t2::c'), { label: 'C', code: 'C1', _schema: 3 });
    // The unique keys moved with the values, where the store keeps them with key documents.
    testMatch.same(
      [
        await raw('unique::code::t2::C1'),
        await raw('unique::code::t1::a1'),
        await raw('unique::code::t1::A1'),
      ],
      [undefined, undefined, isKeyed() ? { id: 'a' } : undefined],
    );
    assert.equal((await items.findBy('code', 'A1'))?.['id'], 'a');
    assert.equal(await items.findBy('code', 'a1'), undefined);
    assert.equal((await items.findBy('code', 'B1'))?.['id'], 'b');
    // The one whose new code is taken stays as it was.
    testMatch.like(await raw('t1::d'), { title: 'D', code: 'd1', _revision: 1 });
  });

  test('[entity-t407] once nothing is older, a worker that starts asks for nothing', async () => {
    await col.remove('t1::d');
    if (isKeyed()) {
      await col.remove('unique::code::t1::d1');
    }
    assert.equal(await items.requestUpgrade(), false);
    const worker = new EntityWorker();
    await worker.start();
    await worker.stop();
    assert.equal(await relay.runOnce(), 0);
  });
});

describe('the old order of createdBy and updatedBy', () => {
  const at = '2026-01-01T00:00:00.000Z';
  let notes: Repo;
  let memos: Repo;

  beforeAll(async () => {
    notes = repoOf(Note, { collection: 'notes', ids: 'given' });
    memos = repoOf(Memo, { collection: 'memos', ids: 'given' });
    const notesCol = recordStores.get().collection('notes');
    const put = (key: string, doc: EntityDocument) =>
      (key.startsWith('m') ? recordStores.get().collection('memos') : notesCol).insert(key, {
        _revision: 1,
        ...doc,
      });
    await put('n1', {
      id: 'n1',
      createdAt: at,
      createdBy: [null, 'u1'],
      updatedAt: at,
      updatedBy: [null],
    });
    await put('n2', {
      id: 'n2',
      createdAt: at,
      createdBy: ['web', 'u1', 'admin'],
      updatedAt: at,
      updatedBy: [null, 'u1', 'u1'],
    });
    // Written by this version: an object, at the new schema.
    await put('n3', {
      id: 'n3',
      createdAt: at,
      createdBy: { client: 'billing-service', kind: 'cron' },
      updatedAt: at,
      updatedBy: { client: 'billing-service', kind: 'cron' },
      _schema: 2,
    });
    await put('m1', {
      id: 'm1',
      createdAt: '2026-11-08T09:00:00.000Z',
      createdBy: ['u1'],
      updatedAt: '2026-11-08T11:00:00.000Z',
      updatedBy: ['billing-service'],
    });
  });

  test('[entity-t408] reads turn the tuples of an older schema into objects; the new schema is left as it is', async () => {
    testMatch.same((await notes.get('n1')).createdBy, { user: 'u1' });
    testMatch.same((await notes.get('n1')).updatedBy, {});
    testMatch.same((await notes.get('n2')).createdBy, {
      user: 'u1',
      client: 'web',
      actor: 'admin',
    });
    testMatch.same((await notes.get('n2')).updatedBy, { user: 'u1' });
    testMatch.same((await notes.get('n3')).createdBy, {
      client: 'billing-service',
      kind: 'cron',
    });
  });

  test('[entity-t409] userFirstBefore reads the tuples written before it in the older order', async () => {
    testMatch.same((await memos.get('m1')).createdBy, { user: 'u1' });
    testMatch.same((await memos.get('m1')).updatedBy, { client: 'billing-service' });
    assert.throws(() => sysUserUpgrade({ userFirstBefore: 'yesterday' }), DeveloperError);
  });

  test('[entity-t410] the stored records are turned once by the upgrade of stored records', async () => {
    assert.equal(await notes.upgradeStored(), 2);
    const notesCol = recordStores.get().collection('notes');
    testMatch.like((await notesCol.get('n1'))?.value, {
      createdBy: { user: 'u1' },
      _schema: 2,
    });
    assert.equal(await notes.upgradeStored(), 0);
    testMatch.same((await notesCol.get('n1'))?.value['createdBy'], { user: 'u1' });
  });
});
