import { beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { Entity, entityContext, IsolationMissingError, type Repo } from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';

// A job of the rental service closes overdue rentals of a tenant; no call carries the tenant.
@Entity('test.runin.Rental', { isolation: ['tenant'], mode: 'current' })
class Rental {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  status!: string;
}

let rentals: Repo;

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  // The reader of a job: nothing in the context names a tenant.
  entityContext.use({
    client: () => 'rental',
    user: () => 'job',
    isolation: { tenant: () => undefined },
  });
  rentals = repoOf(Rental, { collection: 'rentals' });
});

describe('writes in a given isolation', () => {
  test('[entity-t586] runIn writes and reads in its isolation; outside it the isolation is missing', async () => {
    const id = await entityContext.runIn({ tenant: 'velo' }, async () => {
      const inserted = await rentals.insert({ status: 'open' });
      await rentals.update(inserted['id'] as string, { status: 'overdue' });
      return inserted['id'] as string;
    });
    const inside = await entityContext.runIn({ tenant: 'velo' }, () => rentals.find(id));
    assert.equal(inside?.['status'], 'overdue');
    const other = await entityContext.runIn({ tenant: 'bike-co' }, () => rentals.find(id));
    assert.equal(other, undefined);
    const outside = await testTool.rejectionOf(rentals.find(id));
    assert.ok(outside instanceof IsolationMissingError);
    const nested = await entityContext.runIn({ tenant: 'velo' }, () =>
      entityContext.runIn({}, () => Promise.resolve(entityContext.isolation('tenant'))),
    );
    assert.equal(nested, 'velo');
  });

  test('[entity-t880] isolationValues gives the isolation of the call: the values of runIn and of the readers, none empty', async () => {
    // The reader answers nothing here: no values.
    assert.equal(entityContext.isolationValues(), undefined);
    const inside = await entityContext.runIn({ tenant: 'velo', region: 'eu' }, () =>
      Promise.resolve(entityContext.isolationValues()),
    );
    assert.deepEqual(inside, { tenant: 'velo', region: 'eu' });
    const blank = await entityContext.runIn({ tenant: '' }, () =>
      Promise.resolve(entityContext.isolationValues()),
    );
    assert.equal(blank, undefined);
  });
});
