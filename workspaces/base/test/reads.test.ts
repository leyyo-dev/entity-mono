import { afterEach, beforeAll, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { asl, Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  entities,
  Entity,
  entityContext,
  EntityReadHost,
  Filterable,
  type EntityRead,
  type EntityReadHealth,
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

/** Makes the outbox refuse its writes until it is restored. */
function outboxDown(): { mockRestore(): void } {
  const outbox = store.collection('outbox');
  return vi
    .spyOn(Object.getPrototypeOf(outbox) as typeof outbox, 'insert')
    .mockRejectedValue(new Error('down'));
}

/** The health of the riders' reads, whose counts run since the start of the process. */
function health(): EntityReadHealth {
  const found = entities.readsHealth().find((h) => h.entity === 'velo.people.RiderFile');
  assert.ok(found);
  return found;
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

  test('[entity-t1224] a write that fails, and the one that works again, are told to a hook and counted, whatever the log says', async () => {
    const told: EntityReadHealth[] = [];
    entities.hook({
      reads: {},
      readsHealth: (h) => {
        told.push(h);
      },
    });
    await riders.get('r1');
    const before = health();
    assert.equal(before.waiting, 1);
    assert.ok((before.oldestAgeMs ?? -1) >= 0);
    const down = outboxDown();
    await new EntityReadHost().drain();
    await new EntityReadHost().drain();
    testMatch.like(health(), {
      waiting: 1,
      failedWrites: before.failedWrites + 2,
      lost: before.lost,
      isFailing: true,
    });
    down.mockRestore();
    await new EntityReadHost().drain();
    const after = health();
    testMatch.same(after, {
      entity: 'velo.people.RiderFile',
      waiting: 0,
      failedWrites: before.failedWrites + 2,
      lost: before.lost,
      isFailing: false,
    });
    await testTool.until(() => told.length === 3);
    testMatch.same(
      told.map((h) => h.isFailing),
      [true, true, false],
    );
  });

  test('[entity-t1225] past the limit the oldest reads are dropped: counted, logged once and told by the next event', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const told: EntityReadHealth[] = [];
    entities.hook({
      reads: {},
      readsHealth: (h) => {
        told.push(h);
      },
    });
    const down = outboxDown();
    const { lost, failedWrites } = health();
    for (let index = 0; index < 10_003; index++) {
      await riders.get('r1');
    }
    await new EntityReadHost().drain();
    testMatch.like(health(), { waiting: 10_000, lost: lost + 3, isFailing: true });
    const logged = errors.mock.calls.filter((c) =>
      String(c[0]).includes('reads of an entity are lost'),
    );
    assert.ok(logged.length >= 1 && logged.length <= 2, String(logged.length));
    // The 10,003 reads never made a write each: a store that is down is asked every 5 s.
    assert.ok(health().failedWrites - failedWrites <= 3, String(health().failedWrites));
    assert.ok(told.some((h) => h.lost === lost + 3));
    down.mockRestore();
    const data = (await events()).map((e) => e.data as unknown as EntityReadsData);
    testMatch.same(
      data.map((d) => d.lost).filter((n) => n !== undefined),
      [3],
    );
    assert.equal(data.flatMap((d) => d.reads).length, 10_000);
    await riders.get('r1');
    assert.equal(((await events())[0]?.data as unknown as EntityReadsData).lost, undefined);
  });

  test('[entity-t1226] what no store took when the process stops is a known loss, not a silent one', async () => {
    entities.hook({ reads: {} });
    await riders.get('r1');
    await riders.get('r2');
    const { lost } = health();
    const down = outboxDown();
    await new EntityReadHost().close();
    down.mockRestore();
    testMatch.like(health(), { waiting: 0, lost: lost + 2 });
    testMatch.same(await events(), []);
  });

  test('[entity-t1227] the metrics name the entity and nothing else of a read', async () => {
    const infra = testTool.infra();
    entities.hook({ reads: {} });
    await riders.list({ where: [{ name: 'email', op: 'starts', values: ['r2@'] }] });
    const down = outboxDown();
    await new EntityReadHost().drain();
    down.mockRestore();
    const sum = (name: string): number =>
      (infra.metrics.get(name)?.calls ?? []).reduce(
        (total, c) => total + (c.op === 'dec' ? -c.value : c.value),
        0,
      );
    assert.equal(sum('entity_reads_waiting'), 1);
    assert.equal(sum('entity_reads_write_failures_total'), 1);
    assert.equal(sum('entity_reads_lost_total'), 0);
    await new EntityReadHost().drain();
    assert.equal(sum('entity_reads_waiting'), 0);
    assert.equal(sum('entity_reads_oldest_seconds'), 0);
    for (const [name, metric] of infra.metrics) {
      if (name.startsWith('entity_reads_')) {
        for (const c of metric.calls) {
          testMatch.same(c.labels, { entity: 'velo.people.RiderFile' });
        }
      }
    }
  });
});
