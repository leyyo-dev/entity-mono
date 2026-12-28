import { afterAll, beforeAll, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Field, MultipleError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Entity, entityContext, Repo, repositories, type EntityDocument } from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { ContainsRecord } from '@leyyo/security';
import { recordAcls, recordParents, recordRefs } from '@leyyo/security-entity';

// A record whose upgrade throws is missing from no answer that grants something.

@Entity('test.unreadable.Doc', { mode: 'current' })
class Doc {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.unreadable.Folder', {
  mode: 'current',
  schema: 2,
  upgrades: {
    2: (d: EntityDocument): void => {
      d['label'] = (d['title'] as string).toUpperCase();
    },
  },
})
@ContainsRecord(() => Folder)
@ContainsRecord(() => Doc)
class Folder {
  @Field('leyyo.core.PlainText')
  id!: string;
}

let folders: Repo<Folder>;
const ada = ['ro.editor~us.ada'];

/** Stores a folder as schema 1, whose upgrade throws, or as it was again. */
const setSchema = async (id: string, schema: number): Promise<void> => {
  const col = recordStores.get().collection('folders');
  const record = await col.get(id);
  assert.ok(record !== undefined);
  await col.upsert(id, { ...record.value, _schema: schema });
};

beforeAll(async () => {
  config.load({ sources: [testTool.source({})] });
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'us.writer', language: () => 'en' });
  recordRefs.use((_repo, id) => `do.${id}`);
  folders = new (class extends Repo<Folder> {
    constructor() {
      super(Folder, { collection: 'folders', ids: 'given' });
    }
  })();
  new (class extends Repo<Doc> {
    constructor() {
      super(Doc, { collection: 'docs', ids: 'given' });
    }
  })();
});

beforeEach(() => {
  recordParents.forget();
});

afterAll(() => {
  recordParents.$testReset();
  recordRefs.$testReset();
  config.$testReset();
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('a record that cannot be read', () => {
  test('[entity-t1148] a folder that denies the caller fails the question for its parents, never drops out of them', async () => {
    await folders.insert({ id: 'f1' });
    await recordAcls.set(folders, 'f1', { denyTokens: ada });
    const ask = () => recordParents.of({ key: 'ada', cls: Doc, tokens: ada });
    testMatch.same(await ask(), { allowParents: [], denyParents: ['do.f1'] });
    await setSchema('f1', 1);
    recordParents.forget();
    await assert.rejects(ask(), TypeError);
    // Nothing is kept of the failure.
    await setSchema('f1', 2);
    testMatch.same(await ask(), { allowParents: [], denyParents: ['do.f1'] });
  });

  test('[entity-t1149] a move fails on a record below that cannot be read, and resume finishes it once it can', async () => {
    for (const id of ['m1', 'm2', 'm3', 'm4']) {
      await folders.insert({ id });
    }
    await recordAcls.set(folders, 'm2', { parent: { repo: folders, id: 'm1' } });
    await recordAcls.set(folders, 'm3', { parent: { repo: folders, id: 'm2' } });
    await setSchema('m3', 1);
    await assert.rejects(
      recordAcls.set(folders, 'm2', { parent: { repo: folders, id: 'm4' } }),
      TypeError,
    );
    testMatch.like(await recordAcls.of(folders, 'm2'), { isMoving: true });
    await setSchema('m3', 2);
    assert.equal(await recordAcls.resume(), 1);
    testMatch.like(await recordAcls.of(folders, 'm3'), { lineage: ['do.m4', 'do.m2'] });
  });

  test('[entity-t1153] resume finishes every other move when one cannot, then throws; the records it can read lose the allows of the old parents', async () => {
    for (const id of ['a1', 'a2', 'a3', 'a4', 'old', 'new', 'b1', 'b2', 'z2', 'z3']) {
      await folders.insert({ id });
    }
    const under = (id: string, parent: string) =>
      recordAcls.set(folders, id, { parent: { repo: folders, id: parent } });
    await under('a2', 'a1');
    await under('a3', 'a2');
    await under('a4', 'a2');
    await under('b2', 'b1');
    await under('z2', 'old');
    await under('z3', 'z2');
    await setSchema('a3', 1);
    await setSchema('z3', 1);
    await assert.rejects(under('a2', 'new'), TypeError);
    // The record below that can be read already follows.
    testMatch.like(await recordAcls.of(folders, 'a4'), { inheritLineage: ['do.new', 'do.a2'] });
    await assert.rejects(under('z2', 'new'), TypeError);
    // `b1` moves and cannot be read itself; it is on the page of the others.
    await folders.setInternal('b1', '_auth', {
      ...(await recordAcls.of(folders, 'b1')),
      isMoving: true,
    });
    await setSchema('b1', 1);
    await setSchema('z3', 2);
    const error = await testTool.rejectionOf(recordAcls.resume());
    assert.ok(error instanceof MultipleError);
    assert.equal(error.items.length, 2);
    testMatch.like(await recordAcls.of(folders, 'z3'), { inheritLineage: ['do.new', 'do.z2'] });
    testMatch.like(await recordAcls.of(folders, 'z2'), { isMoving: false });
    // What could not be finished stays unfinished, until it can be read.
    testMatch.like(await recordAcls.of(folders, 'a2'), { isMoving: true });
    await setSchema('a3', 2);
    await setSchema('b1', 2);
    assert.equal(await recordAcls.resume(), 2);
    testMatch.like(await recordAcls.of(folders, 'a3'), { inheritLineage: ['do.new', 'do.a2'] });
  });
});
