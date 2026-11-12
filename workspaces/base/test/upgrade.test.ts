import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeveloperError, Field, hub } from '@leyyo/core';
import { brokerHubTopics, brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import {
  Entity,
  entityContext,
  EntityWorker,
  OutboxRelay,
  Repo,
  repositories,
  sysUserUpgrade,
  Unique,
  type EntityDocument,
  entityStores,
  type StoreCollection,
  entitySchema,
} from '@leyyo/entity';
import { openStores } from './stores.ts';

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
  @Field('text') id!: string;
  @Field('text') label!: string;
  @Field('text') @Unique() code!: string;
}

// Version 1 was written before 4.1.54, with `createdBy` / `updatedBy` as `[user, client?, actor?]`.
@Entity('test.upgrade.Note', { mode: 'current', schema: 2, upgrades: { 2: sysUserUpgrade() } })
class Note {
  @Field('text') id!: string;
}

// Version 1 records written from 2026-11-08T10:00 on already hold the new order.
@Entity('test.upgrade.Memo', {
  mode: 'current',
  schema: 2,
  upgrades: { 2: sysUserUpgrade({ before: '2026-11-08T10:00:00Z' }) },
})
class Memo {
  @Field('text') id!: string;
}

class ItemRepo extends Repo {
  constructor() {
    super(Item, { collection: 'items', cache: 'main', ids: 'given' });
  }
}

let items: ItemRepo;
let col: StoreCollection;
let broker: BrokerMemory;
let relay: OutboxRelay;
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
  while ((await relay.runOnce()) > 0) {
    await broker.drain();
  }
}

beforeAll(async () => {
  closeStores = await openStores(['items', 'notes', 'memos', 'outbox', 'trashes'], 'upgrade');
  col = entityStores.get().collection('items');
  broker = BrokerMemory.create().configure({}).attach();
  await broker.connect();
  relay = new OutboxRelay({ broker });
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
}, 60_000);

afterAll(async () => {
  await hub.stop();
  hub.$testReset();
  await closeStores();
  entityStores.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[11.1] upgrade of stored records', () => {
  it('[11.1.1] a worker that starts asks for it, and a worker of the group upgrades every isolation', async () => {
    const worker = new EntityWorker({ batchSize: 2 });
    await worker.start();
    await settle();
    await worker.stop();
    const raw = async (key: string): Promise<EntityDocument | undefined> =>
      (await col.get(key))?.value;
    expect(await raw('t1::a')).toMatchObject({ label: 'A', code: 'A1', _schema: 3, _revision: 2 });
    expect(await raw('t1::a')).not.toHaveProperty('title');
    expect((await raw('t1::a'))?.['updatedAt']).toBe('2026-01-01T00:00:00.000Z');
    expect(await raw('t1::b')).toMatchObject({ code: 'B1', _schema: 3, _revision: 5 });
    // A trashed one is upgraded too, without unique keys.
    expect(await raw('t2::c')).toMatchObject({ label: 'C', code: 'C1', _schema: 3 });
    // The unique keys moved with the values, where the store keeps them with key documents.
    expect([
      await raw('unique::code::t2::C1'),
      await raw('unique::code::t1::a1'),
      await raw('unique::code::t1::A1'),
    ]).toEqual([undefined, undefined, isKeyed() ? { id: 'a' } : undefined]);
    expect((await items.findBy('code', 'A1'))?.['id']).toBe('a');
    expect(await items.findBy('code', 'a1')).toBeUndefined();
    expect((await items.findBy('code', 'B1'))?.['id']).toBe('b');
    // The one whose new code is taken stays as it was.
    expect(await raw('t1::d')).toMatchObject({ title: 'D', code: 'd1', _revision: 1 });
  });

  it('[11.1.2] once nothing is older, a worker that starts asks for nothing', async () => {
    await col.remove('t1::d');
    if (isKeyed()) {
      await col.remove('unique::code::t1::d1');
    }
    expect(await items.requestUpgrade()).toBe(false);
    const worker = new EntityWorker();
    await worker.start();
    await worker.stop();
    expect(await relay.runOnce()).toBe(0);
  });
});

describe('[11.2] the old order of createdBy and updatedBy', () => {
  const at = '2026-01-01T00:00:00.000Z';
  let notes: Repo;
  let memos: Repo;

  beforeAll(async () => {
    notes = new (class extends Repo {
      constructor() {
        super(Note, { collection: 'notes', ids: 'given' });
      }
    })();
    memos = new (class extends Repo {
      constructor() {
        super(Memo, { collection: 'memos', ids: 'given' });
      }
    })();
    const notesCol = entityStores.get().collection('notes');
    const put = (key: string, doc: EntityDocument) =>
      (key.startsWith('m') ? entityStores.get().collection('memos') : notesCol).insert(key, {
        _revision: 1,
        ...doc,
      });
    await put('n1', {
      id: 'n1',
      createdAt: at,
      createdBy: ['u1'],
      updatedAt: at,
      updatedBy: [null],
    });
    await put('n2', {
      id: 'n2',
      createdAt: at,
      createdBy: ['u1', 'web', 'admin'],
      updatedAt: at,
      updatedBy: ['u1', null, 'u1'],
    });
    // Written by this version: the new order, at the new schema.
    await put('n3', {
      id: 'n3',
      createdAt: at,
      createdBy: ['billing-service'],
      updatedAt: at,
      updatedBy: ['billing-service'],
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

  it('[11.2.1] reads turn the tuples of an older schema; the new schema is left as it is', async () => {
    expect(await notes.get('n1')).toMatchObject({ createdBy: [null, 'u1'], updatedBy: [null] });
    expect(await notes.get('n2')).toMatchObject({
      createdBy: ['web', 'u1', 'admin'],
      updatedBy: [null, 'u1'],
    });
    expect(await notes.get('n3')).toMatchObject({
      createdBy: ['billing-service'],
      updatedBy: ['billing-service'],
    });
  });

  it('[11.2.2] before keeps the tuples written from that moment on', async () => {
    expect(await memos.get('m1')).toMatchObject({
      createdBy: [null, 'u1'],
      updatedBy: ['billing-service'],
    });
    expect(() => sysUserUpgrade({ before: 'yesterday' })).toThrow(DeveloperError);
  });

  it('[11.2.3] the stored records are turned once by the upgrade of stored records', async () => {
    expect(await notes.upgradeStored()).toBe(2);
    const notesCol = entityStores.get().collection('notes');
    expect((await notesCol.get('n1'))?.value).toMatchObject({
      createdBy: [null, 'u1'],
      _schema: 2,
    });
    expect(await notes.upgradeStored()).toBe(0);
    expect((await notesCol.get('n1'))?.value['createdBy']).toEqual([null, 'u1']);
  });
});
