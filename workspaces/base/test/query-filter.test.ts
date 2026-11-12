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
