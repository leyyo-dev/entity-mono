import { afterEach, beforeAll, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { asl, Field } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import {
  entities,
  Entity,
  entityContext,
  EntityReadHost,
  Filterable,
  type EntityRead,
  type EntityReadsData,
  type OutboxEvent,
  type Repo,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';

// The riders of Velo: support staff open their records, and the branch must know who did.
@Entity('velo.people.RiderFile', { isolation: ['branch'], mode: 'current' })
class RiderFile {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  email!: string;
}

@Entity('velo.catalog.PublicBike', { mode: 'current' })
class PublicBike {
  @Field('leyyo.core.PlainText')
  id!: string;
}

let store: MemoryRecordStore;
let riders: Repo;
let bikes: Repo;

/** Writes what waits, as the stop does, and takes the events of the outbox. */
async function events(): Promise<OutboxEvent[]> {
  await new EntityReadHost().drain();
  const col = store.collection('outbox');
  const found = await col.find({ isConsistent: true });
  for (const r of found) {
    await col.remove(r.key);
  }
  return found.map((r) => r.value as unknown as OutboxEvent);
}

async function reads(): Promise<EntityRead[]> {
  return (await events()).flatMap((e) => (e.data as unknown as EntityReadsData).reads);
}

beforeAll(async () => {
  store = MemoryRecordStore.create().attach();
  await store.connect();
  entityContext.use({
    user: () => 'selin',
    address: () => '192.0.2.7',
    permission: () => 'rider-files.view',
    isolation: { branch: () => 'istanbul' },
  });
  riders = repoOf(RiderFile, { collection: 'riders', ids: 'given' });
  bikes = repoOf(PublicBike, { collection: 'bikes', ids: 'given' });
  for (const id of ['r1', 'r2', 'r3']) {
    await riders.insert({ id, email: `${id}@velo.test` });
  }
  await bikes.insert({ id: 'b1' });
});

afterEach(async () => {
  vi.restoreAllMocks();
  entities.$testReset();
  await events();
});

describe('reads of records', () => {
  test('[entity-t1189] without a reader no read is kept; one declared for an entity keeps only its own', async () => {
    await riders.get('r1');
    testMatch.same(await events(), []);
    assert.equal(riders.hasEvents, false);
    entities.hook({ reads: {} }, { models: [RiderFile] });
    assert.equal(riders.hasEvents, true);
    await riders.get('r1');
    await bikes.get('b1');
    const [event, ...more] = await events();
    assert.equal(more.length, 0);
    testMatch.like(event, {
      topic: 'velo.people.rider-file.records-read',
      data: {
        entity: 'velo.people.RiderFile',
        reads: [
          {
            kind: 'record',
            ids: ['r1'],
            by: { user: 'selin' },
            address: '192.0.2.7',
            permission: 'rider-files.view',
            isolation: { branch: 'istanbul' },
          },
        ],
      },
    });
  });

  test('[entity-t1190] a list is one read with the ids it showed and the names of its filters, never a value', async () => {
    entities.hook({ reads: {} });
    await riders.list({ where: [{ name: 'email', op: 'starts', values: ['r2@'] }] });
    const written = await events();
    testMatch.like(written[0]?.data, {
      reads: [{ kind: 'list', ids: ['r2'], fields: ['email'] }],
    });
    assert.equal(JSON.stringify(written).includes('r2@'), false);
  });

  test('[entity-t1191] a record asked again in one call is one read; a missing one, a check of existence and what runs in withoutReads are none', async () => {
    entities.hook({ reads: { except: [PublicBike] } });
    await asl.run('http', async () => {
      await riders.get('r1');
      await riders.getMany(['r1', 'r2', 'nobody']);
      await riders.find('nobody');
      await riders.exists('r3');
      await bikes.get('b1');
      await entities.withoutReads(() => riders.get('r3'));
    });
    testMatch.same(
      (await reads()).map((r) => r.ids),
      [['r1'], ['r2']],
    );
  });

  test('[entity-t1192] a read never waits for its trace: reads are written together a second later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    entities.hook({ reads: {} });
    await Promise.all(['r1', 'r2', 'r3'].map((id) => riders.get(id)));
    const outbox = store.collection('outbox');
    assert.equal((await outbox.find({ isConsistent: true })).length, 0);
    await vi.advanceTimersByTimeAsync(1_000);
    const found = await outbox.find({ isConsistent: true });
    assert.equal(found.length, 1);
    assert.equal((found[0]?.value as unknown as { data: EntityReadsData }).data.reads.length, 3);
  });

  test('[entity-t1193] a store that takes no write fails no read, and the reads are written once it does', async () => {
    entities.hook({ reads: {} });
    const outbox = store.collection('outbox');
    const insert = vi
      .spyOn(Object.getPrototypeOf(outbox) as typeof outbox, 'insert')
      .mockRejectedValue(new Error('down'));
    await riders.get('r1');
    await new EntityReadHost().drain();
    insert.mockRestore();
    await riders.get('r2');
    testMatch.same(
      (await reads()).map((r) => r.ids),
      [['r1'], ['r2']],
    );
  });
});
