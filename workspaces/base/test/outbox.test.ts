import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  asl,
  backgroundWork,
  Field,
  isolateBackgroundWorkHost,
  Logger,
  logger,
  scheduledRounds,
  ServiceUnavailableError,
  settings,
  type DeveloperError,
} from '@leyyo/core';
import { brokers, type BrokerMessage } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  ENTITY_TOPICS,
  entityNames,
  Enum,
  EVENT_ID_HEADER,
  OutboxRelay,
  OutboxSettings,
  Relation,
  Repo,
  WorkerSettings,
  repositories,
  type EntityEventData,
  type OutboxEvent,
  EntityLoopHost,
  entityLoops,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';

// leyyo-define:literal
const RegionItems = ['europe', 'asia'] as const;

@Entity('test.outbox.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('object')
  @Enum(RegionItems, { inRef: true })
  region!: { id: string };
}

@Entity('test.outbox.Brand', { isolation: ['tenant'], mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('object')
  @Relation(() => Country, { inRef: true })
  country!: { id: string };
}

@Entity('test.outbox.Product', { isolation: ['tenant'], mode: 'current' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Brand, { onDelete: 'mark' })
  brand!: { id: string };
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

/** The events waiting in the outbox, oldest first, in the order of the relay. */
async function waiting(): Promise<OutboxEvent[]> {
  const records = await recordStores
    .get()
    .collection('outbox')
    .find({
      orderBy: [
        { path: 'createdAt', direction: 'asc' },
        { path: 'revision', direction: 'asc' },
        { path: 'seq', direction: 'asc' },
      ],
      isConsistent: true,
    });
  return records.map((r) => r.value as unknown as OutboxEvent);
}

async function clear(): Promise<void> {
  const col = recordStores.get().collection('outbox');
  for (const e of await waiting()) {
    await col.remove(e.id);
  }
}

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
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
  recordStores.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  settings.$testReset();
});

describe('writes', () => {
  test('[entity-t591] the relay sends an event with the correlation id of the write that made it and its id', async () => {
    @Entity('velo.orders.Invoice', { mode: 'current' })
    class Invoice {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    const invoices = repoOf(Invoice, { collection: 'invoices', ids: 'given' });
    await clear();
    entityLoops.$testReset();
    const received: BrokerMessage<EntityEventData>[] = [];
    await broker.subscribe<EntityEventData>({
      topics: ['velo.orders.invoice.record-created'],
      purpose: 'outbox-correlation',
      fromBeginning: true,
      handler: (m) => {
        received.push(m);
        return Promise.resolve();
      },
    });
    await asl.$test({}, async () => {
      asl.setCorrelationId('req-42');
      await invoices.insert({ id: 'invoice-1' });
    });
    const [event] = await waiting();
    entityLoops.add(new OutboxRelay({ broker: brokers.get('main') }));
    const [relay] = entityLoops.loops;
    assert.ok(relay instanceof OutboxRelay);
    assert.equal(await relay.runOnce(), 1);
    await broker.drain();
    testMatch.like(received[0]?.headers, {
      'correlation-id': 'req-42',
      [EVENT_ID_HEADER]: (event as { id: string }).id,
    });
  });

  test('[entity-t209] a change of a followed ref field writes an event with its record', async () => {
    await clear();
    const country = await countries.update('TR', { region: { id: 'asia' } });
    const events = await waiting();
    // The record's lifecycle event first, then the ref event.
    testMatch.same(
      events.map((e) => e.topic),
      ['test.outbox.country.record-updated', 'test.outbox.country.ref-changed'],
    );
    testMatch.like(events[1], {
      topic: 'test.outbox.country.ref-changed',
      key: countries.urn(country),
      dataVersion: 1,
      data: {
        entity: 'test.outbox.Country',
        id: 'TR',
        revision: country._revision,
        fields: ['region'],
      },
    });
    // A global entity's record is named without an isolation.
    assert.ok(!('isolation' in (events[1]?.data ?? {})));
  });

  test('[entity-t210] a change outside the ref writes only the record-updated of its record', async () => {
    await clear();
    await countries.update('TR', { name: 'Turkey' });
    const events = await waiting();
    testMatch.same(
      events.map((e) => [e.topic, (e.data as EntityEventData).fields]),
      [['test.outbox.country.record-updated', ['name']]],
    );
  });

  test('[entity-t211] insert, trash and recover write their lifecycle events', async () => {
    await clear();
    const brand = await brands.insert({ name: 'Acme', country: { id: 'TR' } });
    testMatch.same(
      (await waiting()).map((e) => e.topic),
      ['test.outbox.brand.record-created'],
    );
    await clear();
    const trashId = await brands.trash(brand['id'] as string);
    await brands.recover(trashId);
    const events = await waiting();
    // Each on a topic of its entity, `entityNames.eventTopic(fqn, event)`.
    testMatch.same(
      events.map((e) => e.topic),
      [
        entityNames.eventTopic('test.outbox.Brand', 'record-trashed'),
        entityNames.eventTopic('test.outbox.Brand', 'record-recovered'),
      ],
    );
    assert.equal(events[0]?.topic, 'test.outbox.brand.record-trashed');
    testMatch.same(
      events.map((e) => (e.data as EntityEventData).trashId),
      [trashId, trashId],
    );
    testMatch.same((events[0].data as EntityEventData | undefined)?.isolation, { tenant: 't1' });
  });

  test('[entity-t212] a delete nobody marks or cascades writes its record-trashed all the same', async () => {
    await countries.insert({ id: 'DE', name: 'Germany', region: { id: 'europe' } });
    await clear();
    await countries.trash('DE');
    testMatch.same(
      (await waiting()).map((e) => e.topic),
      ['test.outbox.country.record-trashed'],
    );
    await clear();
  });
});

describe('relay', () => {
  test('[entity-t213] publishes the events in order, keyed by URN, and empties the outbox', async () => {
    await clear();
    const received: BrokerMessage<EntityEventData>[] = [];
    await broker.subscribe<EntityEventData>({
      topics: [
        ...Object.values(ENTITY_TOPICS),
        'test.outbox.country.ref-changed',
        'test.outbox.country.record-updated',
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
    await clear();
    const trashId = await brands.trash(brand['id'] as string);
    await brands.recover(trashId);
    await countries.update('TR', { region: { id: 'europe' } });

    const relay = new OutboxRelay({ broker, batchSize: 3 });
    assert.equal(await relay.runOnce(), 3);
    assert.equal(await relay.runOnce(), 1);
    assert.equal(await relay.runOnce(), 0);
    await broker.drain();

    testMatch.same(
      received.map((m) => m.data.id),
      [brand['id'], brand['id'], 'TR', 'TR'],
    );
    assert.equal(received[0]?.key, brands.urn(brand));
    testMatch.same(await waiting(), []);
  });

  test('[entity-t214] an insert writes its record-created with the record; the relay of the loops publishes it (site card outbox)', async () => {
    @Entity('velo.orders.Order', { mode: 'current' })
    class Order {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      status!: string;
    }
    const orders = repoOf(Order, { collection: 'orders', ids: 'given' });
    const order = { id: 'order-000001', status: 'placed' };
    await clear();
    entityLoops.$testReset();
    const received: BrokerMessage<EntityEventData>[] = [];
    await broker.subscribe<EntityEventData>({
      topics: ['velo.orders.order.record-created'],
      purpose: 'outbox-sample',
      fromBeginning: true,
      handler: (m) => {
        received.push(m);
        return Promise.resolve();
      },
    });
    // leyyo-sample-start: entity#5
    await orders.insert(order); // velo.orders.order.record-created, in the record's transaction
    // leyyo-sample-end
    // The event waits in the outbox with its record; nothing is published yet.
    testMatch.like(await waiting(), [
      {
        topic: 'velo.orders.order.record-created',
        key: orders.urn(order),
        data: { entity: 'velo.orders.Order', id: 'order-000001' },
      },
    ]);
    testMatch.same(received, []);
    // leyyo-sample-start: entity#6
    entityLoops.add(new OutboxRelay({ broker: brokers.get('main') }));
    // leyyo-sample-end
    const [relay] = entityLoops.loops;
    assert.ok(relay instanceof OutboxRelay);
    assert.equal(await relay.runOnce(), 1);
    await broker.drain();
    testMatch.same(
      received.map((m) => [m.topic, m.key, m.data.id]),
      [['velo.orders.order.record-created', orders.urn(order), 'order-000001']],
    );
    testMatch.same(await waiting(), []);
    entityLoops.$testReset();
  });
});

describe('settings', () => {
  test('[entity-t215] the worker and the relay have their batch settings in code', () => {
    testMatch.like(settings.get(WorkerSettings), { batchSize: 500, pauseMs: 0 });
    testMatch.like(settings.get(OutboxSettings), { batchSize: 100, intervalMs: 1000 });
  });

  test('[entity-t216] a relay without a batch size reads it from the settings at every round', async () => {
    await clear();
    await countries.update('TR', { region: { id: 'asia' } });
    await countries.update('TR', { region: { id: 'europe' } });
    // Each update writes its record-updated and its ref-changed.
    settings.$testSet(OutboxSettings, { batchSize: 1 });
    const relay = new OutboxRelay({ broker });
    assert.equal(await relay.runOnce(), 1);
    settings.$testSet(OutboxSettings, { batchSize: 10 });
    assert.equal(await relay.runOnce(), 3);
    assert.equal(await relay.runOnce(), 0);
  });
});

describe('relay without a broker', () => {
  test('[entity-t217] hands the events to the handlers in order and empties the outbox', async () => {
    await clear();
    const got: string[] = [];
    const handler = (name: string) => ({
      handle: (topic: string) => {
        got.push(`${name} ${topic}`);
        return Promise.resolve();
      },
    });
    const brand = await brands.insert({ name: 'Bolt', country: { id: 'TR' } });
    await clear();
    await brands.trash(brand['id'] as string);
    const relay = new OutboxRelay({ handlers: [handler('a'), handler('b')] });
    assert.equal(await relay.runOnce(), 1);
    testMatch.same(got, [
      'a test.outbox.brand.record-trashed',
      'b test.outbox.brand.record-trashed',
    ]);
    testMatch.same(await waiting(), []);
  });

  test('[entity-t218] an event a handler rejects stays in the outbox for the next round', async () => {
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
    await assert.rejects(relay.runOnce(), ServiceUnavailableError);
    assert.equal((await waiting())[0]?.attempts, undefined);
    // Its record-updated and its ref-changed.
    assert.equal((await waiting()).length, 2);
    isDown = false;
    assert.equal(await relay.runOnce(), 2);
    testMatch.same(await waiting(), []);
  });

  test('[entity-t219] a relay sends to a broker or to handlers, one of them', () => {
    let code: string | undefined;
    try {
      new OutboxRelay({ broker, handlers: [] });
    } catch (e) {
      code = (e as { code?: string }).code;
    }
    assert.equal(code, 'leyyo.entity.outbox.invalid-target');
  });

  test('[entity-t220] an event that fails waits and counts; the others flow, the later ones of its record wait', async () => {
    await clear();
    const brand = await brands.insert({ name: 'Poison', country: { id: 'TR' } });
    const poisonId = brand['id'] as string;
    const other = await brands.insert({ name: 'Fine', country: { id: 'TR' } });
    await clear();
    const poisonTrash = await brands.trash(poisonId);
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
    assert.equal(await relay.runOnce(), 1);
    testMatch.same(got, [`${String(other['id'])} test.outbox.brand.record-trashed`]);
    const left = await waiting();
    testMatch.same(
      left.map((e) => [e.topic, e.attempts, e.failure]),
      [
        ['test.outbox.brand.record-trashed', 1, 'TypeError'],
        ['test.outbox.brand.record-recovered', undefined, undefined],
      ],
    );
    assert.ok(Date.parse(left[0]?.retryAt ?? '') > Date.now() + 50_000);
    // Not due yet: nothing of the record goes, nothing else is waiting.
    assert.equal(await relay.runOnce(), 0);
    assert.equal(got.length, 1);
  });

  test('[entity-t221] after maxAttempts the event is parked and logged, and its record goes on', async () => {
    await clear();
    const brand = await brands.insert({ name: 'Doomed', country: { id: 'TR' } });
    const id = brand['id'] as string;
    await clear();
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
    assert.equal(await relay.runOnce(), 0);
    assert.equal(await relay.runOnce(), 1);
    testMatch.same(got, ['test.outbox.brand.record-recovered']);
    const [parked] = await waiting();
    testMatch.like(parked, { attempts: 2, failure: 'TypeError' });
    assert.equal(typeof parked?.parkedAt, 'string');
    testMatch.same(errors, ['an outbox event failed too often and is parked']);
    // Parked: never sent again.
    assert.equal(await relay.runOnce(), 0);
    assert.equal((await waiting()).length, 1);
  });

  test('[entity-t222] with more failed records than it holds, a round sends no event that may pass a failed one', async () => {
    await clear();
    const col = recordStores.get().collection('outbox');
    const now = Date.now();
    const later = new Date(now + 600_000).toISOString();
    const event = (id: string, key: string, at: number, failed: boolean): OutboxEvent => ({
      id,
      topic: 'test.outbox.brand.record-trashed',
      key,
      data: { entity: 'test.outbox.Brand', id: key, revision: failed ? 1 : 2 },
      dataVersion: 1,
      createdAt: new Date(at).toISOString(),
      revision: failed ? 1 : 2,
      seq: 0,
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
    assert.equal(await relay.runOnce(), 0);
    testMatch.same(got, []);
    assert.ok(
      warned.mock.calls
        .map((c) => String(c[0]))
        .join('')
        .includes('held'),
    );
    await clear();
  }, 60_000);

  test('[entity-t223] two relays in the same round send each event once, the events of a record in order', async () => {
    await clear();
    const first = await brands.insert({ name: 'Twin', country: { id: 'TR' } });
    const firstId = first['id'] as string;
    const trashId = await brands.trash(firstId);
    await brands.recover(trashId);
    for (let i = 0; i < 5; i++) {
      const other = await brands.insert({ name: `Twin ${String(i)}`, country: { id: 'TR' } });
      await brands.trash(other['id'] as string);
    }
    const events = (await waiting()).length;
    const got: string[] = [];
    const handler = {
      handle: async (topic: string, data: OutboxEvent['data']) => {
        // A send takes a while, so the rounds of both relays overlap.
        await new Promise((resolve) => setTimeout(resolve, 5));
        got.push(`${(data as EntityEventData).id} ${topic}`);
      },
    };
    const relays = [
      new OutboxRelay({ handlers: [handler] }),
      new OutboxRelay({ handlers: [handler] }),
    ];
    await Promise.all(relays.map((r) => r.runOnce()));
    // A record held for the other relay goes in a later round.
    for (let round = 0; round < 5 && (await waiting()).length > 0; round++) {
      await Promise.all(relays.map((r) => r.runOnce()));
    }
    testMatch.same(await waiting(), []);
    assert.equal(got.length, events);
    assert.equal(new Set(got).size, events);
    testMatch.same(
      got.filter((g) => g.startsWith(`${firstId} `)),
      [
        `${firstId} test.outbox.brand.record-created`,
        `${firstId} test.outbox.brand.record-trashed`,
        `${firstId} test.outbox.brand.record-recovered`,
      ],
    );
  });

  test('[entity-t224] an event another relay claimed waits with the later ones of its record until the claim ends', async () => {
    await clear();
    const col = recordStores.get().collection('outbox');
    const now = Date.now();
    const event = (id: string, at: number, revision: number): OutboxEvent => ({
      id,
      topic: 'test.outbox.brand.record-trashed',
      key: 'urn:claimed:1',
      data: { entity: 'test.outbox.Brand', id: 'claimed', revision },
      dataVersion: 1,
      createdAt: new Date(at).toISOString(),
      revision,
      seq: 0,
    });
    const claimed = {
      ...event('claimed-1', now - 2000, 1),
      claimedBy: 'another-relay',
      claimedUntil: new Date(now + 600_000).toISOString(),
    };
    await col.insert(claimed.id, claimed);
    const next = event('claimed-2', now - 1000, 2);
    await col.insert(next.id, next as unknown as Record<string, unknown>);
    const got: number[] = [];
    const relay = new OutboxRelay({
      handlers: [
        {
          handle: (_topic, data) => {
            got.push((data as EntityEventData).revision);
            return Promise.resolve();
          },
        },
      ],
    });
    assert.equal(await relay.runOnce(), 0);
    testMatch.same(got, []);
    // The other relay died: its claim ends, and this relay sends both, in order.
    await col.patch(claimed.id, { set: { claimedUntil: new Date(now - 1).toISOString() } });
    assert.equal(await relay.runOnce(), 2);
    testMatch.same(got, [1, 2]);
    testMatch.same(await waiting(), []);
  });

  test('[entity-t225] a failed event gives its claim back, so any relay tries it again', async () => {
    await clear();
    const brand = await brands.insert({ name: 'Released', country: { id: 'TR' } });
    await clear();
    await brands.trash(brand['id'] as string);
    const failing = new OutboxRelay({
      handlers: [{ handle: () => Promise.reject(new TypeError('poison')) }],
      retryMs: 0,
    });
    assert.equal(await failing.runOnce(), 0);
    const [left] = await waiting();
    testMatch.like(left, { attempts: 1, failure: 'TypeError' });
    assert.equal(left?.claimedBy, undefined);
    assert.equal(left?.claimedUntil, undefined);
    const other = new OutboxRelay({ handlers: [{ handle: () => Promise.resolve() }] });
    assert.equal(await other.runOnce(), 1);
    testMatch.same(await waiting(), []);
  });
});

describe('order across pods', () => {
  /** An event of `key` at `revision`, written at `at` by the clock of its pod. */
  const skewed = (id: string, key: string, revision: number, at: number): OutboxEvent => ({
    id,
    topic: 'test.outbox.brand.record-updated',
    key,
    data: { entity: 'test.outbox.Brand', id, revision },
    dataVersion: 1,
    createdAt: new Date(at).toISOString(),
    revision,
    seq: 0,
  });
  const collect = (got: string[], batchSize: number): OutboxRelay =>
    new OutboxRelay({
      batchSize,
      handlers: [
        {
          handle: (_topic, data) => {
            got.push((data as EntityEventData).id);
            return Promise.resolve();
          },
        },
      ],
    });

  test('[entity-t592] the revisions of a record go out in order when the pod of the first had a clock ahead', async () => {
    await clear();
    const col = recordStores.get().collection('outbox');
    const now = Date.now();
    // Revision 1 came from a pod 2 seconds ahead: its `createdAt` is after revision 2 and after
    // an event of another record.
    for (const e of [
      skewed('a-1', 'urn:skew:a', 1, now - 1000),
      skewed('a-2', 'urn:skew:a', 2, now - 3000),
      skewed('b-1', 'urn:skew:b', 1, now - 2000),
    ]) {
      await col.insert(e.id, e as unknown as Record<string, unknown>);
    }
    const got: string[] = [];
    const relay = collect(got, 1);
    for (let round = 0; round < 5 && (await waiting()).length > 0; round++) {
      await relay.runOnce();
    }
    testMatch.same(got, ['a-1', 'a-2', 'b-1']);
    testMatch.same(await waiting(), []);
  });

  test('[entity-t593] a lower revision another relay holds keeps the later ones of its record back, not other records', async () => {
    await clear();
    const col = recordStores.get().collection('outbox');
    const now = Date.now();
    const first = {
      ...skewed('c-1', 'urn:skew:c', 1, now - 1000),
      claimedBy: 'another-relay',
      claimedUntil: new Date(now + 600_000).toISOString(),
    };
    for (const e of [
      first,
      skewed('c-2', 'urn:skew:c', 2, now - 3000),
      skewed('d-1', 'urn:skew:d', 1, now - 2000),
    ]) {
      await col.insert(e.id, e as unknown as Record<string, unknown>);
    }
    const got: string[] = [];
    assert.equal(await collect(got, 10).runOnce(), 1);
    testMatch.same(got, ['d-1']);
    testMatch.same(
      (await waiting()).map((e) => e.id),
      ['c-2', 'c-1'],
    );
    await clear();
  });
});

describe('lifecycle', () => {
  test('[entity-t226] the host starts the loops added when ready and stops them in reverse order at the drain', async () => {
    await clear();
    entityLoops.$testReset();
    const events: string[] = [];
    const loop = (name: string) => ({
      start: () => {
        events.push(`start ${name}`);
      },
      stop: () => {
        events.push(`stop ${name}`);
        return Promise.resolve();
      },
    });
    const worker = entityLoops.add(loop('worker'));
    entityLoops.add(worker);
    const brand = await brands.insert({ name: 'Hosted', country: { id: 'TR' } });
    await clear();
    await brands.trash(brand['id'] as string);
    const got: string[] = [];
    const relay = entityLoops.add(
      new OutboxRelay({
        handlers: [
          {
            handle: (topic: string) => {
              got.push(topic);
              return Promise.resolve();
            },
          },
        ],
        intervalMs: 60_000,
      }),
    );
    const host = new EntityLoopHost();
    await host.start();
    assert.equal(entityLoops.isStarted, true);
    await vi.waitFor(() => {
      assert.equal(got.length, 1);
    });
    // Added after the start: started at once.
    entityLoops.add(loop('late'));
    await vi.waitFor(() => {
      assert.ok(events.includes('start late'));
    });
    // The relay waits a minute between rounds; the drain ends the wait at once.
    const started = performance.now();
    await host.stop();
    assert.ok(performance.now() - started < 1_000);
    testMatch.same(events, ['start worker', 'start late', 'stop late', 'stop worker']);
    assert.equal(entityLoops.isStarted, false);
    testMatch.same(entityLoops.loops.length, 3);
    assert.ok(entityLoops.loops.includes(relay));
    entityLoops.$testReset();
  });

  test('[entity-t645] a relay sends at a tick without a loop of its own: batches until one is short, none after the deadline, nothing while its loop runs', async () => {
    await clear();
    entityLoops.$testReset();
    const col = recordStores.get().collection('outbox');
    const now = Date.now();
    const ids = ['k-1', 'k-2', 'k-3', 'k-4', 'k-5'];
    for (const [index, id] of ids.entries()) {
      const event: OutboxEvent = {
        id,
        topic: 'test.outbox.brand.record-updated',
        key: `urn:tick:${id}`,
        data: { entity: 'test.outbox.Brand', id, revision: 1 },
        dataVersion: 1,
        createdAt: new Date(now - 10_000 + index).toISOString(),
        revision: 1,
        seq: 0,
      };
      await col.insert(id, event as unknown as Record<string, unknown>);
    }
    const got: string[] = [];
    const relay = new OutboxRelay({
      batchSize: 2,
      intervalMs: 60_000,
      handlers: [
        {
          handle: (_topic, data) => {
            got.push((data as EntityEventData).id);
            return Promise.resolve();
          },
        },
      ],
    });
    assert.equal(await relay.tick(new Date(Date.now() - 1)), 0);
    testMatch.same(got, []);
    assert.equal(await relay.tick(new Date(Date.now() + 60_000)), 5);
    testMatch.same(got, ids);
    testMatch.same(await waiting(), []);
    relay.start();
    assert.equal(await relay.tick(), 0);
    await relay.stop();
  });

  test('[entity-t751] the wait between two rounds runs on backgroundWork: on an isolate the next round is due at runDue', async () => {
    await clear();
    entityLoops.$testReset();
    backgroundWork.use(isolateBackgroundWorkHost);
    const got: string[] = [];
    const relay = new OutboxRelay({
      intervalMs: 60_000,
      handlers: [
        {
          handle: (_topic, data) => {
            got.push((data as EntityEventData).id);
            return Promise.resolve();
          },
        },
      ],
    });
    try {
      relay.start();
      // The first round found nothing; the relay waits now.
      await testTool.settle(5);
      const event: OutboxEvent = {
        id: 'w-1',
        topic: 'test.outbox.brand.record-updated',
        key: 'urn:wait:w-1',
        data: { entity: 'test.outbox.Brand', id: 'w-1', revision: 1 },
        dataVersion: 1,
        createdAt: new Date(Date.now() - 1_000).toISOString(),
        revision: 1,
        seq: 0,
      };
      await recordStores
        .get()
        .collection('outbox')
        .insert(event.id, event as unknown as Record<string, unknown>);
      await testTool.settle(5);
      // No timer of Node.js runs the wait: only the host of backgroundWork does.
      testMatch.same(got, []);
      await backgroundWork.runDue(new Date(Date.now() + 61_000));
      await testTool.settle(5);
      testMatch.same(got, ['w-1']);
    } finally {
      await relay.stop();
      backgroundWork.$testReset();
      await clear();
    }
  });

  test('[entity-t647] the host adds the round of the loops to the scheduled entry point of core; a tick runs every loop with a tick, a failed one is logged', async () => {
    await clear();
    entityLoops.$testReset();
    const brand = await brands.insert({ name: 'Ticked', country: { id: 'TR' } });
    await clear();
    await brands.trash(brand['id'] as string);
    const got: string[] = [];
    const deadlines: (Date | undefined)[] = [];
    const idle = { start: () => undefined, stop: () => Promise.resolve() };
    entityLoops.add({ ...idle });
    entityLoops.add({
      ...idle,
      tick: () => Promise.reject(new ServiceUnavailableError('broker down')),
    });
    entityLoops.add(
      new OutboxRelay({
        handlers: [
          {
            handle: (topic: string) => {
              got.push(topic);
              return Promise.resolve();
            },
          },
        ],
      }),
    );
    entityLoops.add({
      ...idle,
      tick: (deadline: Date | undefined) => {
        deadlines.push(deadline);
        return Promise.resolve();
      },
    });
    const host = new EntityLoopHost();
    host.schedule();
    host.schedule();
    assert.equal(scheduledRounds.names.filter((n) => n === 'leyyo.entity.loops').length, 1);
    const lines = logger.$testCapture();
    try {
      const deadline = new Date(Date.now() + 60_000);
      const report = await scheduledRounds.run({ deadline });
      assert.equal(report.isOk, true);
      testMatch.same(got, ['test.outbox.brand.record-trashed']);
      testMatch.same(deadlines, [deadline]);
      assert.ok(lines.some((l) => l.message === 'an entity loop failed its tick'));
      // After the deadline no loop is ticked.
      await scheduledRounds.run({ deadline: new Date(Date.now() - 1) });
      assert.equal(deadlines.length, 1);
      host.unschedule();
      assert.ok(!scheduledRounds.names.includes('leyyo.entity.loops'));
    } finally {
      host.unschedule();
      entityLoops.$testReset();
      logger.$testReset();
    }
  });

  test('[entity-t227] a failed stop is logged and the other loops still stop', async () => {
    entityLoops.$testReset();
    const stopped: string[] = [];
    entityLoops.add({
      start: () => undefined,
      stop: () => {
        stopped.push('first');
        return Promise.resolve();
      },
    });
    entityLoops.add({
      start: () => undefined,
      stop: () => Promise.reject(new ServiceUnavailableError('broker down')),
    });
    const lines = logger.$testCapture();
    await entityLoops.startAll();
    await entityLoops.stopAll();
    testMatch.same(stopped, ['first']);
    assert.ok(lines.some((l) => l.message === 'an entity loop failed to stop'));
    entityLoops.$testReset();
    logger.$testReset();
  });
});

describe('events of the caller', () => {
  test('[entity-t228] update and insert write the events of the caller with the record, keyed by its URN', async () => {
    await clear();
    const country = await countries.update(
      'TR',
      { name: 'Türkiye' },
      {
        events: [
          { topic: 'velo.geo.country-renamed', data: { id: 'TR', name: 'Türkiye' } },
          { topic: 'velo.geo.audit-written', data: { by: 'u-1' }, dataVersion: 2 },
        ],
      },
    );
    const inserted = await countries.insert(
      { id: 'NO', name: 'Norway', region: { id: 'europe' } },
      { events: [{ topic: 'velo.geo.country-added', data: { id: 'NO' } }] },
    );
    const events = await waiting();
    // After the lifecycle event of the write, in the same transaction; the order is kept per
    // record (two records written in one millisecond go by revision).
    testMatch.same(
      events.filter((e) => e.key === countries.urn(country)).map((e) => [e.topic, e.seq]),
      [
        ['test.outbox.country.record-updated', 0],
        ['velo.geo.country-renamed', 1],
        ['velo.geo.audit-written', 2],
      ],
    );
    testMatch.same(
      events.filter((e) => e.key === countries.urn(inserted)).map((e) => [e.topic, e.seq]),
      [
        ['test.outbox.country.record-created', 0],
        ['velo.geo.country-added', 1],
      ],
    );
    testMatch.same(
      events
        .filter((e) => e.topic.startsWith('velo.'))
        .sort((a, b) => a.topic.localeCompare(b.topic))
        .map((e) => [e.topic, e.key, e.dataVersion, e.data]),
      [
        ['velo.geo.audit-written', countries.urn(country), 2, { by: 'u-1' }],
        ['velo.geo.country-added', countries.urn(inserted), 1, { id: 'NO' }],
        ['velo.geo.country-renamed', countries.urn(country), 1, { id: 'TR', name: 'Türkiye' }],
      ],
    );
    // The relay publishes them like the record's own events.
    const relay = new OutboxRelay({ broker });
    assert.equal(await relay.runOnce(), 5);
    testMatch.same(await waiting(), []);
    await countries.remove('NO');
  });

  test('[entity-t229] a write that fails writes none of its events', async () => {
    await clear();
    const current = await countries.get('TR');
    await assert.rejects(
      countries.update(
        'TR',
        { name: 'Turkey' },
        {
          revision: Number(current._revision) - 1,
          events: [{ topic: 'velo.geo.country-renamed', data: { id: 'TR' } }],
        },
      ),
      (e: unknown) => e instanceof Error && e.name === 'RevisionConflictError',
    );
    testMatch.same(await waiting(), []);
  });

  test('[entity-t230] a topic a broker refuses is a developer error, and nothing is written', async () => {
    await clear();
    for (const topic of ['leyyo.geo.renamed', 'Geo.Renamed', 'geo', 'velo.geo.renamed.dlq']) {
      const error = await testTool.rejectionOf(
        countries.update('TR', { name: 'X' }, { events: [{ topic, data: {} }] }),
      );
      assert.equal((error as DeveloperError).code, 'leyyo.entity.invalid-event-topic', topic);
    }
    assert.notEqual((await countries.get('TR'))['name'], 'X');
    testMatch.same(await waiting(), []);
  });

  test('[entity-t231] the events of writes in one millisecond go out in the order they were written', async () => {
    await clear();
    const got: [string, unknown][] = [];
    const relay = new OutboxRelay({
      batchSize: 100,
      handlers: [
        {
          handle: (topic, data) => {
            got.push([
              topic,
              topic.startsWith('velo.') ? data : (data as EntityEventData).revision,
            ]);
            return Promise.resolve();
          },
        },
      ],
    });
    // Every event shares one `createdAt`: only the revision and the seq order them.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-19T10:00:00.000Z') });
    const expected: [string, unknown][] = [];
    try {
      for (let write = 0; write < 5; write++) {
        const events = Array.from({ length: 4 }, (_, i) => ({
          topic: `velo.geo.step-${String(i)}`,
          data: { write, step: i },
        }));
        const country = await countries.update('TR', { name: `T${String(write)}` }, { events });
        expected.push(['test.outbox.country.record-updated', country._revision]);
        expected.push(...events.map((e): [string, unknown] => [e.topic, e.data]));
      }
      const stored = await waiting();
      assert.equal(new Set(stored.map((e) => e.createdAt)).size, 1);
      testMatch.same(
        stored.slice(0, 5).map((e) => e.seq),
        [0, 1, 2, 3, 4],
      );
      assert.ok(stored.every((e) => typeof e.revision === 'number'));
    } finally {
      vi.useRealTimers();
    }
    assert.equal(await relay.runOnce(), 25);
    testMatch.same(got, expected);
    testMatch.same(await waiting(), []);
  });
});
