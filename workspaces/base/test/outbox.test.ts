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
  nodeBackgroundWorkHost,
  scheduledRounds,
  ServiceUnavailableError,
  settings,
  type DeveloperError,
} from '@leyyo/core';
import { brokers, type BrokerMessage } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { drainOutbox, repoOf } from '@leyyo/entity/testing';
import { EntityOutbox, type EntityOutboxOptions } from '@leyyo/entity/outbox';
import { outboxes, outboxTargets, type Outbox } from '@leyyo/outbox';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entities,
  entityContext,
  ENTITY_TOPICS,
  entityNames,
  Enum,
  EVENT_ID_HEADER,
  Relation,
  Repo,
  WorkerSettings,
  repositories,
  type EntityEventData,
  type OutboxEvent,
  EntityLoopHost,
  entityLoops,
  EntityLookupListener,
  EntitySearchFeeder,
  EntityTextListener,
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

let relays = 0;

/**
 * An outbox of `@leyyo/outbox` on the outbox collection of the repositories, with a name of its
 * own, so the relays of one test claim from the same collection as before.
 */
function relayOf(options: EntityOutboxOptions): Outbox {
  return EntityOutbox.create(`test-${String(++relays)}`)
    .configure(options)
    .attach();
}

async function clear(): Promise<void> {
  const col = recordStores.get().collection('outbox');
  for (const e of await waiting()) {
    await col.remove(e.id);
  }
}

beforeAll(async () => {
  // A reader of the lifecycle events, as an application attaches one: without it no write
  // leaves one (prd.11).
  entities.hook({ lifecycle: {} });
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
  entities.$testReset();
  outboxes.$testReset();
  outboxTargets.$testReset();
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
    const relay = relayOf({ broker: 'main' });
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

    // A round takes the due events of a record in order, up to its batch: the brand's two and the
    // country's first, then the country's second.
    const relay = relayOf({ broker, batchSize: 3 });
    assert.equal(await relay.runOnce(), 3);
    assert.equal(await relay.runOnce(), 1);
    assert.equal(await relay.runOnce(), 0);
    await broker.drain();

    testMatch.same(
      received.map((m) => [m.data.id, m.topic]),
      [
        [brand['id'], 'test.outbox.brand.record-trashed'],
        [brand['id'], 'test.outbox.brand.record-recovered'],
        ['TR', 'test.outbox.country.record-updated'],
        ['TR', 'test.outbox.country.ref-changed'],
      ],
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
    EntityOutbox.create().configure({ broker: 'main' }).attach(); // OutboxHost starts its relay
    // leyyo-sample-end
    assert.equal(await outboxes.get('main').runOnce(), 1);
    await broker.drain();
    testMatch.same(
      received.map((m) => [m.topic, m.key, m.data.id]),
      [['velo.orders.order.record-created', orders.urn(order), 'order-000001']],
    );
    testMatch.same(await waiting(), []);
  });
});

describe('settings', () => {
  test('[entity-t215] the worker has its batch settings in code', () => {
    testMatch.like(settings.get(WorkerSettings), { batchSize: 500, pauseMs: 0 });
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
    const relay = relayOf({ handlers: [handler('a'), handler('b')] });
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
    const relay = relayOf({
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
    // Both in one round, in order: the record-updated, then the ref-changed of the same record.
    assert.equal(await relay.runOnce(), 2);
    testMatch.same(await waiting(), []);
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
    const relay = relayOf({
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

  test('[entity-t221] after maxAttempts the event is parked and logged, and holds the later ones of its record', async () => {
    await clear();
    const brand = await brands.insert({ name: 'Doomed', country: { id: 'TR' } });
    const id = brand['id'] as string;
    await clear();
    const trashId = await brands.trash(id);
    await brands.recover(trashId);
    const got: string[] = [];
    const relay = relayOf({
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
    assert.equal(await relay.runOnce(), 0);
    // Parked (the rule of @leyyo/outbox): its record waits until an operator sends it again.
    testMatch.same(got, []);
    const [parked] = await waiting();
    testMatch.like(parked, { attempts: 2, failure: 'TypeError' });
    assert.equal(typeof parked?.parkedAt, 'string');
    testMatch.same(errors, ['an outbox message failed too often and is parked']);
    // Parked: never sent again.
    assert.equal(await relay.runOnce(), 0);
    assert.equal((await waiting()).length, 2);
  });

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
    const relays = [relayOf({ handlers: [handler] }), relayOf({ handlers: [handler] })];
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
    const relay = relayOf({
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
    await drainOutbox(relay);
    testMatch.same(got, [1, 2]);
    testMatch.same(await waiting(), []);
  });

  test('[entity-t225] a failed event gives its claim back, so any relay tries it again', async () => {
    await clear();
    const brand = await brands.insert({ name: 'Released', country: { id: 'TR' } });
    await clear();
    await brands.trash(brand['id'] as string);
    const failing = relayOf({
      handlers: [{ handle: () => Promise.reject(new TypeError('poison')) }],
      retryMs: 0,
    });
    assert.equal(await failing.runOnce(), 0);
    const [left] = await waiting();
    testMatch.like(left, { attempts: 1, failure: 'TypeError' });
    assert.equal(left?.claimedBy, undefined);
    assert.equal(left?.claimedUntil, undefined);
    const other = relayOf({ handlers: [{ handle: () => Promise.resolve() }] });
    assert.equal(await other.runOnce(), 1);
    testMatch.same(await waiting(), []);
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
      tick: () => Promise.resolve(),
    });
    const worker = entityLoops.add(loop('worker'));
    entityLoops.add(worker);
    const host = new EntityLoopHost();
    await host.start();
    assert.equal(entityLoops.isStarted, true);
    // Added after the start: started at once.
    entityLoops.add(loop('late'));
    await vi.waitFor(() => {
      assert.ok(events.includes('start late'));
    });
    await host.stop();
    testMatch.same(events, ['start worker', 'start late', 'stop late', 'stop worker']);
    assert.equal(entityLoops.isStarted, false);
    testMatch.same(entityLoops.loops.length, 2);
    entityLoops.$testReset();
  });

  test('[entity-t647] the host adds the round of the loops to the scheduled entry point of core; a tick runs every loop, a failed one is logged', async () => {
    entityLoops.$testReset();
    const deadlines: (Date | undefined)[] = [];
    const idle = { start: () => undefined, stop: () => Promise.resolve() };
    entityLoops.add({
      ...idle,
      tick: () => Promise.reject(new ServiceUnavailableError('broker down')),
    });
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
      tick: () => Promise.resolve(),
    });
    entityLoops.add({
      start: () => undefined,
      stop: () => Promise.reject(new ServiceUnavailableError('broker down')),
      tick: () => Promise.resolve(),
    });
    const lines = logger.$testCapture();
    await entityLoops.startAll();
    await entityLoops.stopAll();
    testMatch.same(stopped, ['first']);
    assert.ok(lines.some((l) => l.message === 'an entity loop failed to stop'));
    entityLoops.$testReset();
    logger.$testReset();
  });

  test('[entity-t1008] the loops are tick-only under the isolate host alone; the listeners of events have a tick with nothing to do', async () => {
    entityLoops.$testReset();
    assert.equal(entityLoops.isTickOnly, false);
    backgroundWork.use(isolateBackgroundWorkHost);
    try {
      assert.equal(entityLoops.isTickOnly, true);
    } finally {
      backgroundWork.use(nodeBackgroundWorkHost);
    }
    assert.equal(entityLoops.isTickOnly, false);
    const channel = { listenResources: () => Promise.resolve({ stop: () => Promise.resolve() }) };
    // Not started: a tick needs no topic and starts nothing.
    const feeder = entityLoops.add(new EntitySearchFeeder());
    const listener = entityLoops.add(new EntityLookupListener());
    entityLoops.add(new EntityTextListener({ channel }));
    const lines = logger.$testCapture();
    try {
      await entityLoops.tick(new Date(Date.now() + 60_000));
      testMatch.same(feeder.topics, []);
      testMatch.same(listener.topics, []);
      assert.ok(!lines.some((l) => l.message === 'an entity loop failed its tick'));
    } finally {
      entityLoops.$testReset();
      logger.$testReset();
    }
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
    // The relay publishes them like the record's own events, in the order of each record.
    const relay = relayOf({ broker });
    await drainOutbox(relay);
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
    const relay = relayOf({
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
    await drainOutbox(relay);
    testMatch.same(got, expected);
    testMatch.same(await waiting(), []);
  });
});
