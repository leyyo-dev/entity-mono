import { afterAll, afterEach, beforeAll, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import {
  auditSignal,
  config,
  DeveloperError,
  Dto,
  Field,
  Fqn,
  hub,
  hubSigning,
  Pii,
  settings,
  testResets,
  type AnyClass,
  type AuditSignalEvent,
} from '@leyyo/core';
import { MemoryHub } from '@leyyo/common-testing';
import { testMatch, testTool } from '@leyyo/core/testing';
import { dataProtection, keyRing } from '@leyyo/protect';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import type { Repo } from '@leyyo/entity';
import {
  DataSubject,
  entities,
  Entity,
  entityContext,
  erasure,
  ErasureSettings,
  lookupSources,
  recordHolds,
  RecordHoldSettings,
  Relation,
  repositories,
  Unique,
  type EntityEventData,
  type ErasureReport,
  type ErasureRequest,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';

const PERSON = 'test.erase.Customer';

@Entity(PERSON, { isolation: ['tenant'] })
class Customer {
  @Field('leyyo.core.PlainText')
  @DataSubject({ onErase: 'remove' })
  id!: string;
  @Field('leyyo.core.PlainText')
  @Pii()
  name!: string;
}

/** A DTO with a personal field: the field that holds it is personal too. */
@Fqn('test.erase.Address')
@Dto()
class Address {
  @Field('leyyo.core.PlainText')
  city!: string;
  @Field('leyyo.core.PlainText')
  @Pii()
  street!: string;
}

@Entity('test.erase.Order', { isolation: ['tenant'], mode: 'historical' })
class Order {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object | undefined')
  @Relation(() => Customer)
  @DataSubject({ onErase: 'anonymize', values: { email: 'erased@example.invalid' } })
  customer?: { id: string };
  @Field('leyyo.core.PlainText')
  @Pii()
  @Unique()
  email!: string;
  @Field('leyyo.core.PlainText | null')
  @Pii()
  note!: string | null;
  @Field('test.erase.Address | undefined')
  address?: Address;
  @Field('number')
  total!: number;
}

@Entity('test.erase.Invoice', { isolation: ['tenant'] })
class Invoice {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @DataSubject({ onErase: 'keep', of: PERSON, reason: 'kept for 10 years by law' })
  customerId!: string;
}

/** Holds a personal value and does not say whose. */
@Entity('test.erase.Visit', { isolation: ['tenant'] })
class Visit {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Pii()
  visitor?: string;
}

let tenant = 't1';
let customers: Repo<Customer>;
let orders: Repo<Order>;
let invoices: Repo<Invoice>;

const request: ErasureRequest = { id: 'r1', entity: PERSON, person: 'c1' };

const resultOf = (report: ErasureReport, name: string) => {
  const found = report.results.find((r) => r.entity === `test.erase.${name}`);
  assert.ok(found, `no result of ${name}`);
  return found;
};

async function order(id: string, person: string): Promise<void> {
  await orders.insert({
    id,
    customer: { id: person },
    email: `${id}@example.com`,
    note: 'ring twice',
    address: { city: 'Izmir', street: 'Long street 1' },
    total: 5,
  });
}

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
});

beforeEach(async () => {
  tenant = 't1';
  entityContext.use({ isolation: { tenant: () => tenant } });
  const name = `run${String(Math.random()).slice(2)}`;
  repositories.$testReset();
  customers = repoOf(Customer, { collection: `customers_${name}`, ids: 'given' });
  orders = repoOf(Order, { collection: `orders_${name}`, ids: 'given' });
  invoices = repoOf(Invoice, { collection: `invoices_${name}`, ids: 'given' });
  repoOf(Visit, { collection: `visits_${name}`, ids: 'given' });
  for (const id of ['c1', 'c2']) {
    await customers.insert({ id, name: `Ada ${id}` });
  }
});

afterEach(async () => {
  await hub.stop();
  hub.$testReset();
  hubSigning.$testReset();
  auditSignal.$testReset();
  settings.$testReset();
  config.$testReset();
  recordHolds.$testReset();
  erasure.$testReset();
  entities.$testReset();
});

afterAll(async () => {
  recordStores.$testReset();
  repositories.$testReset();
  lookupSources.$testReset();
  entityContext.$testReset();
  dataProtection.$testReset();
  await testResets.$testRun();
});

describe('the erasure of a person', () => {
  test('[entity-t1267] each entity removes, anonymizes or keeps the records of the person, and the report says so', async () => {
    await order('o1', 'c1');
    await order('o2', 'c2');
    await invoices.insert({ id: 'i1', customerId: 'c1' });
    const report = await erasure.run(request);
    testMatch.like(resultOf(report, 'Customer'), { removed: 1, anonymized: 0, left: [] });
    testMatch.like(resultOf(report, 'Order'), { removed: 0, anonymized: 1, left: [] });
    testMatch.same(resultOf(report, 'Invoice').left, [
      { cause: 'kept', count: 1, reason: 'kept for 10 years by law' },
    ]);
    // Nothing left that a second run could do; the entity nobody looked into is named.
    assert.equal(report.isDone, true);
    testMatch.same(report.unlinked, ['test.erase.Visit']);
    assert.equal(await customers.find('c1'), undefined);
    const erased = await orders.get('o1');
    assert.equal(erased.customer, undefined);
    assert.equal(erased.address, undefined);
    assert.equal(erased.email, 'erased@example.invalid');
    assert.equal(erased.note, null);
    assert.equal(erased.total, 5);
    assert.equal((await orders.get('o2')).email, 'o2@example.com');
    // The next update of an anonymized record is a valid one.
    await orders.update('o1', { total: 6 });
    // The unique value is free again.
    await order('o3', 'c2');
    await orders.update('o3', { email: 'o1@example.com' });
  });

  test('[entity-t1268] a second run finds nothing to do, and a deleted record of the person goes too', async () => {
    await order('o1', 'c1');
    await orders.trash('o1');
    const first = await erasure.run(request);
    testMatch.like(resultOf(first, 'Order'), { removed: 1, anonymized: 0 });
    const second = await erasure.run(request);
    assert.ok(second.results.every((r) => r.removed === 0 && r.anonymized === 0));
    assert.equal(second.isDone, true);
  });

  test('[entity-t1269] only the isolation asked for, else every one', async () => {
    await order('o1', 'c1');
    tenant = 't2';
    await customers.insert({ id: 'c1', name: 'Another' });
    await erasure.run({ ...request, isolation: { tenant: 't1' } });
    assert.notEqual(await customers.find('c1'), undefined);
    // A name the entity does not have never widens the erasure to every isolation.
    const wrong = await erasure.run({ ...request, isolation: { tenat: 't2' } });
    testMatch.same(resultOf(wrong, 'Customer').left, [
      { cause: 'failed', count: 0, reason: 'leyyo.entity.erasure-isolation' },
    ]);
    assert.notEqual(await customers.find('c1'), undefined);
    const report = await erasure.run(request);
    assert.equal(resultOf(report, 'Customer').removed, 1);
  });

  test('[entity-t1270] a held record stays as it is and is named; without the holds nothing is done', async () => {
    await order('o1', 'c1');
    settings.$testSet(RecordHoldSettings, { canHoldFromHub: true });
    const e = await testTool.rejectionOf(() => erasure.run(request));
    assert.equal((e as Error).name, 'RecordHoldsUnknownError');
    const central = MemoryHub.create();
    central.answer('hold.list', () => ({
      holds: [{ id: 'h1', case: 'suit-1', entity: 'test.erase.Order', ids: ['o1'] }],
    }));
    hub.use(central.transport());
    await hub.start();
    const report = await erasure.run(request);
    testMatch.same(resultOf(report, 'Order').left, [{ cause: 'held', count: 1, ids: ['o1'] }]);
    assert.equal(report.isDone, false);
    assert.equal((await orders.get('o1')).email, 'o1@example.com');
    await central.publish('hold.changed', { released: { case: 'suit-1' } });
    assert.equal((await erasure.run(request)).isDone, true);
  });

  test('[entity-t1271] the events of an erasure carry no value and say what they are; those that wait lose theirs', async () => {
    config.load({
      sources: [testTool.source({ PROTECT_MASTER_KEYS: randomBytes(32).toString('base64') })],
    });
    dataProtection.attachMemory();
    await keyRing.refresh();
    entities.hook({ lifecycle: { hasValues: true } });
    await order('o1', 'c1');
    const dataOf = async (): Promise<EntityEventData[]> =>
      (await recordStores.get().collection('leyyo_broker_outbox').find({ where: [] }))
        .map((r) => r.value['data'] as EntityEventData)
        .filter((d) => d.entity === 'test.erase.Order' && d.id === 'o1');
    assert.ok((await dataOf()).some((d) => d.values !== undefined));
    await erasure.run(request);
    const after = await dataOf();
    assert.ok(after.length > 0);
    assert.ok(after.every((d) => d.values === undefined));
    assert.ok(after.some((d) => d.isErasure === true && d.fields?.includes('email')));
  });

  test('[entity-t1272] what is no entity is erased too; one that fails is in the report and stops nothing', async () => {
    const asked: string[] = [];
    erasure.add('sessions', (r) => {
      asked.push(r.person);
      return Promise.resolve({ removed: 2, anonymized: 0, left: [] });
    });
    erasure.add('avatars', () => Promise.reject(new Error('bucket down')));
    assert.throws(() => erasure.add('sessions', () => Promise.reject(new Error('no'))), {
      code: 'leyyo.entity.eraser-taken',
    });
    const report = await erasure.run(request);
    testMatch.same(asked, ['c1']);
    testMatch.like(report.results.slice(0, 2), [
      { entity: 'sessions', removed: 2 },
      { entity: 'avatars', left: [{ cause: 'failed' }] },
    ]);
    assert.equal(resultOf(report, 'Customer').removed, 1);
    assert.equal(report.isDone, false);
  });

  test('[entity-t1273] the hub asks for it when the settings allow, gets the report, and knows the plans', async () => {
    const events: AuditSignalEvent[] = [];
    auditSignal.listen({ name: 'test', report: (e) => events.push(e) });
    const closed = MemoryHub.create();
    hub.use(closed.transport());
    await hub.start();
    assert.equal(closed.consumed.has('erasure.requested'), false);
    const declared = closed.sent.find((s) => s.channel === 'erasure.declared')?.data;
    testMatch.like(declared, {
      canErase: false,
      plans: [
        { entity: PERSON, onErase: 'remove', field: 'id' },
        { entity: 'test.erase.Invoice', onErase: 'keep', reason: 'kept for 10 years by law' },
        { entity: 'test.erase.Order', clears: ['address', 'customer', 'email', 'note'] },
      ],
      unlinked: ['test.erase.Visit'],
    });
    await hub.stop();
    hub.$testReset();
    settings.$testSet(ErasureSettings, { canEraseFromHub: true });
    const central = MemoryHub.create();
    hub.use(central.transport());
    await hub.start();
    assert.equal(central.consumed.get('erasure.requested'), 'shared');
    await central.publish('erasure.requested', { id: 'r0', entity: PERSON });
    await central.publish('erasure.requested', { ...request, service: 'another-service' });
    await central.publish('erasure.requested', { ...request, by: 'u1', reason: 'asked by mail' });
    const reports = central.sent.filter((s) => s.channel === 'erasure.reported');
    assert.equal(reports.length, 1);
    testMatch.like(reports[0]?.data, { id: 'r1', person: 'c1', isDone: true });
    assert.equal(await customers.find('c1'), undefined);
    testMatch.same(events, [
      {
        action: 'person.erase',
        kind: 'delete',
        records: [{ entity: PERSON, id: 'c1' }],
        user: 'u1',
        reason: 'asked by mail',
      },
    ]);
  });

  test('[entity-t1274] a mark that cannot be done is refused with its fix', () => {
    const problemOf = (cls: AnyClass): string => {
      repoOf(cls, { collection: 'wrong', ids: 'given' });
      const e = testTool.errorOf(() => erasure.plans());
      assert.ok(e instanceof DeveloperError, String(e));
      assert.equal(e.code, 'leyyo.entity.data-subject');
      repositories.$testReset();
      return e.message;
    };

    @Entity('test.erase.NoTarget', { isolation: [] })
    class NoTarget {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText | undefined')
      @DataSubject({ onErase: 'anonymize' })
      customerId?: string;
    }
    assert.match(problemOf(NoTarget), /does not say whose id/);

    @Entity('test.erase.Required', { isolation: [] })
    class Required {
      @Field('leyyo.core.PlainText')
      @DataSubject({ onErase: 'anonymize' })
      id!: string;
      @Field('leyyo.core.PlainText')
      @Pii()
      phone!: string;
    }
    assert.match(problemOf(Required), /phone is personal and required/);

    @Entity('test.erase.Ledger', { isolation: [], traits: ['immutable'] })
    class Ledger {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      @DataSubject({ onErase: 'remove', of: PERSON })
      customerId!: string;
    }
    assert.match(problemOf(Ledger), /immutable entity cannot remove/);
    assert.throws(() => DataSubject({ onErase: 'keep' }), { code: 'leyyo.entity.data-subject' });
  });
});
