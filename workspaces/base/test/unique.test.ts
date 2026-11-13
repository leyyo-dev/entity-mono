import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Field } from '@leyyo/core';
import {
  Entity,
  entityContext,
  entitySchema,
  entityStores,
  RecordNotFoundError,
  Repo,
  repositories,
  Unique,
  UniqueConflictError,
  type EntityDocument,
} from '@leyyo/entity';
import { MemoryEntityStore } from '@leyyo/entity/testing';

/** A store with unique indexes (`native`) and one that keeps key documents (`keyed`). */
const MODES = [
  { mode: 'native', store: 'main', hasUniqueIndexes: true },
  { mode: 'keyed', store: 'keyed', hasUniqueIndexes: false },
] as const;

let tenant = 't1';
const stores: MemoryEntityStore[] = [];

/** The repository of an entity of its own in the store of the mode. */
function itemRepo(mode: string, store: string): Repo {
  @Entity(`test.unique.${mode}-item`, { isolation: ['tenant'], mode: 'current' })
  class Item {
    @Field('text') id!: string;
    @Field('text | undefined') @Unique() code?: string;
    @Field('text | undefined') group?: string;
    @Field('text | undefined') @Unique({ with: ['group'] }) slot?: string;
  }
  return new (class extends Repo {
    constructor() {
      super(Item, { collection: 'items', store });
    }
  })();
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
  const error = await call.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(UniqueConflictError);
  return (error as UniqueConflictError).params['field'];
}

beforeAll(async () => {
  for (const m of MODES) {
    const store = MemoryEntityStore.create(m.store).uniqueIndexes(m.hasUniqueIndexes).attach();
    await store.connect();
    stores.push(store);
  }
  entityContext.use({ user: () => 'u1', isolation: { tenant: () => tenant } });
});

afterAll(async () => {
  for (const store of stores) {
    await store.close();
  }
  entityStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

/** The cases of one mode, as section `section` of the file. */
function suite(section: number, m: (typeof MODES)[number]): void {
  const id = `18.${String(section)}`;
  describe(`[${id}] unique values on a store of mode ${m.mode}`, () => {
    let items: Repo;
    let store: MemoryEntityStore;
    let first: EntityDocument;

    beforeAll(async () => {
      items = itemRepo(m.mode, m.store);
      store = entityStores.get(m.store) as MemoryEntityStore;
      await entitySchema.apply({ stores: [m.store] });
      first = await items.insert({ code: 'C1', group: 'g1', slot: 's1' });
    });

    it(`[${id}.1] a taken value is refused with its field; another tenant or another group is free`, async () => {
      expect(await conflict(items.insert({ code: 'C1' }))).toBe('code');
      expect(await conflict(items.insert({ code: 'C2', group: 'g1', slot: 's1' }))).toBe('slot');
      await items.insert({ code: 'C3', group: 'g2', slot: 's1' });
      await inTenant('t2', () => items.insert({ code: 'C1', group: 'g1', slot: 's1' }));
    });

    it(`[${id}.2] key documents only where the store has no unique indexes`, () => {
      const keys = [...store.docs('items').keys()].filter((k) => k.startsWith('unique::'));
      expect(keys.length > 0).toBe(!m.hasUniqueIndexes);
      expect(store.uniques('items').size).toBe(m.hasUniqueIndexes ? 2 : 0);
    });

    it(`[${id}.3] finds by a unique value`, async () => {
      expect((await items.findBy('code', 'C1'))?.['id']).toBe(first['id']);
      expect((await items.getBy('code', 'C1'))['id']).toBe(first['id']);
      expect(await items.findBy('code', 'none')).toBeUndefined();
      expect((await inTenant('t2', () => items.findBy('code', 'C1')))?.['id']).not.toBe(
        first['id'],
      );
    });

    it(`[${id}.4] an update to a taken value is refused; a changed value frees the old one`, async () => {
      const other = await items.insert({ code: 'C4' });
      expect(await conflict(items.update(other['id'] as string, { code: 'C1' }))).toBe('code');
      expect((await items.get(other['id'] as string))['code']).toBe('C4');
      await items.update(other['id'] as string, { code: 'C5' });
      expect(await items.findBy('code', 'C4')).toBeUndefined();
      expect((await items.findBy('code', 'C5'))?.['id']).toBe(other['id']);
      await items.insert({ code: 'C4' });
    });

    it(`[${id}.5] the trash frees a value; a recover meets the taker, then comes back once it is gone`, async () => {
      const lamp = await items.insert({ code: 'L1' });
      const trashId = await items.trash(lamp['id'] as string);
      expect(await items.findBy('code', 'L1')).toBeUndefined();
      const taker = await items.insert({ code: 'L1' });
      expect(await conflict(items.recover(trashId))).toBe('code');
      expect(await items.find(lamp['id'] as string)).toBeUndefined();
      await items.remove(taker['id'] as string);
      expect(await items.recover(trashId)).toBe(1);
      expect((await items.findBy('code', 'L1'))?.['id']).toBe(lamp['id']);
      await expect(items.recover(trashId)).rejects.toThrow(RecordNotFoundError);
    });

    it(`[${id}.6] a removed record frees its values`, async () => {
      const gone = await items.insert({ code: 'R1' });
      await items.remove(gone['id'] as string);
      expect(await items.findBy('code', 'R1')).toBeUndefined();
      expect((await items.insert({ code: 'R1' }))['code']).toBe('R1');
    });

    it(`[${id}.7] finds by a value unique together with other fields`, async () => {
      expect((await items.findBy('slot', 's1', { group: 'g1' }))?.['id']).toBe(first['id']);
      expect((await items.getBy('slot', 's1', { group: 'g1' }))['id']).toBe(first['id']);
      // Read again through the cache link.
      expect((await items.findBy('slot', 's1', { group: 'g1' }))?.['id']).toBe(first['id']);
      const other = await items.findBy('slot', 's1', { group: 'g2' });
      expect(other?.['code']).toBe('C3');
      expect(await items.findBy('slot', 's1', { group: 'g9' })).toBeUndefined();
      await items.update(first['id'] as string, { slot: 's2' });
      expect(await items.findBy('slot', 's1', { group: 'g1' })).toBeUndefined();
      expect((await items.findBy('slot', 's2', { group: 'g1' }))?.['id']).toBe(first['id']);
      await expect(items.findBy('slot', 's1')).rejects.toThrow(/needs the values of group/);
      await expect(items.findBy('slot', 's1', { group: 'g1', code: 'C1' })).rejects.toThrow(
        /needs the values of group/,
      );
      await expect(items.findBy('code', 'C1', { group: 'g1' })).rejects.toThrow(
        /needs the values of no other fields/,
      );
      await expect(items.findBy('group', 'g1')).rejects.toThrow(/needs a unique field/);
    });
  });
}

suite(1, MODES[0]);
suite(2, MODES[1]);
