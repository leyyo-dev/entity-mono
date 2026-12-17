import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import type { UnitDimension, WeightUnit } from '@leyyo/entity-types';
import {
  Entity,
  entityContext,
  entityMeta,
  Exchange,
  InvalidUnitError,
  repositories,
  Units,
  unitTable,
  type Repo,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';

@Entity('test.units.Parcel')
class Parcel {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Units('weight')
  weight!: UnitDimension<WeightUnit>;
  @Field('object | undefined')
  @Units('length')
  width?: UnitDimension;
}

let parcels: Repo;

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1' });
  parcels = repoOf(Parcel, { collection: 'parcels' });
});

afterAll(() => {
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('quantities in units', () => {
  test('[entity-t948] a write stores the quantity in every unit of its kind; a change writes them again', async () => {
    const stored = await parcels.insert({
      weight: { unit: { id: 'kg' }, quantity: 2 },
    });
    testMatch.same(stored['weight'], {
      unit: { id: 'kg' },
      quantity: 2,
      values: { mg: 2_000_000, g: 2000, kg: 2, t: 0.002, oz: 70.5479238992, lb: 4.4092452437 },
    });
    const changed = await parcels.update(String(stored['id']), {
      weight: { unit: { id: 'lb' }, quantity: 1 },
      width: { unit: { id: 'in' }, quantity: 12 },
    });
    testMatch.like(changed, {
      weight: { quantity: 1, values: { lb: 1, g: 453.59237, kg: 0.45359237 } },
      width: { values: { in: 12, ft: 1, cm: 30.48, m: 0.3048 } },
    });
  });

  test('[entity-t949] a unit of another kind or a quantity that is not finite is InvalidUnitError (422)', async () => {
    for (const weight of [
      { unit: { id: 'm' }, quantity: 1 },
      { unit: 'kg', quantity: 1 },
      { unit: { id: 'kg' }, quantity: Number.NaN },
      { unit: { id: 'kg' } },
    ]) {
      await assert.rejects(
        parcels.insert({ weight }),
        (e: unknown) => e instanceof InvalidUnitError && e.params['kind'] === 'weight',
      );
    }
  });

  test('[entity-t950] @Units with another kind or on an exchange amount is a developer error', () => {
    const wrongKind = testTool.errorOf(() => {
      @Entity('test.units.WrongKind')
      class WrongKind {
        @Field('leyyo.core.PlainText')
        id!: string;
        @Field('object')
        @Units('speed' as 'weight')
        speed!: unknown;
      }
      entityMeta.verify([WrongKind]);
    });
    assert.equal((wrongKind as { code?: string }).code, 'leyyo.entity.invalid-units');
    const both = testTool.errorOf(() => {
      @Entity('test.units.Both')
      class Both {
        @Field('leyyo.core.PlainText')
        id!: string;
        @Field('object')
        @Units('weight')
        @Exchange()
        price!: unknown;
      }
      entityMeta.verify([Both]);
    });
    assert.equal((both as { code?: string }).code, 'leyyo.entity.invalid-units');
  });

  test('[entity-t951] unitTable converts at fixed factors without floating point noise', () => {
    testMatch.same(unitTable.unitsOf('volume'), [
      'ml',
      'cl',
      'l',
      'm3',
      'us-fl-oz',
      'us-gal',
      'imp-gal',
    ]);
    assert.equal(unitTable.has('area', 'ha'), true);
    assert.equal(unitTable.has('area', 'kg'), false);
    assert.equal(unitTable.has('area', 'toString'), false);
    testMatch.like(unitTable.valuesOf('area', 'ha', 1), {
      m2: 10_000,
      km2: 0.01,
      acre: 2.47105381467,
    });
    testMatch.like(unitTable.valuesOf('length', 'cm', 30), { m: 0.3, mm: 300 });
  });
});
