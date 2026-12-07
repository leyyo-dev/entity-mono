import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import type { Repo } from '@leyyo/entity';
import {
  Entity,
  entityContext,
  entitySchema,
  RecordNotFoundError,
  repositories,
  Unique,
  UniqueConflictError,
  type EntityDocument,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';

/** A store with unique indexes (`native`) and one that keeps key documents (`keyed`). */
const MODES = [
  { mode: 'native', store: 'main', hasUniqueIndexes: true },
  { mode: 'keyed', store: 'keyed', hasUniqueIndexes: false },
] as const;

let tenant = 't1';
const stores: MemoryRecordStore[] = [];

/** The repository of an entity of its own in the store of the mode. */
function itemRepo(mode: string, store: string): Repo {
  @Entity(`test.unique.${mode}-item`, { isolation: ['tenant'], mode: 'current' })
  class Item {
    @Field('leyyo.core.PlainText')
    id!: string;
    @Field('leyyo.core.PlainText | undefined')
    @Unique()
    code?: string;
    @Field('leyyo.core.PlainText | undefined')
    group?: string;
    @Field('leyyo.core.PlainText | undefined')
    @Unique({ with: ['group'] })
    slot?: string;
  }
  return repoOf(Item, { collection: 'items', store });
}

async function inTenant<R>(value: string, work: () => Promise<R>): Promise<R> {
  const before = tenant;
  tenant = value;
  try {
    return await work();
  } finally {
    tenant = before;
  }
}

/** The field of the unique conflict a call fails with. */
async function conflict(call: Promise<unknown>): Promise<unknown> {
  const error = await testTool.rejectionOf(call);
  assert.ok(error instanceof UniqueConflictError);
  return error.params['field'];
}

beforeAll(async () => {
  for (const m of MODES) {
    const store = MemoryRecordStore.create(m.store).uniqueIndexes(m.hasUniqueIndexes).attach();
    await store.connect();
    stores.push(store);
  }
  entityContext.use({ user: () => 'u1', isolation: { tenant: () => tenant } });
});

afterAll(async () => {
  for (const store of stores) {
    await store.close();
  }
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

/** The cases of one mode, as section `section` of the file. */
function suite(_section: number, m: (typeof MODES)[number]): void {
  describe(`unique values on a store of mode ${m.mode}`, () => {
    let items: Repo;
    let store: MemoryRecordStore;
    let first: EntityDocument;

    beforeAll(async () => {
      items = itemRepo(m.mode, m.store);
      store = recordStores.get(m.store) as MemoryRecordStore;
      await entitySchema.apply({ stores: [m.store] });
      first = await items.insert({ code: 'C1', group: 'g1', slot: 's1' });
    });

    test(`[entity-t399] a taken value is refused with its field; another tenant or another group is free`, async () => {
      assert.equal(await conflict(items.insert({ code: 'C1' })), 'code');
      assert.equal(await conflict(items.insert({ code: 'C2', group: 'g1', slot: 's1' })), 'slot');
      await items.insert({ code: 'C3', group: 'g2', slot: 's1' });
      await inTenant('t2', () => items.insert({ code: 'C1', group: 'g1', slot: 's1' }));
    });

    test(`[entity-t755] a conflict names the entity and the field, never the taken value`, async () => {
      const error = await testTool.rejectionOf(items.insert({ code: 'C1' }));
      assert.ok(error instanceof UniqueConflictError);
      testMatch.like(error.params, { entity: `test.unique.${m.mode}-item`, field: 'code' });
      assert.ok(!JSON.stringify(error.params).includes('C1'));
      assert.ok(!error.message.includes('C1'));
    });

    test(`[entity-t400] key documents only where the store has no unique indexes`, () => {
      const keys = [...store.docs('items').keys()].filter((k) => k.startsWith('unique::'));
      assert.equal(keys.length > 0, !m.hasUniqueIndexes);
      assert.equal(store.uniques('items').size, m.hasUniqueIndexes ? 2 : 0);
    });

    test(`[entity-t401] finds by a unique value`, async () => {
      assert.equal((await items.findBy('code', 'C1'))?.['id'], first['id']);
      assert.equal((await items.getBy('code', 'C1'))['id'], first['id']);
      assert.equal(await items.findBy('code', 'none'), undefined);
      assert.notEqual(
        (await inTenant('t2', () => items.findBy('code', 'C1')))?.['id'],
        first['id'],
      );
    });

    test(`[entity-t402] an update to a taken value is refused; a changed value frees the old one`, async () => {
      const other = await items.insert({ code: 'C4' });
      assert.equal(await conflict(items.update(other['id'] as string, { code: 'C1' })), 'code');
      assert.equal((await items.get(other['id'] as string))['code'], 'C4');
      await items.update(other['id'] as string, { code: 'C5' });
      assert.equal(await items.findBy('code', 'C4'), undefined);
      assert.equal((await items.findBy('code', 'C5'))?.['id'], other['id']);
      await items.insert({ code: 'C4' });
    });

    test(`[entity-t403] the trash frees a value; a recover meets the taker, then comes back once it is gone`, async () => {
      const lamp = await items.insert({ code: 'L1' });
      const trashId = await items.trash(lamp['id'] as string);
      assert.equal(await items.findBy('code', 'L1'), undefined);
      const taker = await items.insert({ code: 'L1' });
      assert.equal(await conflict(items.recover(trashId)), 'code');
      assert.equal(await items.find(lamp['id'] as string), undefined);
      await items.remove(taker['id'] as string);
      assert.equal(await items.recover(trashId), 1);
      assert.equal((await items.findBy('code', 'L1'))?.['id'], lamp['id']);
      await assert.rejects(items.recover(trashId), RecordNotFoundError);
    });

    test(`[entity-t404] a removed record frees its values`, async () => {
      const gone = await items.insert({ code: 'R1' });
      await items.remove(gone['id'] as string);
      assert.equal(await items.findBy('code', 'R1'), undefined);
      assert.equal((await items.insert({ code: 'R1' }))['code'], 'R1');
    });

    test(`[entity-t405] finds by a value unique together with other fields`, async () => {
      assert.equal((await items.findBy('slot', 's1', { group: 'g1' }))?.['id'], first['id']);
      assert.equal((await items.getBy('slot', 's1', { group: 'g1' }))['id'], first['id']);
      // Read again through the cache link.
      assert.equal((await items.findBy('slot', 's1', { group: 'g1' }))?.['id'], first['id']);
      const other = await items.findBy('slot', 's1', { group: 'g2' });
      assert.equal(other?.['code'], 'C3');
      assert.equal(await items.findBy('slot', 's1', { group: 'g9' }), undefined);
      await items.update(first['id'] as string, { slot: 's2' });
      assert.equal(await items.findBy('slot', 's1', { group: 'g1' }), undefined);
      assert.equal((await items.findBy('slot', 's2', { group: 'g1' }))?.['id'], first['id']);
      await assert.rejects(items.findBy('slot', 's1'), { message: /needs the values of group/ });
      await assert.rejects(items.findBy('slot', 's1', { group: 'g1', code: 'C1' }), {
        message: /needs the values of group/,
      });
      await assert.rejects(items.findBy('code', 'C1', { group: 'g1' }), {
        message: /needs the values of no other fields/,
      });
      await assert.rejects(items.findBy('group', 'g1'), { message: /needs a unique field/ });
    });
  });
}

suite(1, MODES[0]);
suite(2, MODES[1]);
