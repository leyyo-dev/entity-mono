import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { ConflictError, Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { recordStores } from '@leyyo/record';
import {
  Entity,
  entityContext,
  entityMeta,
  entitySchema,
  EntitySourceHost,
  lookupSources,
  Polymorphic,
  polymorphicParents,
  RecordInUseError,
  RecordNotFoundError,
  Relation,
  Repo,
  repositories,
  RevisionConflictError,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { openStores, SETUP_TIMEOUT_MS, useStoreRun } from './stores.ts';

const BIKE = 'test.restrict.Bike';

/** A global record that the records of every tenant name. */
@Entity('test.restrict.Brand', { mode: 'historical' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity(BIKE, { isolation: ['tenant'], mode: 'historical' })
class Bike {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object | undefined')
  @Relation(() => Brand, { onDelete: 'restrict' })
  brand?: { id: string };
  @Field('object | undefined')
  @Relation(() => Bike, { onDelete: 'restrict' })
  twin?: { id: string };
  @Field('leyyo.core.PlainText | undefined')
  status?: string;
}

@Entity('test.restrict.Rental', { isolation: ['tenant'], mode: 'historical' })
class Rental {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Bike, { onDelete: 'restrict' })
  bike!: { id: string };
}

/** A list of refs. */
@Entity('test.restrict.Tour', { isolation: ['tenant'], mode: 'historical' })
class Tour {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object[]')
  @Relation(() => Bike, { isMany: true, onDelete: 'restrict' })
  bikes!: { id: string }[];
}

/** A child that holds its parent back instead of going with it. */
@Entity('test.restrict.Inspection', { isolation: ['tenant'], mode: 'historical' })
class Inspection {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Polymorphic({ role: 'parent', targets: () => [Bike], onDelete: 'restrict' })
  subject!: string;
}

/** Its ids are numbers, and so are the refs of it. */
@Entity('test.restrict.Slot', { mode: 'historical' })
class Slot {
  @Field('number')
  id!: number;
}

@Entity('test.restrict.Booking', { mode: 'historical' })
class Booking {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Slot, { onDelete: 'restrict' })
  slot!: { id: number };
}

/** What runs before a bike is removed, for the test that needs it. */
let onRemove: (() => Promise<void>) | undefined;

function beforeRemove(work: () => Promise<void>): () => void {
  onRemove = work;
  return () => {
    onRemove = undefined;
  };
}

class BikeRepo extends Repo<Bike> {
  constructor() {
    super(Bike, { collection: 'bikes', ids: 'given' });
  }

  protected override async beforeRemove(): Promise<void> {
    await onRemove?.();
  }
}

let tenant = 't1';
let brands: Repo;
let bikes: BikeRepo;
let rentals: Repo;
let tours: Repo;
let inspections: Repo;
let slots: Repo;
let bookings: Repo;
let closeStores: () => Promise<void>;

/** Checks that a delete is refused for the relation given, and that nothing was written. */
async function refused(call: () => Promise<unknown>, owner: string, field: string): Promise<void> {
  const e = await testTool.rejectionOf(call);
  assert.ok(e instanceof RecordInUseError, String(e));
  assert.equal(e.params['owner'], `test.restrict.${owner}`);
  assert.equal(e.params['field'], field);
}

useStoreRun();

beforeAll(async () => {
  closeStores = await openStores(
    [
      'brands',
      'bikes',
      'rentals',
      'tours',
      'inspections',
      'slots',
      'bookings',
      'leyyo_broker_outbox',
    ],
    'restrict',
  );
  entityContext.use({ isolation: { tenant: () => tenant } });
  brands = repoOf(Brand, { collection: 'brands', ids: 'given' });
  bikes = new BikeRepo();
  rentals = repoOf(Rental, { collection: 'rentals', ids: 'given' });
  tours = repoOf(Tour, { collection: 'tours', ids: 'given' });
  inspections = repoOf(Inspection, { collection: 'inspections', ids: 'given' });
  slots = repoOf(Slot, { collection: 'slots', ids: 'counter' });
  bookings = repoOf(Booking, { collection: 'bookings', ids: 'given' });
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  await closeStores();
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  lookupSources.$testReset();
  entityContext.$testReset();
});

describe('onDelete restrict', () => {
  test('[entity-t1231] trash and remove of a record a live one names are refused with 409, and the record stays as it was', async () => {
    await bikes.insert({ id: 'b1' });
    await rentals.insert({ id: 'r1', bike: { id: 'b1' } });
    await refused(() => bikes.trash('b1'), 'Rental', 'bike');
    await refused(() => bikes.remove('b1'), 'Rental', 'bike');
    const e = await testTool.rejectionOf(() => bikes.remove('b1'));
    assert.ok(e instanceof ConflictError);
    // The other record is not named: the caller may not be allowed to see it.
    testMatch.same(
      { ...e.params, $status: undefined },
      { entity: BIKE, id: 'b1', owner: 'test.restrict.Rental', field: 'bike', $status: undefined },
    );
    assert.equal((await bikes.get('b1'))._revision, 1);
  });

  test('[entity-t1232] the delete goes once no live record names it; a trashed one holds nothing back', async () => {
    await bikes.insert({ id: 'b2' });
    await rentals.insert({ id: 'r2', bike: { id: 'b2' } });
    await rentals.trash('r2');
    await bikes.trash('b2');
    assert.equal(await bikes.find('b2'), undefined);

    await bikes.insert({ id: 'b3' });
    await bikes.insert({ id: 'b4' });
    await rentals.insert({ id: 'r3', bike: { id: 'b3' } });
    await rentals.update('r3', { bike: { id: 'b4' } });
    await bikes.remove('b3');
    await refused(() => bikes.remove('b4'), 'Rental', 'bike');
  });

  test('[entity-t1233] a list of refs and a polymorphic parent refuse too; a record that names itself does not', async () => {
    await bikes.insert({ id: 'b5' });
    await bikes.insert({ id: 'b6' });
    await tours.insert({ id: 't1', bikes: [{ id: 'b5' }, { id: 'b6' }] });
    await refused(() => bikes.remove('b6'), 'Tour', 'bikes');
    await tours.update('t1', { bikes: [{ id: 'b5' }] });
    await bikes.remove('b6');

    await bikes.insert({ id: 'b7' });
    await inspections.insert({ id: 'i1', subject: polymorphicParents.urnOf(BIKE, 'b7') });
    await refused(() => bikes.trash('b7'), 'Inspection', 'subject');
    await inspections.remove('i1');
    await bikes.trash('b7');

    await bikes.insert({ id: 'b8' });
    await bikes.update('b8', { twin: { id: 'b8' } });
    await bikes.insert({ id: 'b9', twin: { id: 'b8' } });
    await refused(() => bikes.remove('b8'), 'Bike', 'twin');
    await bikes.remove('b9');
    await bikes.remove('b8');
    testMatch.same(await bikes.getMany(['b6', 'b7', 'b8']), [undefined, undefined, undefined]);
  });

  test('[entity-t1234] a record is held back within its isolation, a global one by every isolation', async () => {
    await brands.insert({ id: 'x1' });
    await bikes.insert({ id: 'same' });
    tenant = 't2';
    await bikes.insert({ id: 'same', brand: { id: 'x1' } });
    await rentals.insert({ id: 'r4', bike: { id: 'same' } });
    tenant = 't1';
    // The rental of t2 names the bike of t2.
    await bikes.remove('same');
    assert.equal(await bikes.find('same'), undefined);
    await refused(() => brands.remove('x1'), 'Bike', 'brand');
  });

  test('[entity-t1235] a missing record is not found and a stale revision a conflict, before the relation is said', async () => {
    assert.ok(
      (await testTool.rejectionOf(() => bikes.remove('none'))) instanceof RecordNotFoundError,
    );
    await bikes.insert({ id: 'b10' });
    await rentals.insert({ id: 'r5', bike: { id: 'b10' } });
    const stale = await testTool.rejectionOf(() => bikes.trash('b10', { revision: 7 }));
    assert.ok(stale instanceof RevisionConflictError);
  });

  test('[entity-t1236] in one transaction the owners go first, then the record; the other order rolls back', async () => {
    await bikes.insert({ id: 'b11' });
    await rentals.insert({ id: 'r6', bike: { id: 'b11' } });
    await refused(
      () =>
        repositories.transaction(async () => {
          await bikes.remove('b11');
          await rentals.remove('r6');
        }),
      'Rental',
      'bike',
    );
    assert.notEqual(await rentals.find('r6'), undefined);
    await repositories.transaction(async () => {
      await rentals.remove('r6');
      await bikes.remove('b11');
    });
    assert.equal(await bikes.find('b11'), undefined);
  });

  test('[entity-t1237] a record whose id is a number is held back by the refs of it', async () => {
    const slot = await slots.insert({});
    await bookings.insert({ id: 'k1', slot: { id: slot['id'] } });
    await refused(() => slots.remove(String(slot['id'])), 'Booking', 'slot');
    await bookings.remove('k1');
    await slots.remove(String(slot['id']));
    assert.equal(await slots.find(String(slot['id'])), undefined);
  });

  test('[entity-t1241] what the check does not hold: a record written between it and the commit names a gone one', async () => {
    await bikes.insert({ id: 'b12' });
    // The hook runs after the check, before the commit.
    const off = beforeRemove(async () => {
      await rentals.insert({ id: 'r7', bike: { id: 'b12' } });
    });
    try {
      await bikes.remove('b12');
    } finally {
      off();
    }
    assert.equal(await bikes.find('b12'), undefined);
    testMatch.same((await rentals.get('r7'))['bike'], { id: 'b12' });
  });

  test('[entity-t1242] the purge and a cascade are the work of the system and are refused for nothing', async () => {
    await bikes.insert({ id: 'b13' });
    await bikes.trash('b13');
    const col = recordStores.get().collection('rentals');
    await rentals.insert({ id: 'r8', bike: { id: 'b1' } });
    const row = await col.get('t1::r8');
    assert.ok(row !== undefined);
    // As the race leaves it: a live rental of a trashed bike.
    await col.upsert('t1::r8', { ...row.value, bike: { id: 'b13' } });
    await refused(() => bikes.remove('b13'), 'Rental', 'bike');
    await bikes.purgeTrash(new Date(Date.now() + 60_000));
    assert.equal(await recordStores.get().collection('bikes').get('t1::b13'), undefined);

    await brands.insert({ id: 'x2' });
    await bikes.insert({ id: 'b14', brand: { id: 'x2' } });
    await rentals.insert({ id: 'r9', bike: { id: 'b14' } });
    assert.equal(await bikes.cascadeOwners('brand', 'x2', {}, 'remove', undefined), 1);
  });

  test('[entity-t1243] a writer that changes the record in its own transaction closes the race: the delete asks again, or the writer is refused', async () => {
    const wins = { delete: 0, writer: 0 };
    for (let round = 0; round < 40; round++) {
      const id = `race-${String(round)}`;
      await bikes.insert({ id, status: 'free' });
      const [removed] = await Promise.allSettled([
        bikes.remove(id),
        repositories.transaction(async () => {
          await bikes.update(id, { status: 'rented' });
          await rentals.insert({ id, bike: { id } });
        }),
      ]);
      const hasBike = await recordStores.get().collection('bikes').exists(`t1::${id}`);
      const hasRental = await recordStores.get().collection('rentals').exists(`t1::${id}`);
      assert.ok(hasBike || !hasRental, `${id}: the rental names a bike that is gone`);
      assert.equal(removed.status === 'fulfilled', !hasBike);
      wins[hasBike ? 'writer' : 'delete']++;
    }
    assert.equal(wins.delete + wins.writer, 40);
  });

  test('[entity-t1238] it writes no delete event for a worker and gets an index on the ref', () => {
    assert.equal(bikes.hasLifecycle('record-trashed'), false);
    assert.equal(bikes.hasLifecycle('record-removed'), false);
    testMatch.same(entityMeta.graph().deleteEdgesTo(Bike), []);
    const indexes = entitySchema
      .plan()
      .filter((c) => c.collection === 'rentals')
      .flatMap((c) => c.indexes.map((i) => i.fields.join(',')));
    assert.ok(indexes.includes('bike.id'), indexes.join(' | '));
  });
});

describe('restrict declared', () => {
  test('[entity-t1239] an immutable entity may restrict: nothing of its own records changes', () => {
    @Entity('test.restrict.Ledger', { traits: ['immutable'], mode: 'historical' })
    class Ledger {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object')
      @Relation(() => Brand, { onDelete: 'restrict' })
      brand!: { id: string };
    }
    assert.doesNotThrow(() => {
      entityMeta.verify([Ledger]);
    });
  });

  test('[entity-t1240] a target another service owns fails the start: its deletes never ask this service', async () => {
    @Entity('test.restrict.Invoice')
    class Invoice {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    @Entity('test.restrict.Payment', { mode: 'historical' })
    class Payment {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object')
      @Relation(() => Invoice, { onDelete: 'restrict' })
      invoice!: { id: string };
    }
    const none = (): Promise<{ items: never[] }> => Promise.resolve({ items: [] });
    const start = (): Promise<unknown> => testTool.lifecycle([EntitySourceHost]).start();
    // The relations of this file name records of this service.
    assert.equal(await testTool.rejectionOf(start), undefined);
    lookupSources.remote(Invoice, { refsOf: none, lookupsOf: none });
    repoOf(Payment, { collection: 'bookings', ids: 'given' });
    testMatch.like(await testTool.rejectionOf(start), {
      code: 'leyyo.entity.restrict-not-local',
      params: { field: 'invoice', target: 'test.restrict.Invoice' },
    });
  });
});
