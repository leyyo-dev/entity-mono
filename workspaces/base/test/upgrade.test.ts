import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Field } from '@leyyo/core';
import { brokers } from '@leyyo/broker';
import { MemoryBroker } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import { documents, type DocumentCollection } from '@leyyo/document';
import {
  Entity,
  entityContext,
  EntityWorker,
  OutboxRelay,
  Repo,
  repositories,
  Unique,
  type EntityDocument,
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

class ItemRepo extends Repo {
  constructor() {
    super(Item, { collection: 'items', cache: 'main', ids: 'given' });
  }
}

let items: ItemRepo;
let col: DocumentCollection;
let broker: MemoryBroker;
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
  if (value['_trashId'] === undefined) {
    await col.insert(`unique::code::${tenant}::${String(value['code'])}`, { id });
  }
}

async function settle(): Promise<void> {
  while ((await relay.runOnce()) > 0) {
    await broker.drain();
  }
}

beforeAll(async () => {
  closeStores = await openStores(['items', 'outbox', 'trashes'], 'upgrade');
  col = documents.get().collection('items');
  broker = MemoryBroker.create().attach();
  await broker.connect();
  relay = new OutboxRelay({ broker });
  entityContext.use({ isolation: { tenant: () => 't1' } });
  items = new ItemRepo();
  await stored('t1', 'a', { title: 'A', code: 'a1', _revision: 1 });
  await stored('t1', 'b', { label: 'B', code: 'b1', _schema: 2, _revision: 4 });
  await stored('t2', 'c', { title: 'C', code: 'c1', _revision: 1, _trashId: 'x' });
  // Upgraded, `d` would take the code `D1` of `e`.
  await stored('t1', 'd', { title: 'D', code: 'd1', _revision: 1 });
  await stored('t1', 'e', { label: 'E', code: 'D1', _schema: 3, _revision: 1 });
}, 60_000);

afterAll(async () => {
  await closeStores();
  documents.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[11.1] upgrade of stored records', () => {
  it('[11.1.1] a worker that starts asks for it, and a worker of the group upgrades every isolation', async () => {
    const worker = new EntityWorker({ broker, batchSize: 2 });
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
    expect(await raw('unique::code::t2::C1')).toBeUndefined();
    // The unique keys moved with the values.
    expect(await raw('unique::code::t1::a1')).toBeUndefined();
    expect(await raw('unique::code::t1::A1')).toEqual({ id: 'a' });
    expect((await items.findBy('code', 'B1'))?.['id']).toBe('b');
    // The one whose new code is taken stays as it was.
    expect(await raw('t1::d')).toMatchObject({ title: 'D', code: 'd1', _revision: 1 });
  });

  it('[11.1.2] once nothing is older, a worker that starts asks for nothing', async () => {
    await col.remove('t1::d');
    await col.remove('unique::code::t1::d1');
    expect(await items.requestUpgrade()).toBe(false);
    const worker = new EntityWorker({ broker });
    await worker.start();
    await worker.stop();
    expect(await relay.runOnce()).toBe(0);
  });
});
