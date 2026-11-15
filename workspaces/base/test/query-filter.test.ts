import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Field, type DeveloperError } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { MemoryEntityStore } from '@leyyo/entity/testing';
import {
  Entity,
  entityContext,
  entityStores,
  Filterable,
  queryFilters,
  RecordNotFoundError,
  RecordOutOfReachError,
  Sortable,
  Repo,
  repositories,
  type QueryFilterAnswer,
  type QueryFilterQuestion,
} from '@leyyo/entity';

@Entity('test.query-filter.Note', { isolation: ['tenant'], mode: 'current' })
class Note {
  @Field('text') id!: string;
  @Field('text') @Filterable() owner!: string;
  @Field('boolean') shared!: boolean;
  @Field('integer') @Filterable() @Sortable() size!: number;
}

class NoteRepo extends Repo {
  constructor() {
    super(Note, { collection: 'notes', ids: 'given' });
  }
}

let notes: NoteRepo;
const asked: QueryFilterQuestion[] = [];
// What the filter answers in the test that runs; `undefined` restricts nothing.
let answer: QueryFilterAnswer;

beforeAll(async () => {
  await MemoryEntityStore.create().attach().connect();
  await CacheMemory.create().configure({ prefix: 'query-filter' }).attach().connect();
  entityContext.use({ isolation: { tenant: () => 't1' } });
  notes = new NoteRepo();
  await notes.insert({ id: 'n1', owner: 'u1', shared: false, size: 1 });
  await notes.insert({ id: 'n2', owner: 'u2', shared: true, size: 2 });
  await notes.insert({ id: 'n3', owner: 'u2', shared: false, size: 3 });
  queryFilters.use((q) => {
    asked.push(q);
    return Promise.resolve(answer);
  });
});

afterEach(() => {
  asked.length = 0;
  answer = undefined;
});

afterAll(() => {
  entityStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  queryFilters.$testReset();
});

const mine: QueryFilterAnswer = [
  {
    or: [[{ path: 'owner', op: 'eq', values: ['u1'] }], [{ path: 'shared', op: 'true' }]],
  },
];

describe('[18.1] query filters', () => {
  it('[18.1.1] a list gets the conditions in its query: paging and total stay right', async () => {
    answer = mine;
    const page = await notes.list({}, { limit: 1, isConsistent: true });
    expect(page.pagination).toEqual({ limit: 1, offset: 0, total: 2 });
    const all = await notes.list(
      { orderBy: [{ name: 'size', direction: 'asc' }] },
      { isConsistent: true },
    );
    expect(all.items.map((n) => n['id'])).toEqual(['n1', 'n2']);
    expect(asked[0]).toMatchObject({ cls: Note, entity: 'test.query-filter.Note', use: 'list' });
  });

  it('[18.1.2] reads by id leave out a record the call may not read', async () => {
    answer = mine;
    expect(await notes.find('n1')).toMatchObject({ id: 'n1' });
    expect(await notes.find('n3')).toBeUndefined();
    expect(await notes.exists('n3')).toBe(false);
    await expect(notes.get('n3')).rejects.toBeInstanceOf(RecordNotFoundError);
    expect((await notes.getMany(['n3', 'n2'])).map((n) => n?.['id'])).toEqual([undefined, 'n2']);
    expect(asked.every((q) => q.use === 'read')).toBe(true);
  });

  it('[18.1.3] none reads nothing; no answer restricts nothing', async () => {
    answer = 'none';
    expect(await notes.list({}, { isConsistent: true })).toEqual({
      items: [],
      pagination: { limit: 20, offset: 0, total: 0 },
    });
    expect(await notes.find('n1')).toBeUndefined();
    expect(
      (await notes.report({ values: [{ as: 'n', fn: 'count' }] }, { isConsistent: true })).items,
    ).toEqual([]);
    answer = undefined;
    expect((await notes.list({}, { isConsistent: true })).pagination.total).toBe(3);
    expect(await notes.find('n3')).toMatchObject({ id: 'n3' });
  });

  it('[18.1.4] a report counts only what the call may read', async () => {
    answer = mine;
    const report = await notes.report(
      { values: [{ as: 'n', fn: 'count' }] },
      { isConsistent: true },
    );
    expect(report.items).toEqual([{ n: 2 }]);
    expect(asked[0]?.use).toBe('report');
  });

  it('[18.1.5] the filter is set once', () => {
    expect(() => {
      queryFilters.use(() => undefined);
    }).toThrow(
      expect.objectContaining({ code: 'leyyo.entity.query-filter-set' }) as DeveloperError,
    );
  });
});

describe('[18.2] query filters on writes', () => {
  it('[18.2.1] update, replace and setInternal do not find a record the call may not write', async () => {
    answer = mine;
    await expect(notes.update('n3', { size: 30 })).rejects.toBeInstanceOf(RecordNotFoundError);
    await expect(
      notes.replace('n3', { owner: 'u2', shared: false, size: 30 }),
    ).rejects.toBeInstanceOf(RecordNotFoundError);
    await expect(notes.setInternal('n3', '_auth', { denyTokens: [] })).rejects.toBeInstanceOf(
      RecordNotFoundError,
    );
    // Not found before the revision is compared: a hidden record is not told apart from a missing one.
    await expect(notes.update('n3', { size: 30 }, { revision: 99 })).rejects.toBeInstanceOf(
      RecordNotFoundError,
    );
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((q) => q.use === 'write')).toBe(true);
    answer = undefined;
    expect(await notes.find('n3')).toMatchObject({ size: 3, _revision: 1 });
    expect((await notes.find('n3'))?.['_auth']).toBeUndefined();
  });

  it('[18.2.2] trash and remove do not find a record the call may not write', async () => {
    answer = mine;
    await expect(notes.trash('n3')).rejects.toBeInstanceOf(RecordNotFoundError);
    await expect(notes.remove('n3')).rejects.toBeInstanceOf(RecordNotFoundError);
    answer = undefined;
    expect(await notes.find('n3')).toMatchObject({ id: 'n3' });
  });

  it('[18.2.3] upsert of a record the call may not write is not found', async () => {
    answer = mine;
    await expect(notes.upsert('n3', { size: 30 })).rejects.toBeInstanceOf(RecordNotFoundError);
    answer = undefined;
    expect(await notes.find('n3')).toMatchObject({ size: 3 });
  });

  it('[18.2.4] an insert the call could not see is refused, as it would be stored', async () => {
    answer = mine;
    await expect(
      notes.insert({ id: 'n4', owner: 'u3', shared: false, size: 4 }),
    ).rejects.toBeInstanceOf(RecordOutOfReachError);
    expect(await notes.insert({ id: 'n5', owner: 'u1', shared: false, size: 5 })).toMatchObject({
      id: 'n5',
    });
    expect(asked.every((q) => q.use === 'write')).toBe(true);
    answer = undefined;
    expect(await notes.find('n4')).toBeUndefined();
    await notes.remove('n5');
  });

  it('[18.2.5] an update that moves a record out of the reach of the call is refused', async () => {
    answer = mine;
    await expect(notes.update('n1', { owner: 'u3' })).rejects.toBeInstanceOf(RecordOutOfReachError);
    expect(await notes.update('n1', { size: 10 })).toMatchObject({ size: 10 });
    answer = undefined;
    expect(await notes.find('n1')).toMatchObject({ owner: 'u1', size: 10 });
  });

  it('[18.2.6] recover of a trash whose record the call may not write is not found', async () => {
    const trashId = await notes.trash('n2');
    answer = [{ path: 'owner', op: 'eq', values: ['u1'] }];
    await expect(notes.recover(trashId)).rejects.toBeInstanceOf(RecordNotFoundError);
    answer = undefined;
    expect(await notes.find('n2')).toBeUndefined();
    expect(await notes.recover(trashId)).toBe(1);
    expect(await notes.find('n2')).toMatchObject({ id: 'n2' });
  });

  it('[18.2.7] none writes nothing; no answer restricts nothing', async () => {
    answer = 'none';
    await expect(notes.update('n1', { size: 11 })).rejects.toBeInstanceOf(RecordNotFoundError);
    await expect(
      notes.insert({ id: 'n6', owner: 'u1', shared: false, size: 6 }),
    ).rejects.toBeInstanceOf(RecordOutOfReachError);
    answer = undefined;
    expect(await notes.update('n3', { size: 3 })).toMatchObject({ size: 3 });
  });
});
