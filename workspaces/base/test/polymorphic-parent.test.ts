import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, hub, urnTool } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { brokerHubTopics, brokers } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { cache } from '@leyyo/cache';
import {
  Entity,
  entityContext,
  entityMeta,
  entityNames,
  EntityWorker,
  Filterable,
  InvalidRefError,
  lookupSources,
  Polymorphic,
  polymorphicParents,
  RelationNotFoundError,
  repositories,
  Unique,
  type EntityDocument,
  type Repo,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { openStores } from './stores.ts';
import { drainOutbox, repoOf } from '@leyyo/entity/testing';
import { EntityOutbox } from '@leyyo/entity/outbox';
import type { Outbox } from '@leyyo/outbox';

@Entity('test.parents.Order', { isolation: ['tenant'] })
class Order {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique({ isCode: true })
  number!: string;
}

@Entity('test.parents.Product')
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.parents.Zone', { isolation: ['region'] })
class Zone {
  @Field('leyyo.core.PlainText')
  id!: string;
}

/** A child of any entity the service knows; cascaded with its parent. */
@Entity('test.parents.Comment', { isolation: ['tenant'] })
class Comment {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  text!: string;
  @Field('leyyo.core.PlainText')
  @Polymorphic({ role: 'parent' })
  @Filterable()
  parent!: string;
}

/** A child of products only, kept when its parent goes. */
@Entity('test.parents.Review', { isolation: ['tenant'] })
class Review {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Polymorphic({ role: 'parent', targets: () => [Product], onDelete: 'keep' })
  subject!: string;
}

/** An entity of another service, known by its FQN only. */
const INVOICE = 'test.parents.Invoice';

const repo = (cls: abstract new () => unknown, collection: string, given = true): Repo =>
  repoOf(cls, { collection, cache: 'main', ...(given ? { ids: 'given' as const } : {}) });

let orders: Repo;
let products: Repo;
let comments: Repo;
let reviews: Repo;
let broker: BrokerMemory;
let relay: Outbox;
let worker: EntityWorker;
let closeStores: () => Promise<void>;

async function settle(): Promise<void> {
  await drainOutbox(relay, () => broker.drain());
}

/** The stored record of a comment (trashed ones too), or `undefined` once removed. */
async function stored(id: string): Promise<EntityDocument | undefined> {
  return (await recordStores.get().collection('comments').get(`t1::${id}`))?.value;
}

beforeAll(async () => {
  closeStores = await openStores(
    ['orders', 'products', 'zones', 'comments', 'reviews', 'outbox', 'trashes'],
    'parents',
  );
  broker = BrokerMemory.create().configure({}).attach();
  await broker.connect();
  relay = EntityOutbox.create('relay-1').configure({ broker }).attach();
  hub.useTopics(brokerHubTopics(broker));
  await hub.start();
  entityContext.use({ isolation: { tenant: () => 't1' } });
  orders = repo(Order, 'orders', false);
  products = repo(Product, 'products');
  repo(Zone, 'zones');
  comments = repo(Comment, 'comments');
  reviews = repo(Review, 'reviews');
  worker = new EntityWorker({ purgesTrash: false });
  await worker.start();
}, 60_000);

afterAll(async () => {
  await worker.stop();
  await hub.stop();
  hub.$testReset();
  await closeStores();
  recordStores.$testReset();
  cache.$testReset();
  brokers.$testReset();
  repositories.$testReset();
  lookupSources.$testReset();
  entityContext.$testReset();
});

describe('polymorphic parents', () => {
  test('[entity-t848] a parent is stored as the URN of its record, with the id, and found by one equality', async () => {
    const order = await orders.insert({ number: 'ORD-7' });
    const urn = urnTool.of('test.parents.Order', String(order['id']));
    assert.equal(urn, `test:parents:Order:${String(order['id'])}`);
    // By its code going in, stored with its id; the isolation is not in the URN.
    const first = await comments.insert({
      id: 'c1',
      text: 'Late',
      parent: 'test:parents:Order:ORD-7',
    });
    assert.equal(first['parent'], urn);
    await comments.insert({ id: 'c2', text: 'Where is it?', parent: urn });
    await products.insert({ id: 'p:1' });
    // A colon inside the id is percent-encoded.
    const onProduct = await comments.insert({
      id: 'c3',
      text: 'Nice',
      parent: urnTool.of('test.parents.Product', 'p:1'),
    });
    assert.equal(onProduct['parent'], 'test:parents:Product:p%3A1');
    const found = await comments.list(
      { where: [{ name: 'parent', op: 'eq', values: [urn] }] },
      { isConsistent: true },
    );
    testMatch.same(found.items.map((c) => c['id']).sort(), ['c1', 'c2']);
    const field = entityMeta.of(Comment).fields.get('parent');
    assert.ok(field !== undefined);
    testMatch.same(polymorphicParents.parse(field, onProduct['parent']), {
      entity: 'test.parents.Product',
      id: 'p:1',
    });
    // A view keeps the URN.
    const [view] = await comments.views([first]);
    assert.equal(view?.['parent'], urn);
  });

  test('[entity-t849] a parent names a target entity of its isolation or a global one, with one part', async () => {
    const order = await orders.insert({ number: 'ORD-8' });
    const urn = urnTool.of('test.parents.Order', String(order['id']));
    const bad = [
      'test:parents:Nope:1',
      `${urn}:extra`,
      'test:parents:Order',
      'test:parents:Zone:z1',
      { entity: 'test.parents.Order', id: order['id'] },
    ];
    for (const parent of bad) {
      await assert.rejects(comments.insert({ id: 'x', text: 'x', parent }), InvalidRefError);
    }
    await assert.rejects(
      comments.insert({ id: 'x', text: 'x', parent: 'test:parents:Order:NOPE' }),
      RelationNotFoundError,
    );
    // A closed list: products only.
    await assert.rejects(reviews.insert({ id: 'r0', subject: urn }), InvalidRefError);
    await products.insert({ id: 'p2' });
    const review = await reviews.insert({ id: 'r1', subject: 'test:parents:Product:p2' });
    assert.equal(review['subject'], 'test:parents:Product:p2');
    // The start refuses what a parent cannot be (a cascade without a trash fails as on a
    // relation; not defined here, since the worker's graph reads every entity of the file).
    const codes = [
      () => Polymorphic({ role: 'parent', onDelete: 'mark' }),
      () => Polymorphic({ role: 'parent', isMany: true }),
      () => Polymorphic({ onDelete: 'cascade' }),
    ].map((f) => testTool.codeOf(f));
    testMatch.same(codes, [
      'leyyo.entity.invalid-polymorphic',
      'leyyo.entity.invalid-polymorphic',
      'leyyo.entity.invalid-polymorphic',
    ]);
    @Entity('test.parents.NotText')
    class NotText {
      @Field('object')
      @Polymorphic({ role: 'parent' })
      parent!: unknown;
    }
    @Entity('test.parents.OtherIsolation', { isolation: ['tenant'] })
    class OtherIsolation {
      @Field('leyyo.core.PlainText')
      @Polymorphic({ role: 'parent', targets: () => [Zone] })
      parent!: string;
    }
    const verified = [NotText, OtherIsolation].map((cls) =>
      testTool.codeOf(() => {
        entityMeta.verify([cls]);
      }),
    );
    testMatch.same(verified, [
      'leyyo.entity.invalid-polymorphic',
      'leyyo.entity.isolation-mismatch',
    ]);
  });

  test('[entity-t850] the children follow the trash, the recover and the remove of their parent; keep leaves them', async () => {
    const order = await orders.insert({ number: 'ORD-9' });
    const urn = urnTool.of('test.parents.Order', String(order['id']));
    await comments.insert({ id: 'c9', text: 'Gone with it', parent: urn });
    await products.insert({ id: 'p9' });
    await comments.insert({ id: 'c10', text: 'Gone with it', parent: 'test:parents:Product:p9' });
    await reviews.insert({ id: 'r9', subject: 'test:parents:Product:p9' });
    const topic = entityNames.eventTopic('test.parents.Order', 'record-trashed');
    assert.ok(worker.topics.includes(topic));
    const trashId = await orders.trash(String(order['id']));
    await settle();
    assert.equal((await stored('c9'))?.['_trashId'], trashId);
    await orders.recover(trashId);
    await settle();
    assert.equal((await stored('c9'))?.['_trashId'], undefined);
    assert.equal((await comments.find('c9'))?.['id'], 'c9');
    // A global parent: its children in every isolation; a review keeps.
    await products.trash('p9');
    await settle();
    assert.notEqual((await stored('c10'))?.['_trashId'], undefined);
    assert.equal((await reviews.find('r9'))?.['id'], 'r9');
    await orders.trash(String(order['id']));
    await settle();
    await orders.purgeTrash(new Date(Date.now() + 1000));
    await settle();
    assert.equal(await stored('c9'), undefined);
  });

  test('[entity-t851] a remote added after the start is a target; its delete events reach the children', async () => {
    const topic = entityNames.eventTopic(INVOICE, 'record-trashed');
    assert.ok(!worker.topics.includes(topic));
    lookupSources.remote(INVOICE, {
      lookupsOf: ({ ids }) => Promise.resolve({ items: ids.map((id) => ({ id, name: id })) }),
      refsOf: ({ ids }) =>
        Promise.resolve({ items: ids.filter((id) => id === 'inv-1').map((id) => ({ id })) }),
    });
    assert.ok(worker.topics.includes(topic));
    const child = await comments.insert({
      id: 'c11',
      text: 'Paid?',
      parent: 'test:parents:Invoice:inv-1',
    });
    assert.equal(child['parent'], 'test:parents:Invoice:inv-1');
    await assert.rejects(
      comments.insert({ id: 'x', text: 'x', parent: 'test:parents:Invoice:inv-2' }),
      RelationNotFoundError,
    );
    await worker.handle(topic, {
      entity: INVOICE,
      id: 'inv-1',
      revision: 2,
      isolation: { tenant: 't1' },
      trashId: 'tr-1',
    });
    assert.equal((await stored('c11'))?.['_trashId'], 'tr-1');
  });
});
