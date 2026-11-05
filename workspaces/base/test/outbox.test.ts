import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Field, settings } from '@leyyo/core';
import { brokers, type BrokerMessage } from '@leyyo/broker';
import { MemoryBroker } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import { MemoryCache } from '@leyyo/cache/testing';
import { documents } from '@leyyo/document';
import { MemoryDocumentStore } from '@leyyo/document/testing';
import {
  Entity,
  entityContext,
  ENTITY_TOPICS,
  Enum,
  OutboxRelay,
  OutboxSettings,
  Relation,
  Repo,
  WorkerSettings,
  repositories,
  type EntityEventData,
  type OutboxEvent,
} from '@leyyo/entity';

// samet-define:literal
const RegionItems = ['europe', 'asia'] as const;

@Entity('test.outbox.Country', { mode: 'current' })
class Country {
  @Field('text') id!: string;
  @Field('text') name!: string;
  @Field('object') @Enum(RegionItems, { inPortion: true }) region!: { id: string };
}

@Entity('test.outbox.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('text') id!: string;
  @Field('text') name!: string;
  @Field('object') @Relation(() => Country, { inPortion: true }) country!: { id: string };
}

@Entity('test.outbox.Product', { isolation: ['tenant'], mode: 'current' })
class Product {
  @Field('text') id!: string;
  @Field('object') @Relation(() => Brand, { onDelete: 'mark' }) brand!: { id: string };
}

class CountryRepo extends Repo {
  constructor() {
    super(Country, { collection: 'countries', ids: 'given' });
  }
}
class BrandRepo extends Repo {
  constructor() {
    super(Brand, { collection: 'brands' });
  }
}
class ProductRepo extends Repo {
  constructor() {
    super(Product, { collection: 'products' });
  }
}

let countries: CountryRepo;
let brands: BrandRepo;
let broker: MemoryBroker;

/** The events waiting in the outbox, oldest first. */
async function waiting(): Promise<OutboxEvent[]> {
  const records = await documents
    .get()
    .collection('outbox')
    .find({ orderBy: [{ path: 'createdAt', direction: 'asc' }], isConsistent: true });
  return records.map((r) => r.value as unknown as OutboxEvent);
}

async function clear(): Promise<void> {
  const col = documents.get().collection('outbox');
  for (const e of await waiting()) {
    await col.remove(e.id);
  }
}

beforeAll(async () => {
  await MemoryDocumentStore.create().attach().connect();
  await MemoryCache.create().cache({ prefix: 'outbox' }).attach().connect();
  broker = MemoryBroker.create().attach();
  await broker.connect();
  entityContext.use({ user: () => 'u-1', isolation: { tenant: () => 't1' } });
  countries = new CountryRepo();
  brands = new BrandRepo();
  new ProductRepo();
  await countries.insert({ id: 'TR', name: 'Türkiye', region: { id: 'europe' } });
});

afterAll(() => {
  documents.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  settings.$testReset();
});

describe('[6.1] writes', () => {
  it('[6.1.1] a change of a followed portion field writes an event with its record', async () => {
    await clear();
    const country = await countries.update('TR', { region: { id: 'asia' } });
    const events = await waiting();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      topic: ENTITY_TOPICS.portionChanged,
      key: countries.urn(country),
      dataVersion: 1,
      data: {
        entity: 'test.outbox.Country',
        id: 'TR',
        revision: country['_revision'],
        isolation: {},
        fields: ['region'],
      },
    });
  });

  it('[6.1.2] a change outside the portion writes nothing', async () => {
    await clear();
    await countries.update('TR', { name: 'Turkey' });
    expect(await waiting()).toEqual([]);
  });

  it('[6.1.3] trash and recover write events when a relation marks the record', async () => {
    await clear();
    const brand = await brands.insert({ name: 'Acme', country: { id: 'TR' } });
    expect(await waiting()).toEqual([]);
    const trashId = await brands.trash(brand['id'] as string);
    await brands.recover(trashId);
    const events = await waiting();
    expect(events.map((e) => e.topic)).toEqual([
      ENTITY_TOPICS.recordTrashed,
      ENTITY_TOPICS.recordRecovered,
    ]);
    expect(events.map((e) => (e.data as EntityEventData).trashId)).toEqual([trashId, trashId]);
    expect((events[0]?.data as EntityEventData | undefined)?.isolation).toEqual({ tenant: 't1' });
  });

  it('[6.1.4] a delete nobody marks or cascades writes nothing', async () => {
    await countries.insert({ id: 'DE', name: 'Germany', region: { id: 'europe' } });
    await clear();
    await countries.trash('DE');
    expect(await waiting()).toEqual([]);
  });
});

describe('[6.2] relay', () => {
  it('[6.2.1] publishes the events in order, keyed by URN, and empties the outbox', async () => {
    await clear();
    const received: BrokerMessage<EntityEventData>[] = [];
    await broker.subscribe<EntityEventData>({
      topics: Object.values(ENTITY_TOPICS),
      purpose: 'outbox-test',
      fromBeginning: true,
      handler: (m) => {
        received.push(m);
        return Promise.resolve();
      },
    });
    const brand = await brands.insert({ name: 'Bolt', country: { id: 'TR' } });
    const trashId = await brands.trash(brand['id'] as string);
    await brands.recover(trashId);
    await countries.update('TR', { region: { id: 'europe' } });

    const relay = new OutboxRelay({ broker, batchSize: 2 });
    expect(await relay.runOnce()).toBe(2);
    expect(await relay.runOnce()).toBe(1);
    expect(await relay.runOnce()).toBe(0);
    await broker.drain();

    expect(received.map((m) => m.data.id)).toEqual([brand['id'], brand['id'], 'TR']);
    expect(received[0]?.key).toBe(brands.urn(brand));
    expect(await waiting()).toEqual([]);
  });
});

describe('[6.3] settings', () => {
  it('[6.3.1] the worker and the relay have their batch settings in code', () => {
    expect(settings.get(WorkerSettings)).toMatchObject({ batchSize: 500, pauseMs: 0 });
    expect(settings.get(OutboxSettings)).toMatchObject({ batchSize: 100, intervalMs: 1000 });
  });

  it('[6.3.2] a relay without a batch size reads it from the settings at every round', async () => {
    await clear();
    await countries.update('TR', { region: { id: 'asia' } });
    await countries.update('TR', { region: { id: 'europe' } });
    settings.$testSet(OutboxSettings, { batchSize: 1 });
    const relay = new OutboxRelay({ broker });
    expect(await relay.runOnce()).toBe(1);
    settings.$testSet(OutboxSettings, { batchSize: 10 });
    expect(await relay.runOnce()).toBe(1);
    expect(await relay.runOnce()).toBe(0);
  });
});
