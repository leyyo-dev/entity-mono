import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  auditSignal,
  Field,
  hub,
  hubSigning,
  settings,
  testResets,
  config,
  type AuditSignalEvent,
} from '@leyyo/core';
import { MemoryHub } from '@leyyo/common-testing';
import { testMatch, testTool } from '@leyyo/core/testing';
import { recordStores } from '@leyyo/record';
import type { Repo } from '@leyyo/entity';
import {
  Entity,
  entityContext,
  lookupSources,
  RecordHeldError,
  recordHolds,
  RecordHoldSettings,
  RecordHoldsUnknownError,
  RecordNotFoundError,
  Relation,
  repositories,
} from '@leyyo/entity';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { repoOf } from '@leyyo/entity/testing';

const ORDER = 'test.hold.Order';
const NOTE = 'test.hold.Note';
const PART = 'test.hold.Part';

@Entity(ORDER, { isolation: ['tenant'] })
class Order {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  status?: string;
}

/** Belongs to its order and goes with it; it has a trash. */
@Entity(NOTE, { isolation: ['tenant'] })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Order, { onDelete: 'cascade', mode: 'historical' })
  order!: { id: string };
}

/** Has no trash: a delete is for good. */
@Entity(PART, { isolation: ['tenant'], softDelete: false })
class Part {
  @Field('leyyo.core.PlainText')
  id!: string;
}

let tenant = 't1';
let orders: Repo;
let notes: Repo;
let parts: Repo;

/** Everything marked deleted so far has waited long enough. */
const purge = (repo: Repo): Promise<number> => repo.purgeTrash(new Date(Date.now() + 60_000));

async function open(
  state: readonly unknown[] = [],
  values: Record<string, string> = {},
): Promise<MemoryHub> {
  config.load({ sources: [testTool.source(values)] });
  settings.$testSet(RecordHoldSettings, { canHoldFromHub: true });
  const central = MemoryHub.create();
  central.answer('hold.list', () => ({ holds: state }));
  hub.use(central.transport());
  await hub.start();
  return central;
}

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ isolation: { tenant: () => tenant } });
  orders = repoOf(Order, { collection: 'orders', ids: 'given' });
  notes = repoOf(Note, { collection: 'notes', ids: 'given' });
  parts = repoOf(Part, { collection: 'parts', ids: 'given' });
});

afterEach(async () => {
  vi.useRealTimers();
  tenant = 't1';
  await hub.stop();
  hub.$testReset();
  hubSigning.$testReset();
  auditSignal.$testReset();
  settings.$testReset();
  config.$testReset();
  recordHolds.$testReset();
  // What a test left goes, so the next one counts its own.
  for (const repo of [orders, notes, parts]) {
    await purge(repo);
  }
});

afterAll(() => {
  recordStores.$testReset();
  repositories.$testReset();
  lookupSources.$testReset();
  entityContext.$testReset();
  return testResets.$testRun();
});

describe('holds on records', () => {
  test('[entity-t1259] off by default: nothing is listened to or asked, and a purge removes', async () => {
    const central = MemoryHub.create();
    hub.use(central.transport());
    await hub.start();
    assert.equal(central.consumed.has('hold.changed'), false);
    assert.ok(!central.asked.some((a) => a.channel === 'hold.list'));
    await orders.insert({ id: 'off' });
    await orders.trash('off');
    assert.equal(await purge(orders), 1);
  });

  test('[entity-t1260] a purge leaves a held record until the last case that holds it is released', async () => {
    const central = await open([{ id: 'h1', case: 'suit-1', entity: ORDER, ids: ['a'] }]);
    for (const id of ['a', 'b', 'c']) {
      await orders.insert({ id });
      await orders.trash(id);
    }
    await central.publish('hold.changed', {
      placed: { id: 'h2', case: 'suit-2', entity: ORDER, ids: ['a', 'b'] },
    });
    assert.equal(await purge(orders), 1);
    await central.publish('hold.changed', { released: { case: 'suit-1' } });
    assert.equal(recordHolds.isHeld(ORDER, 'a'), true);
    assert.equal(await purge(orders), 0);
    await central.publish('hold.changed', { released: { hold: 'h2' } });
    testMatch.same(recordHolds.list(ORDER), []);
    assert.equal(await purge(orders), 2);
  });

  test('[entity-t1261] remove refuses a held record with 423 and does not tell the case; one that is not there is not found', async () => {
    const central = await open();
    await orders.insert({ id: 'r1' });
    await central.publish('hold.changed', {
      placed: { id: 'h1', case: 'suit-1', entity: ORDER, ids: ['r1', 'gone'] },
    });
    const e = await testTool.rejectionOf(() => orders.remove('r1'));
    assert.ok(e instanceof RecordHeldError, String(e));
    assert.ok(!JSON.stringify(e.params).includes('suit-1'));
    assert.ok(
      (await testTool.rejectionOf(() => orders.remove('gone'))) instanceof RecordNotFoundError,
    );
    // It may still be changed and marked deleted.
    await orders.update('r1', { status: 'closed' });
    await orders.trash('r1');
    assert.equal(await purge(orders), 0);
    await central.publish('hold.changed', { released: { case: 'suit-1' } });
    await orders.remove('r1');
  });

  test('[entity-t1262] a hold of an isolation, and one of a whole entity, hold every record there', async () => {
    const central = await open([
      { id: 'h1', case: 'suit-1', entity: ORDER, isolation: { tenant: 't2' } },
    ]);
    for (const name of ['t1', 't2']) {
      tenant = name;
      await orders.insert({ id: 'same' });
      await orders.trash('same');
    }
    assert.equal(recordHolds.isHeld(ORDER, 'same', { tenant: 't1' }), false);
    assert.equal(recordHolds.isHeld(ORDER, 'same', { tenant: 't2' }), true);
    // Asked without the isolation, it says held: a hold is never overlooked.
    assert.equal(recordHolds.isHeld(ORDER, 'same'), true);
    assert.equal(await purge(orders), 1);
    await central.publish('hold.changed', { placed: { id: 'h3', case: 'c', entity: NOTE } });
    assert.equal(recordHolds.isHeld(NOTE, 'any', { tenant: 't1' }), true);
  });

  test('[entity-t1263] while the holds are not known nothing is removed for good; a missed one is taken before a purge', async () => {
    const central = await open();
    vi.useFakeTimers({ toFake: ['Date'] });
    await orders.insert({ id: 'm1' });
    await orders.trash('m1');
    // Placed while this pod was cut off: only the list has it.
    central.answer('hold.list', () => ({
      holds: [{ id: 'h1', case: 'suit-1', entity: ORDER, ids: ['m1'] }],
    }));
    vi.setSystemTime(Date.now() + 60_000);
    assert.equal(await purge(orders), 0);
    assert.equal(recordHolds.isHeld(ORDER, 'm1'), true);
    // One nobody can read holds something unknown: the list is not taken, and nothing is purged.
    central.answer('hold.list', () => ({ holds: [{ case: 'suit-1', entity: ORDER, ids: [] }] }));
    vi.setSystemTime(Date.now() + 60_000);
    assert.equal(await purge(orders), 0);
    central.answer('hold.list', () => ({ holds: [] }));
    assert.equal(await purge(orders), 1);
    recordHolds.$testReset();
    await parts.insert({ id: 'p1' });
    const e = await testTool.rejectionOf(() => parts.remove('p1'));
    assert.ok(e instanceof RecordHoldsUnknownError, String(e));
    settings.$testReset();
    await parts.remove('p1');
  });

  test('[entity-t1264] a held child of a removed record is marked deleted instead and purged after the release; the others go', async () => {
    const central = await open();
    await orders.insert({ id: 'o1' });
    for (const id of ['n1', 'n2']) {
      await notes.insert({ id, order: { id: 'o1' } });
    }
    await central.publish('hold.changed', {
      placed: { id: 'h1', case: 'suit-1', entity: NOTE, ids: ['n1'] },
    });
    const isolation = { tenant: 't1' };
    assert.equal(await notes.cascadeOwners('order', 'o1', isolation, 'remove', undefined), 2);
    assert.equal(await notes.find('n1'), undefined);
    assert.equal(await purge(notes), 0);
    await central.publish('hold.changed', { released: { case: 'suit-1' } });
    assert.equal(await purge(notes), 1);
  });

  test('[entity-t1265] a hold must be signed when the hub has a key, and one pod tells the audit trail of each change', async () => {
    const key = 'k'.repeat(32);
    config.load({ sources: [testTool.source({ HUB_SIGNING_KEY: key })] });
    settings.$testSet(RecordHoldSettings, { canHoldFromHub: true });
    const events: AuditSignalEvent[] = [];
    auditSignal.listen({ name: 'test', report: (e) => events.push(e) });
    const central = MemoryHub.create();
    central.answer('hold.list', () =>
      hubSigning.sign('hold.list', { holds: [] }, { current: key }),
    );
    hub.use(central.transport());
    await hub.start();
    const placed = {
      id: 'h1',
      case: 'suit-1',
      entity: ORDER,
      ids: ['a'],
      by: 'u1',
      reason: 'court',
    };
    await central.publish('hold.changed', { placed });
    assert.equal(recordHolds.isHeld(ORDER, 'a'), false);
    const send = async (data: object): Promise<void> => {
      await central.publish(
        'hold.changed',
        await hubSigning.sign('hold.changed', data, { current: key }),
      );
    };
    await send({ placed });
    assert.equal(recordHolds.isHeld(ORDER, 'a'), true);
    // Of an entity that lives elsewhere: its own service tells it.
    await send({ placed: { ...placed, id: 'h2', entity: 'test.hold.Elsewhere' } });
    await send({ released: { case: 'suit-1', by: 'u2' } });
    testMatch.same(events, [
      {
        action: 'record.hold',
        kind: 'hold',
        target: 'suit-1',
        records: [{ entity: ORDER, id: 'a' }],
        user: 'u1',
        reason: 'court',
      },
      { action: 'record.release', kind: 'hold', target: 'suit-1', user: 'u2' },
    ]);
  });
});
