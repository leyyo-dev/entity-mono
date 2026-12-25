import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Entity,
  entityContext,
  entityNames,
  EntityWorker,
  Polymorphic,
  polymorphicParents,
  Relation,
  type EntityDocument,
  type EntityEvent,
  type Repo,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';

// A job one event starts never calls itself done while a record it could not read is left.

const strictUpgrades = {
  2: (d: EntityDocument): void => {
    d['label'] = (d['title'] as string).toUpperCase();
  },
};

@Entity('test.left.Patient', { mode: 'current' })
class Patient {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.left.Visit', { mode: 'current', schema: 2, upgrades: strictUpgrades })
class Visit {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Patient, { onDelete: 'cascade' })
  patient!: { id: string };
}

@Entity('test.left.Letter', { mode: 'current' })
class Letter {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Patient, { onDelete: 'cascade' })
  patient!: { id: string };
}

@Entity('test.left.Remark', { mode: 'current', schema: 2, upgrades: strictUpgrades })
class Remark {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Polymorphic({ role: 'parent', targets: () => [Patient] })
  parent!: string;
}

let patients: Repo;
let visits: Repo;
let letters: Repo;
let remarks: Repo;

/** Stores a record as schema 1, whose upgrade throws, or as it was again. */
const setSchema = async (name: string, id: string, schema: number): Promise<void> => {
  const col = recordStores.get().collection(name);
  const record = await col.get(id);
  assert.ok(record !== undefined);
  await col.upsert(id, { ...record.value, _schema: schema });
};

/** The ids a collection holds, without its trash. */
const liveIds = async (name: string): Promise<unknown[]> => {
  const found = await recordStores
    .get()
    .collection(name)
    .find({
      where: [
        { path: '_revision', op: 'not-undefined' },
        { path: '_trashId', op: 'undefined' },
      ],
      limit: 100,
      isConsistent: true,
    });
  return found.map((r) => r.value['id']).sort();
};

const deleted = (event: EntityEvent, id: string, trashId?: string): Promise<void> =>
  new EntityWorker().handle(entityNames.eventTopic('test.left.Patient', event), {
    entity: 'test.left.Patient',
    id,
    revision: 1,
    ...(trashId === undefined ? {} : { trashId }),
  });

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ client: () => 'test', user: () => 'test' });
  patients = repoOf(Patient, { collection: 'left_patients', ids: 'given' });
  visits = repoOf(Visit, { collection: 'left_visits', ids: 'given' });
  letters = repoOf(Letter, { collection: 'left_letters', ids: 'given' });
  remarks = repoOf(Remark, { collection: 'left_remarks', ids: 'given' });
});

afterAll(async () => {
  await testResets.$testRun();
});

describe('a deleted source with an owner that cannot be read', () => {
  for (const [id, event, trashId] of [
    ['entity-t1151', 'record-removed', undefined],
    ['entity-t1152', 'record-trashed', 'trash-1'],
  ] as const) {
    test(`[${id}] ${event}: every other owner follows, of every entity, then the event fails, and is done once the record can be read`, async () => {
      const source = `p-${event}`;
      const parent = polymorphicParents.urnOf('test.left.Patient', source);
      await patients.insert({ id: source });
      for (const n of ['1', '2', '3']) {
        await visits.insert({ id: `v${n}`, patient: { id: source } });
        await letters.insert({ id: `l${n}`, patient: { id: source } });
        await remarks.insert({ id: `r${n}`, parent });
      }
      await recordStores.get().collection('left_patients').remove(source);
      await setSchema('left_visits', 'v1', 1);
      await setSchema('left_remarks', 'r1', 1);
      const error = await testTool.rejectionOf(deleted(event, source, trashId));
      testMatch.like(error, {
        name: 'BulkUnreadableError',
        params: { entity: 'test.left.Remark', count: 1 },
      });
      testMatch.same(
        [
          await liveIds('left_visits'),
          await liveIds('left_letters'),
          await liveIds('left_remarks'),
        ],
        [['v1'], [], ['r1']],
      );
      await setSchema('left_visits', 'v1', 2);
      await setSchema('left_remarks', 'r1', 2);
      await deleted(event, source, trashId);
      testMatch.same([await liveIds('left_visits'), await liveIds('left_remarks')], [[], []]);
      for (const name of ['left_visits', 'left_letters', 'left_remarks']) {
        const col = recordStores.get().collection(name);
        for (const r of await col.find({ where: [], limit: 100, isConsistent: true })) {
          await col.remove(r.key);
        }
      }
    });
  }
});
