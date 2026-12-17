import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { asl, Field, logger } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  Filterable,
  queryFilters,
  RecordNotFoundError,
  RecordOutOfReachError,
  Relation,
  RelationNotFoundError,
  Sortable,
  Repo,
  repositories,
  type QueryFilterAnswer,
  type QueryFilterQuestion,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';

@Entity('test.query-filter.Note', { isolation: ['tenant'], mode: 'current' })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  owner!: string;
  @Field('boolean')
  shared!: boolean;
  @Field('leyyo.core.Integer')
  @Filterable()
  @Sortable()
  size!: number;
}

class NoteRepo extends Repo {
  constructor() {
    super(Note, { collection: 'notes', ids: 'given' });
  }
}

@Entity('test.query-filter.Link', { isolation: ['tenant'], mode: 'current' })
class Link {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  owner!: string;
  @Field('boolean')
  shared!: boolean;
  @Field('leyyo.core.PlainText | undefined')
  title?: string;
  @Field('object | undefined')
  @Relation(() => Note)
  note?: unknown;
}

class LinkRepo extends Repo {
  constructor() {
    super(Link, { collection: 'links', ids: 'given' });
  }
}

let notes: NoteRepo;
let links: LinkRepo;
const asked: QueryFilterQuestion[] = [];
// What the filter answers in the test that runs; `undefined` restricts nothing.
let answer: QueryFilterAnswer;

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  await CacheMemory.create().configure({ prefix: 'query-filter' }).attach().connect();
  entityContext.use({ isolation: { tenant: () => 't1' } });
  notes = new NoteRepo();
  links = new LinkRepo();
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
  recordStores.$testReset();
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

describe('query filters', () => {
  test('[entity-t247] a list gets the conditions in its query: paging and total stay right', async () => {
    answer = mine;
    const page = await notes.list({}, { limit: 1, isConsistent: true });
    testMatch.like(page.pagination, { limit: 1, offset: 0, total: 2 });
    assert.equal(typeof page.pagination.nextPageToken, 'string');
    const all = await notes.list(
      { orderBy: [{ name: 'size', direction: 'asc' }] },
      { isConsistent: true },
    );
    testMatch.same(
      all.items.map((n) => n['id']),
      ['n1', 'n2'],
    );
    testMatch.like(asked[0], { cls: Note, entity: 'test.query-filter.Note', use: 'list' });
  });

  test('[entity-t248] reads by id leave out a record the call may not read', async () => {
    answer = mine;
    testMatch.like(await notes.find('n1'), { id: 'n1' });
    assert.equal(await notes.find('n3'), undefined);
    assert.equal(await notes.exists('n3'), false);
    await assert.rejects(notes.get('n3'), RecordNotFoundError);
    testMatch.same(
      (await notes.getMany(['n3', 'n2'])).map((n) => n?.['id']),
      [undefined, 'n2'],
    );
    assert.equal(
      asked.every((q) => q.use === 'read'),
      true,
    );
  });

  test('[entity-t249] none reads nothing; no answer restricts nothing', async () => {
    answer = 'none';
    testMatch.same(await notes.list({}, { isConsistent: true }), {
      items: [],
      pagination: { limit: 20, offset: 0, total: 0 },
    });
    assert.equal(await notes.find('n1'), undefined);
    testMatch.same(
      (await notes.report({ values: [{ as: 'n', fn: 'count' }] }, { isConsistent: true })).items,
      [],
    );
    answer = undefined;
    assert.equal((await notes.list({}, { isConsistent: true })).pagination.total, 3);
    testMatch.like(await notes.find('n3'), { id: 'n3' });
  });

  test('[entity-t250] a report counts only what the call may read', async () => {
    answer = mine;
    const report = await notes.report(
      { values: [{ as: 'n', fn: 'count' }] },
      { isConsistent: true },
    );
    testMatch.same(report.items, [{ n: 2 }]);
    assert.equal(asked[0]?.use, 'report');
  });

  test('[entity-t251] the filter is set once', () => {
    assert.throws(
      () => {
        queryFilters.use(() => undefined);
      },
      testMatch.error({ code: 'leyyo.entity.query-filter-set' }),
    );
  });
});

describe('without the query filter', () => {
  test('[entity-t555] without runs reads and writes of internal fields past the filter, logged once', async () => {
    await notes.insert({ id: 'n9', owner: 'u3', shared: false, size: 9 });
    answer = mine;
    assert.equal(await notes.find('n9'), undefined);
    const lines = logger.$testCapture();
    const seen = await queryFilters.without('record ACL of the parents', async () => {
      const one = await notes.find('n9');
      await queryFilters.without('nested', () =>
        notes.setInternal('n9', '_auth', { denyTokens: ['x'] }),
      );
      const listed = await notes.listInternal([
        { path: '_auth.denyTokens', op: 'intersects', values: ['x'] },
      ]);
      return { one: one?.['id'], listed: listed.items.map((i) => i['id']) };
    });
    testMatch.same(seen, { one: 'n9', listed: ['n9'] });
    // The filter applies again after it.
    assert.equal(await notes.find('n9'), undefined);
    testMatch.same(
      lines
        .filter((l) => l.message === 'records are read and written without the query filter')
        .map((l) => l.fields),
      [{ reason: 'record ACL of the parents' }],
    );
    answer = undefined;
    await notes.remove('n9');
  });
});

describe('query filters on writes', () => {
  test('[entity-t252] update, replace and setInternal do not find a record the call may not write', async () => {
    answer = mine;
    await assert.rejects(notes.update('n3', { size: 30 }), RecordNotFoundError);
    await assert.rejects(
      notes.replace('n3', { owner: 'u2', shared: false, size: 30 }),
      RecordNotFoundError,
    );
    await assert.rejects(notes.setInternal('n3', '_auth', { denyTokens: [] }), RecordNotFoundError);
    // Not found before the revision is compared: a hidden record is not told apart from a missing one.
    await assert.rejects(notes.update('n3', { size: 30 }, { revision: 99 }), RecordNotFoundError);
    assert.ok(asked.length > 0);
    assert.equal(
      asked.every((q) => q.use === 'write'),
      true,
    );
    answer = undefined;
    testMatch.like(await notes.find('n3'), { size: 3, _revision: 1 });
    assert.equal((await notes.find('n3'))?.['_auth'], undefined);
  });

  test('[entity-t253] trash and remove do not find a record the call may not write', async () => {
    answer = mine;
    await assert.rejects(notes.trash('n3'), RecordNotFoundError);
    await assert.rejects(notes.remove('n3'), RecordNotFoundError);
    answer = undefined;
    testMatch.like(await notes.find('n3'), { id: 'n3' });
  });

  test('[entity-t254] upsert of a record the call may not write is not found', async () => {
    answer = mine;
    await assert.rejects(notes.upsert('n3', { size: 30 }), RecordNotFoundError);
    answer = undefined;
    testMatch.like(await notes.find('n3'), { size: 3 });
  });

  test('[entity-t255] an insert the call could not see is refused, as it would be stored', async () => {
    answer = mine;
    await assert.rejects(
      notes.insert({ id: 'n4', owner: 'u3', shared: false, size: 4 }),
      RecordOutOfReachError,
    );
    testMatch.like(await notes.insert({ id: 'n5', owner: 'u1', shared: false, size: 5 }), {
      id: 'n5',
    });
    assert.equal(
      asked.every((q) => q.use === 'write'),
      true,
    );
    answer = undefined;
    assert.equal(await notes.find('n4'), undefined);
    await notes.remove('n5');
  });

  test('[entity-t256] an update that moves a record out of the reach of the call is refused', async () => {
    answer = mine;
    await assert.rejects(notes.update('n1', { owner: 'u3' }), RecordOutOfReachError);
    testMatch.like(await notes.update('n1', { size: 10 }), { size: 10 });
    answer = undefined;
    testMatch.like(await notes.find('n1'), { owner: 'u1', size: 10 });
  });

  test('[entity-t257] recover of a trash whose record the call may not write is not found', async () => {
    const trashId = await notes.trash('n2');
    answer = [{ path: 'owner', op: 'eq', values: ['u1'] }];
    await assert.rejects(notes.recover(trashId), RecordNotFoundError);
    answer = undefined;
    assert.equal(await notes.find('n2'), undefined);
    assert.equal(await notes.recover(trashId), 1);
    testMatch.like(await notes.find('n2'), { id: 'n2' });
  });

  test('[entity-t757] a bulk job of the workers is the system: it never asks the filter', async () => {
    await notes.insert({ id: 'n7', owner: 'u3', shared: false, size: 7 });
    await notes.trash('n7');
    answer = 'none';
    asked.length = 0;
    const purged = await notes.purgeTrash(new Date(Date.now() + 60_000));
    assert.ok(purged >= 1);
    testMatch.same(asked, []);
    answer = undefined;
    assert.equal(await notes.find('n7'), undefined);
  });

  test('[entity-t258] none writes nothing; no answer restricts nothing', async () => {
    answer = 'none';
    await assert.rejects(notes.update('n1', { size: 11 }), RecordNotFoundError);
    await assert.rejects(
      notes.insert({ id: 'n6', owner: 'u1', shared: false, size: 6 }),
      RecordOutOfReachError,
    );
    answer = undefined;
    testMatch.like(await notes.update('n3', { size: 3 }), { size: 3 });
  });

  test('[entity-t678] a caller relates only a record it may read; a hidden target is not found, a kept one passes', async () => {
    answer = mine;
    // The abuse case: n3 belongs to u2 and is not shared; u1 must not learn it exists by relating it.
    await asl.run('http', async () => {
      await assert.rejects(
        links.insert({ id: 'l1', owner: 'u1', shared: false, note: { id: 'n3' } }),
        RelationNotFoundError,
      );
      testMatch.like(
        await links.insert({ id: 'l2', owner: 'u1', shared: false, note: { id: 'n1' } }),
        { note: { id: 'n1' } },
      );
      await assert.rejects(links.update('l2', { note: { id: 'n3' } }), RelationNotFoundError);
    });
    // The system (a job, no caller) relates any record of its tenant.
    await links.insert({ id: 'l3', owner: 'u1', shared: false, note: { id: 'n3' } });
    await asl.run('http', async () => {
      // A target the record already holds is not read again: a replace sending it back passes.
      testMatch.like(
        await links.replace('l3', {
          owner: 'u1',
          shared: false,
          title: 'kept',
          note: { id: 'n3' },
        }),
        { title: 'kept', note: { id: 'n3' } },
      );
    });
  });
});
