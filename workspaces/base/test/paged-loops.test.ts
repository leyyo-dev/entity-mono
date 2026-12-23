import { afterAll, beforeAll, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import {
  entities,
  Entity,
  entityContext,
  Filterable,
  repositories,
  Search,
  type Repo,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { applySchema, openStores, useStoreRun } from './stores.ts';

// The docks of a rental fleet: a job that goes over all of them must not pass one because another
// dock left the set while it ran. Isolated, so the pages of a job go on after two keys (the
// tenant's id, then the id). On the memory store, or on the server whose keys are set.
@Entity('test.paged.Dock', { isolation: ['tenant'], mode: 'current' })
class Dock {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  name!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  status!: string;
  @Field('number')
  slots!: number;
}

let docks: Repo;
const ids = ['d1', 'd2', 'd3', 'd4', 'd5'];

let closeStores: () => Promise<void>;

useStoreRun();

beforeAll(async () => {
  closeStores = await openStores(['docks', 'outbox'], 'paged');
  entityContext.use({
    client: () => 'velo-ops',
    user: () => 'arjun-mehta',
    isolation: { tenant: () => 'velo' },
  });
  docks = repoOf(Dock, { collection: 'docks', cache: 'main', ids: 'given' });
  await applySchema();
}, 180_000);

beforeEach(async () => {
  for (const id of ids) {
    if ((await docks.find(id)) !== undefined) {
      await docks.remove(id);
    }
    await docks.insert({ id, name: `Dock ${id}`, status: 'open', slots: 4 });
  }
});

afterAll(async () => {
  entities.$testReset();
  await closeStores();
  repositories.$testReset();
  entityContext.$testReset();
}, 180_000);

describe('jobs that page through every record', () => {
  test('[entity-t1027] a paged job (reindex) passes no record when one of a page it read is removed meanwhile', async () => {
    const sent: string[] = [];
    entities.hook({
      documentUpserted: async (document) => {
        sent.push(document.id);
        if (sent.length === 1) {
          // Another pod removes a dock of the first page while the job is on it.
          await docks.remove('d1');
        }
      },
    });
    assert.equal(await docks.reindex({ batchSize: 2 }), 5);
    // With an offset the second page would start one dock late and pass `d3`.
    testMatch.same(sent, ids);
  });

  test('[entity-t1028] updateMany changes every match when one of the first page leaves the filter while the ids are read', async () => {
    const list = docks.list.bind(docks);
    let reads = 0;
    docks.list = async (request, window) => {
      const page = await list(request, window);
      if (++reads === 1) {
        // Another call closes a dock of the first page before the second one is read.
        await docks.update('d1', { status: 'closed' });
      }
      return page;
    };
    try {
      await docks.updateMany(
        { where: [{ name: 'status', op: 'eq', values: ['open'] }] },
        { slots: 8 },
        { batchSize: 2 },
      );
    } finally {
      docks.list = list;
    }
    assert.ok(reads > 1);
    // With an offset the second page would start one dock late and `d3` would keep its 4 slots.
    const slots = await Promise.all(ids.slice(1).map(async (id) => (await docks.get(id))['slots']));
    testMatch.same(slots, [8, 8, 8, 8]);
  });
});
