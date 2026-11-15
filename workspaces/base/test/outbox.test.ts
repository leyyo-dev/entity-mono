import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Field, Logger, ServiceUnavailableError, settings } from '@leyyo/core';
import { brokers, type BrokerMessage } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { MemoryEntityStore } from '@leyyo/entity/testing';
import {
  Entity,
  entityContext,
  ENTITY_TOPICS,
  entityNames,
  Enum,
  OutboxRelay,
  OutboxSettings,
  Relation,
  Repo,
  WorkerSettings,
  repositories,
  type EntityEventData,
  type OutboxEvent,
  entityStores,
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
let broker: BrokerMemory;

/** The events waiting in the outbox, oldest first. */
async function waiting(): Promise<OutboxEvent[]> {
  const records = await entityStores
    .get()
    .collection('outbox')
    .find({ orderBy: [{ path: 'createdAt', direction: 'asc' }], isConsistent: true });
  return records.map((r) => r.value as unknown as OutboxEvent);
}

async function clear(): Promise<void> {
  const col = entityStores.get().collection('outbox');
  for (const e of await waiting()) {
    await col.remove(e.id);
  }
}

beforeAll(async () => {
  await MemoryEntityStore.create().attach().connect();
  await CacheMemory.create().configure({ prefix: 'outbox' }).attach().connect();
  broker = BrokerMemory.create().configure({}).attach();
  await broker.connect();
  entityContext.use({ user: () => 'u-1', isolation: { tenant: () => 't1' } });
  countries = new CountryRepo();
  brands = new BrandRepo();
  new ProductRepo();
  await countries.insert({ id: 'TR', name: 'Türkiye', region: { id: 'europe' } });
});

afterAll(() => {
  entityStores.$testReset();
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
      topic: 'test.outbox.country.portion-changed',
      key: countries.urn(country),
      dataVersion: 1,
      data: {
        entity: 'test.outbox.Country',
        id: 'TR',
        revision: country['_revision'],
        fields: ['region'],
      },
    });
    // A global entity's record is named without an isolation.
    expect(events[0]?.data).not.toHaveProperty('isolation');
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
    // Each on a topic of its entity, `entityNames.eventTopic(fqn, event)`.
    expect(events.map((e) => e.topic)).toEqual([
      entityNames.eventTopic('test.outbox.Brand', 'record-trashed'),
      entityNames.eventTopic('test.outbox.Brand', 'record-recovered'),
    ]);
    expect(events[0]?.topic).toBe('test.outbox.brand.record-trashed');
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
      topics: [
        ...Object.values(ENTITY_TOPICS),
        'test.outbox.country.portion-changed',
        'test.outbox.brand.record-trashed',
        'test.outbox.brand.record-recovered',
      ],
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

describe('[6.4] relay without a broker', () => {
  it('[6.4.1] hands the events to the handlers in order and empties the outbox', async () => {
    await clear();
    const got: string[] = [];
    const handler = (name: string) => ({
      handle: (topic: string) => {
        got.push(`${name} ${topic}`);
        return Promise.resolve();
      },
    });
    const brand = await brands.insert({ name: 'Bolt', country: { id: 'TR' } });
    await brands.trash(brand['id'] as string);
    const relay = new OutboxRelay({ handlers: [handler('a'), handler('b')] });
    expect(await relay.runOnce()).toBe(1);
    expect(got).toEqual([
      'a test.outbox.brand.record-trashed',
      'b test.outbox.brand.record-trashed',
    ]);
    expect(await waiting()).toEqual([]);
  });

  it('[6.4.2] an event a handler rejects stays in the outbox for the next round', async () => {
    await clear();
    let isDown = true;
    const relay = new OutboxRelay({
      handlers: [
        {
          handle: () =>
            isDown ? Promise.reject(new ServiceUnavailableError()) : Promise.resolve(),
        },
      ],
    });
    await countries.update('TR', { region: { id: 'asia' } });
    // Unavailable: the round stops and the event counts no attempt.
    await expect(relay.runOnce()).rejects.toThrow(ServiceUnavailableError);
    expect((await waiting())[0]?.attempts).toBeUndefined();
    expect(await waiting()).toHaveLength(1);
    isDown = false;
    expect(await relay.runOnce()).toBe(1);
    expect(await waiting()).toEqual([]);
  });

  it('[6.4.3] a relay sends to a broker or to handlers, one of them', () => {
    let code: string | undefined;
    try {
      new OutboxRelay({ broker, handlers: [] });
    } catch (e) {
      code = (e as { code?: string }).code;
    }
    expect(code).toBe('leyyo.entity.outbox.invalid-target');
  });

  it('[6.4.4] an event that fails waits and counts; the others flow, the later ones of its record wait', async () => {
    await clear();
    const brand = await brands.insert({ name: 'Poison', country: { id: 'TR' } });
    const poisonId = brand['id'] as string;
    const poisonTrash = await brands.trash(poisonId);
    const other = await brands.insert({ name: 'Fine', country: { id: 'TR' } });
    await brands.trash(other['id'] as string);
    // A second event of the failing record, after it.
    await brands.recover(poisonTrash);
    const got: string[] = [];
    const relay = new OutboxRelay({
      handlers: [
        {
          handle: (topic, data) => {
            const { id } = data as EntityEventData;
            if (id === poisonId && topic.endsWith('record-trashed')) {
              return Promise.reject(new TypeError('poison'));
            }
            got.push(`${id} ${topic}`);
            return Promise.resolve();
          },
        },
      ],
      retryMs: 60_000,
    });
    expect(await relay.runOnce()).toBe(1);
    expect(got).toEqual([`${String(other['id'])} test.outbox.brand.record-trashed`]);
    const left = await waiting();
    expect(left.map((e) => [e.topic, e.attempts, e.failure])).toEqual([
      ['test.outbox.brand.record-trashed', 1, 'TypeError'],
      ['test.outbox.brand.record-recovered', undefined, undefined],
    ]);
    expect(Date.parse(left[0]?.retryAt ?? '')).toBeGreaterThan(Date.now() + 50_000);
    // Not due yet: nothing of the record goes, nothing else is waiting.
    expect(await relay.runOnce()).toBe(0);
    expect(got).toHaveLength(1);
  });

  it('[6.4.5] after maxAttempts the event is parked and logged, and its record goes on', async () => {
    await clear();
    const brand = await brands.insert({ name: 'Doomed', country: { id: 'TR' } });
    const id = brand['id'] as string;
    const trashId = await brands.trash(id);
    await brands.recover(trashId);
    const got: string[] = [];
    const relay = new OutboxRelay({
      handlers: [
        {
          handle: (topic) => {
            if (topic.endsWith('record-trashed')) {
              return Promise.reject(new TypeError('poison'));
            }
            got.push(topic);
            return Promise.resolve();
          },
        },
      ],
      maxAttempts: 2,
      retryMs: 0,
    });
    const errors: string[] = [];
    // `error` is a getter of the logger that gives the writer of the level.
    vi.spyOn(
      Logger.prototype as unknown as { readonly error: unknown },
      'error',
      'get',
    ).mockReturnValue((message: string) => {
      errors.push(message);
    });
    expect(await relay.runOnce()).toBe(0);
    expect(await relay.runOnce()).toBe(1);
    expect(got).toEqual(['test.outbox.brand.record-recovered']);
    const [parked] = await waiting();
    expect(parked).toMatchObject({ attempts: 2, failure: 'TypeError' });
    expect(typeof parked?.parkedAt).toBe('string');
    expect(errors).toEqual(['an outbox event failed too often and is parked']);
    // Parked: never sent again.
    expect(await relay.runOnce()).toBe(0);
    expect(await waiting()).toHaveLength(1);
  });

  it('[6.4.6] with more failed records than it holds, a round sends no event that may pass a failed one', async () => {
    await clear();
    const col = entityStores.get().collection('outbox');
    const now = Date.now();
    const later = new Date(now + 600_000).toISOString();
    const event = (id: string, key: string, at: number, failed: boolean): OutboxEvent => ({
      id,
      topic: 'test.outbox.brand.record-trashed',
      key,
      data: { entity: 'test.outbox.Brand', id: key, revision: failed ? 1 : 2 },
      dataVersion: 1,
      createdAt: new Date(at).toISOString(),
      ...(failed ? { attempts: 1, failure: 'TypeError', retryAt: later } : {}),
    });
    // 1001 records, each with a failed event that waits and a later one behind it.
    for (let i = 0; i <= 1000; i++) {
      const key = `urn:held:${String(i)}`;
      const failed = event(`held-${String(i)}`, key, now - 2000, true);
      const next = event(`next-${String(i)}`, key, now - 1000, false);
      await col.insert(failed.id, failed as unknown as Record<string, unknown>);
      await col.insert(next.id, next as unknown as Record<string, unknown>);
    }
    const got: string[] = [];
    const relay = new OutboxRelay({
      handlers: [
        {
          handle: (_topic, data) => {
            got.push((data as EntityEventData).id);
            return Promise.resolve();
          },
        },
      ],
    });
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await relay.runOnce()).toBe(0);
    expect(got).toEqual([]);
    expect(warned.mock.calls.map((c) => String(c[0])).join('')).toContain('held');
    await clear();
  }, 60_000);
});
