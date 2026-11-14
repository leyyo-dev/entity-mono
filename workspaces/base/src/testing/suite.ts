import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeveloperError } from '@leyyo/core';
import {
  StoreChangedError,
  StoreExistsError,
  StoreMissingError,
  StoreUnavailableError,
  type StoreCollection,
  type StoreWhere,
} from '../index.ts';

// Creating and removing the place of a run on a real server takes long (a scope, a database).
const SETUP_MS = 120_000;

/** An empty, queryable collection for the suite, with how to remove it afterwards. */
export interface EntityStoreSuiteTarget {
  readonly collection: StoreCollection;
  readonly dispose?: () => Promise<void>;
}

/** Opens the store and gives an empty collection whose name is unique per call. */
export type EntityStoreSuiteFactory = (name: string) => Promise<EntityStoreSuiteTarget>;

/**
 * The behaviour every record driver must have:
 * `entityStoreSuite(2, async (name) => ({ collection: ..., dispose: ... }))`. The collection must
 * answer queries (a primary index where the store needs one); the suite closes the store at the
 * end, after `dispose`.
 */
export function entityStoreSuite(file: number, create: EntityStoreSuiteFactory): void {
  const n = String(file);
  let target: EntityStoreSuiteTarget | undefined;
  let col: StoreCollection;

  const keys = async (...where: StoreWhere[]): Promise<string[]> =>
    (await col.find({ where, isConsistent: true })).map((r) => r.key).sort();

  beforeAll(async () => {
    target = await create(`suite_${String(process.pid)}_${String(Date.now())}`);
    col = target.collection;
  }, SETUP_MS);

  afterAll(async () => {
    if (target === undefined) {
      return;
    }
    await target.dispose?.();
    await col.store.close();
  }, SETUP_MS);

  describe(`[${n}.1] keys and values`, () => {
    it(`[${n}.1.1] inserts, reads and checks a record`, async () => {
      const cas = await col.insert('k1', { a: 1, nested: { b: 'x' } });
      expect(typeof cas).toBe('string');
      const found = await col.get('k1');
      expect(found?.value).toEqual({ a: 1, nested: { b: 'x' } });
      expect(found?.cas).toBe(cas);
      expect(await col.exists('k1')).toBe(true);
      expect(await col.get('nope')).toBeUndefined();
      expect(await col.exists('nope')).toBe(false);
    });

    it(`[${n}.1.2] refuses a second insert of a key`, async () => {
      await expect(col.insert('k1', { a: 2 })).rejects.toThrow(StoreExistsError);
    });

    it(`[${n}.1.3] reads many records in their order`, async () => {
      await col.insert('k2', { a: 2 });
      const found = await col.getMany(['k2', 'nope', 'k1']);
      expect(found.map((r) => r?.key)).toEqual(['k2', undefined, 'k1']);
    });

    it(`[${n}.1.4] replaces with the current CAS and refuses a stale one`, async () => {
      const read = await col.get('k2');
      const cas = await col.replace('k2', { a: 3 }, { cas: read?.cas ?? '' });
      expect((await col.get('k2'))?.value).toEqual({ a: 3 });
      await expect(col.replace('k2', { a: 4 }, { cas: read?.cas ?? '' })).rejects.toThrow(
        StoreChangedError,
      );
      await col.replace('k2', { a: 5 }, { cas: cas ?? '' });
      await expect(col.replace('nope', { a: 1 })).rejects.toThrow(StoreMissingError);
    });

    it(`[${n}.1.5] upserts a new and an existing record`, async () => {
      await col.upsert('k3', { a: 1 });
      await col.upsert('k3', { a: 2 });
      expect((await col.get('k3'))?.value).toEqual({ a: 2 });
    });

    it(`[${n}.1.6] patches fields; removing a missing one is fine`, async () => {
      await col.patch('k1', { set: { 'nested.c': true, d: [1] }, unset: ['a', 'gone', 'x.y'] });
      expect((await col.get('k1'))?.value).toEqual({ nested: { b: 'x', c: true }, d: [1] });
      await expect(col.patch('nope', { set: { a: 1 } })).rejects.toThrow(StoreMissingError);
      await expect(col.patch('k1', { set: { a: 1 } }, { cas: '1' })).rejects.toThrow(
        StoreChangedError,
      );
    });

    it(`[${n}.1.7] removes a record; a missing one is refused`, async () => {
      await col.remove('k3');
      expect(await col.exists('k3')).toBe(false);
      await expect(col.remove('k3')).rejects.toThrow(StoreMissingError);
    });

    it(`[${n}.1.8] counts up a counter from its start`, async () => {
      expect(await col.increment('ctr', { initial: 100 })).toBe(100);
      expect(await col.increment('ctr')).toBe(101);
      expect(await col.increment('ctr', { delta: 5 })).toBe(106);
    });
  });

  describe(`[${n}.2] queries`, () => {
    beforeAll(async () => {
      await col.upsert('q:a', {
        t: 'q',
        n: 1,
        s: 'apple',
        b: true,
        tags: ['x', 'y'],
        o: { k: 1 },
        z: null,
      });
      await col.upsert('q:b', { t: 'q', n: 2, s: 'banana', b: false, tags: [], o: {} });
      await col.upsert('q:c', { t: 'q', n: 3, s: 'cherry', tags: ['y'] });
      await col.upsert('q:d', { t: 'q', n: '4', s: 'a*b?c' });
    });

    const q = { path: 't', op: 'eq', values: ['q'] } as const;

    it(`[${n}.2.1] null, undefined and booleans`, async () => {
      expect(await keys(q, { path: 'z', op: 'null' })).toEqual(['q:a']);
      expect(await keys(q, { path: 'b', op: 'not-null' })).toEqual(['q:a', 'q:b']);
      expect(await keys(q, { path: 'b', op: 'undefined' })).toEqual(['q:c', 'q:d']);
      expect(await keys(q, { path: 'z', op: 'not-undefined' })).toEqual(['q:a']);
      expect(await keys(q, { path: 'b', op: 'true' })).toEqual(['q:a']);
      expect(await keys(q, { path: 'b', op: 'false' })).toEqual(['q:b']);
    });

    it(`[${n}.2.2] equality skips missing fields, also for not-eq`, async () => {
      expect(await keys(q, { path: 'n', op: 'eq', values: [2] })).toEqual(['q:b']);
      expect(await keys(q, { path: 'b', op: 'not-eq', values: [true] })).toEqual(['q:b']);
      expect(await keys(q, { path: 'n', op: 'not-eq', values: [2] })).toEqual([
        'q:a',
        'q:c',
        'q:d',
      ]);
    });

    it(`[${n}.2.3] comparisons match only the value's type`, async () => {
      expect(await keys(q, { path: 'n', op: 'gt', values: [1] })).toEqual(['q:b', 'q:c']);
      expect(await keys(q, { path: 'n', op: 'gte', values: [2] })).toEqual(['q:b', 'q:c']);
      expect(await keys(q, { path: 'n', op: 'lt', values: [2] })).toEqual(['q:a']);
      expect(await keys(q, { path: 'n', op: 'lte', values: [2] })).toEqual(['q:a', 'q:b']);
      expect(await keys(q, { path: 'n', op: 'between', values: [2, 3] })).toEqual(['q:b', 'q:c']);
      expect(await keys(q, { path: 'n', op: 'not-between', values: [2, 3] })).toEqual(['q:a']);
      expect(await keys(q, { path: 'n', op: 'gte', values: ['0'] })).toEqual(['q:d']);
    });

    it(`[${n}.2.4] string operators`, async () => {
      expect(await keys(q, { path: 's', op: 'starts', values: ['b'] })).toEqual(['q:b']);
      expect(await keys(q, { path: 's', op: 'not-starts', values: ['b'] })).toEqual([
        'q:a',
        'q:c',
        'q:d',
      ]);
      expect(await keys(q, { path: 's', op: 'ends', values: ['rry'] })).toEqual(['q:c']);
      expect(await keys(q, { path: 's', op: 'not-ends', values: ['e'] })).toEqual([
        'q:b',
        'q:c',
        'q:d',
      ]);
      expect(await keys(q, { path: 's', op: 'contains', values: ['an'] })).toEqual(['q:b']);
      expect(await keys(q, { path: 's', op: 'not-contains', values: ['a'] })).toEqual(['q:c']);
      expect(await keys(q, { path: 's', op: 'starts', values: ['a*'] })).toEqual(['q:d']);
      expect(await keys(q, { path: 's', op: 'starts', values: ['a_'] })).toEqual([]);
    });

    it(`[${n}.2.5] patterns: wildcards over the whole string, or a regular expression`, async () => {
      expect(await keys(q, { path: 's', op: 'matches', values: ['b*a'] })).toEqual(['q:b']);
      expect(await keys(q, { path: 's', op: 'matches', values: ['?pple'] })).toEqual(['q:a']);
      expect(await keys(q, { path: 's', op: 'matches', values: ['/err/'] })).toEqual(['q:c']);
      expect(await keys(q, { path: 's', op: 'not-matches', values: ['*a*'] })).toEqual(['q:c']);
    });

    it(`[${n}.2.6] lists of values`, async () => {
      expect(await keys(q, { path: 's', op: 'in', values: ['apple', 'cherry'] })).toEqual([
        'q:a',
        'q:c',
      ]);
      expect(await keys(q, { path: 's', op: 'not-in', values: ['apple', 'cherry'] })).toEqual([
        'q:b',
        'q:d',
      ]);
    });

    it(`[${n}.2.7] arrays and objects`, async () => {
      expect(await keys(q, { path: 'tags', op: 'empty-array' })).toEqual(['q:b']);
      expect(await keys(q, { path: 'tags', op: 'not-empty-array' })).toEqual(['q:a', 'q:c']);
      expect(await keys(q, { path: 'tags', op: 'includes', values: ['x', 'y'] })).toEqual(['q:a']);
      expect(await keys(q, { path: 'tags', op: 'not-includes', values: ['x', 'y'] })).toEqual([
        'q:b',
        'q:c',
      ]);
      expect(await keys(q, { path: 'tags', op: 'intersects', values: ['y', 'w'] })).toEqual([
        'q:a',
        'q:c',
      ]);
      expect(await keys(q, { path: 'tags', op: 'not-intersects', values: ['x'] })).toEqual([
        'q:b',
        'q:c',
      ]);
      expect(await keys(q, { path: 'o', op: 'exists', values: ['k'] })).toEqual(['q:a']);
      expect(await keys(q, { path: 'o', op: 'not-exists', values: ['k'] })).toEqual(['q:b']);
      expect(await keys(q, { path: 'o.k', op: 'eq', values: [1] })).toEqual(['q:a']);
    });

    it(`[${n}.2.8] orders, pages and counts`, async () => {
      const found = await col.find({
        where: [q, { path: 'n', op: 'gte', values: [1] }],
        orderBy: [{ path: 'n', direction: 'desc' }],
        limit: 2,
        offset: 1,
        isConsistent: true,
      });
      expect(found.map((r) => r.key)).toEqual(['q:b', 'q:a']);
      expect(await col.count([q], { isConsistent: true })).toBe(4);
      expect(await col.count([q, { path: 'b', op: 'not-undefined' }], { isConsistent: true })).toBe(
        2,
      );
    });

    it(`[${n}.2.9] creates an index once`, async () => {
      const index = {
        name: `ix_${col.name}_t_n`,
        fields: ['t', 'n'],
        where: [{ path: 'b', op: 'undefined' as const }],
      };
      await col.ensureIndex(index);
      await col.ensureIndex(index);
    });

    it(`[${n}.2.10] any: one element of a list matches every condition, also nested`, async () => {
      await col.upsert('l:a', {
        t: 'l',
        lines: [
          { sku: 'a', qty: 1 },
          { sku: 'b', qty: 5, parts: [{ id: 'p1', ok: true }] },
        ],
      });
      await col.upsert('l:b', { t: 'l', lines: [{ sku: 'a', qty: 3 }, 'loose'] });
      await col.upsert('l:c', { t: 'l', lines: { sku: 'a', qty: 3 } });
      const l = { path: 't', op: 'eq', values: ['l'] } as const;
      const line = (...where: StoreWhere[]): StoreWhere => ({ any: 'lines', where });
      expect(await keys(l, line({ path: 'sku', op: 'eq', values: ['a'] }))).toEqual(['l:a', 'l:b']);
      // The same element, not one of each.
      expect(
        await keys(
          l,
          line({ path: 'sku', op: 'eq', values: ['a'] }, { path: 'qty', op: 'gt', values: [1] }),
        ),
      ).toEqual(['l:b']);
      expect(
        await keys(
          l,
          line(
            { path: 'sku', op: 'eq', values: ['b'] },
            { any: 'parts', where: [{ path: 'id', op: 'eq', values: ['p1'] }] },
          ),
        ),
      ).toEqual(['l:a']);
      expect(await keys(l, line({ path: 'parts', op: 'undefined' }))).toEqual(['l:a', 'l:b']);
      expect(
        await col.count([l, line({ path: 'qty', op: 'gte', values: [3] })], {
          isConsistent: true,
        }),
      ).toBe(2);
      await expect(col.find({ where: [{ any: 'lines', where: [] }] })).rejects.toThrow(
        DeveloperError,
      );
    });

    it(`[${n}.2.11] groups with values over numbers, HAVING, order, window and total`, async () => {
      await col.upsert('g:1', { t: 'g', c: 'x', n: 1, k: 'a' });
      await col.upsert('g:2', { t: 'g', c: 'x', n: 4 });
      await col.upsert('g:3', { t: 'g', c: 'y', n: 2 });
      await col.upsert('g:4', { t: 'g', c: 'y', n: '5' });
      await col.upsert('g:5', { t: 'g', c: 'z' });
      const where = [{ path: 't', op: 'eq', values: ['g'] }] as const;
      const values = [
        { as: 'lines', fn: 'count' },
        { as: 'total', fn: 'sum', path: 'n' },
        { as: 'mean', fn: 'avg', path: 'n' },
        { as: 'least', fn: 'min', path: 'n' },
        { as: 'most', fn: 'max', path: 'n' },
      ] as const;
      const all = await col.aggregate({
        where,
        groupBy: ['c'],
        values,
        orderBy: [{ by: 'c', direction: 'asc' }],
        isConsistent: true,
      });
      expect(all).toEqual({
        groups: [
          { keys: ['x'], values: { lines: 2, total: 5, mean: 2.5, least: 1, most: 4 } },
          { keys: ['y'], values: { lines: 2, total: 2, mean: 2, least: 2, most: 2 } },
          { keys: ['z'], values: { lines: 1, total: null, mean: null, least: null, most: null } },
        ],
        total: 3,
      });
      const having = await col.aggregate({
        where,
        groupBy: ['c'],
        values: [{ as: 'total', fn: 'sum', path: 'n' }],
        having: [{ as: 'total', op: 'gt', values: [2] }],
        isConsistent: true,
      });
      expect(having).toEqual({ groups: [{ keys: ['x'], values: { total: 5 } }], total: 1 });
      const page = await col.aggregate({
        where: [...where, { path: 'n', op: 'not-null' }],
        groupBy: ['c'],
        values: [{ as: 'total', fn: 'sum', path: 'n' }],
        orderBy: [{ by: 'total', direction: 'desc' }],
        limit: 1,
        offset: 1,
        isConsistent: true,
      });
      expect(page).toEqual({ groups: [{ keys: ['y'], values: { total: 2 } }], total: 2 });
      const whole = await col.aggregate({
        where,
        groupBy: [],
        values: [
          { as: 'lines', fn: 'count' },
          { as: 'tagged', fn: 'count', path: 'k' },
        ],
        isConsistent: true,
      });
      expect(whole).toEqual({ groups: [{ keys: [], values: { lines: 5, tagged: 1 } }], total: 1 });
      const none = await col.aggregate({
        where: [{ path: 't', op: 'eq', values: ['none'] }],
        groupBy: [],
        values: [{ as: 'lines', fn: 'count' }],
        isConsistent: true,
      });
      expect(none.groups).toEqual([{ keys: [], values: { lines: 0 } }]);
      await expect(
        col.aggregate({ groupBy: ['c'], values, having: [{ as: 'nope', op: 'gt', values: [1] }] }),
      ).rejects.toThrow(DeveloperError);
      await expect(
        col.aggregate({ groupBy: ['c'], values, orderBy: [{ by: 'n', direction: 'asc' }] }),
      ).rejects.toThrow(DeveloperError);
    });

    it(`[${n}.2.12] or: branches of AND lists, also with any and nested or`, async () => {
      await col.upsert('o:a', { t: 'o', owner: 'u1', lines: [{ sku: 'a' }] });
      await col.upsert('o:b', { t: 'o', owner: 'u2', shared: true });
      await col.upsert('o:c', { t: 'o', owner: 'u2', lines: [{ sku: 'b' }], s: 'xyz' });
      await col.upsert('o:d', { t: 'o', owner: 'u3' });
      const o = { path: 't', op: 'eq', values: ['o'] } as const;
      const owner = (id: string): StoreWhere => ({ path: 'owner', op: 'eq', values: [id] });
      expect(await keys(o, { or: [[owner('u1')], [{ path: 'shared', op: 'true' }]] })).toEqual([
        'o:a',
        'o:b',
      ]);
      // A branch is an AND list.
      expect(
        await keys(o, {
          or: [[owner('u2'), { path: 'shared', op: 'undefined' }], [owner('u3')]],
        }),
      ).toEqual(['o:c', 'o:d']);
      expect(
        await keys(o, {
          or: [
            [{ any: 'lines', where: [{ path: 'sku', op: 'eq', values: ['a'] }] }],
            [{ path: 's', op: 'ends', values: ['yz'] }],
          ],
        }),
      ).toEqual(['o:a', 'o:c']);
      // A nested or, beside other conditions.
      expect(
        await keys(
          o,
          { path: 'owner', op: 'not-eq', values: ['u3'] },
          {
            or: [[{ or: [[owner('u1')], [owner('u3')]] }], [{ path: 'shared', op: 'true' }]],
          },
        ),
      ).toEqual(['o:a', 'o:b']);
      expect(
        await col.count([o, { or: [[owner('u1')], [owner('u2')]] }], { isConsistent: true }),
      ).toBe(3);
      await expect(col.find({ where: [{ or: [[owner('u1')]] }] })).rejects.toThrow(DeveloperError);
      await expect(col.find({ where: [{ or: [[owner('u1')], []] }] })).rejects.toThrow(
        DeveloperError,
      );
    });

    it(`[${n}.2.13] select: only the paths asked for; lists whole, missing paths left out`, async () => {
      await col.upsert('p:a', {
        t: 'p',
        name: 'A',
        brand: { id: 'b1', name: 'Brand' },
        tags: [{ id: 'x' }],
        big: 'x'.repeat(100),
      });
      await col.upsert('p:b', { t: 'p', name: 'B' });
      const found = await col.find({
        where: [{ path: 't', op: 'eq', values: ['p'] }],
        orderBy: [{ path: 'name', direction: 'asc' }],
        select: ['name', 'brand.id', 'tags', 'nothing.here'],
        isConsistent: true,
      });
      expect(found.map((r) => [r.key, r.value])).toEqual([
        ['p:a', { name: 'A', brand: { id: 'b1' }, tags: [{ id: 'x' }] }],
        ['p:b', { name: 'B' }],
      ]);
      await expect(col.find({ select: ['bad path'] })).rejects.toThrow(DeveloperError);
    });

    it(`[${n}.2.14] select: nulls and types kept, nested paths, a shorter path wins`, async () => {
      await col.upsert('s:a', {
        t: 's',
        k: 1,
        nil: null,
        flag: false,
        num: 2.5,
        text: 'x "y" \\ z',
        deep: { a: { b: 1, c: [1, { d: 2 }] }, e: 'f' },
        scalar: 'top',
        list: [{ id: 1 }],
        empty: {},
      });
      await col.upsert('s:b', { t: 's', k: 2, deep: { e: null } });
      const found = await col.find({
        where: [{ path: 't', op: 'eq', values: ['s'] }],
        orderBy: [{ path: 'k', direction: 'asc' }],
        select: [
          'nil',
          'flag',
          'num',
          'text',
          'deep.a.c',
          'deep.e',
          'deep.missing',
          'deep.a.b',
          'deep.a',
        ],
        isConsistent: true,
      });
      expect(found.map((r) => r.value)).toEqual([
        {
          nil: null,
          flag: false,
          num: 2.5,
          text: 'x "y" \\ z',
          deep: { a: { b: 1, c: [1, { d: 2 }] }, e: 'f' },
        },
        { deep: { e: null } },
      ]);
      const none = await col.find({
        where: [{ path: 't', op: 'eq', values: ['s'] }],
        select: [],
        isConsistent: true,
      });
      expect(none.map((r) => r.value)).toEqual([{}, {}]);
    });

    it(`[${n}.2.15] a list index over the elements is made once; intersects and includes answer`, async () => {
      await col.upsert('a:a', { t: 'a', acl: { tokens: ['r~1', 'r~2'] } });
      await col.upsert('a:b', { t: 'a', acl: { tokens: ['r~3'] } });
      await col.upsert('a:c', { t: 'a', acl: {} });
      const index = { name: `ix_${col.name}_acl_tokens`, fields: ['acl.tokens'], isList: true };
      await col.ensureIndex(index);
      await col.ensureIndex(index);
      const a = { path: 't', op: 'eq', values: ['a'] } as const;
      expect(
        await keys(a, { path: 'acl.tokens', op: 'intersects', values: ['r~2', 'r~3'] }),
      ).toEqual(['a:a', 'a:b']);
      expect(await keys(a, { path: 'acl.tokens', op: 'intersects', values: ['r~9'] })).toEqual([]);
      expect(await keys(a, { path: 'acl.tokens', op: 'includes', values: ['r~1', 'r~2'] })).toEqual(
        ['a:a'],
      );
      expect(await keys(a, { path: 'acl.tokens', op: 'not-intersects', values: ['r~1'] })).toEqual([
        'a:b',
      ]);
      await col.upsert('a:d', { t: 'a', acl: { tokens: ['r~2'] } });
      expect(await keys(a, { path: 'acl.tokens', op: 'intersects', values: ['r~2'] })).toEqual([
        'a:a',
        'a:d',
      ]);
    });

    it(`[${n}.2.16] a pattern's % _ and \\ match only themselves, * and ? any text`, async () => {
      await col.upsert('w:a', { t: 'w', s: 'a%b' });
      await col.upsert('w:b', { t: 'w', s: 'axxb' });
      await col.upsert('w:c', { t: 'w', s: 'a_b' });
      await col.upsert('w:d', { t: 'w', s: 'a\\b' });
      const w = { path: 't', op: 'eq', values: ['w'] } as const;
      const matching = (pattern: string): Promise<string[]> =>
        keys(w, { path: 's', op: 'matches', values: [pattern] });
      expect(await matching('a%b')).toEqual(['w:a']);
      expect(await matching('a_b')).toEqual(['w:c']);
      expect(await matching('a\\b')).toEqual(['w:d']);
      expect(await matching('a?b')).toEqual(['w:a', 'w:c', 'w:d']);
      expect(await matching('a*b')).toEqual(['w:a', 'w:b', 'w:c', 'w:d']);
      expect(await matching('%')).toEqual([]);
      expect(await keys(w, { path: 's', op: 'not-matches', values: ['a_b'] })).toEqual([
        'w:a',
        'w:b',
        'w:d',
      ]);
    });
  });

  describe(`[${n}.3] transactions`, () => {
    it(`[${n}.3.1] commits every write of the work`, async (ctx) => {
      // A replica without transactions (ClickHouse) is written by one writer, never in one.
      if (!col.store.capabilities.hasTransactions) {
        ctx.skip();
      }
      await col.store.transaction(async (tx) => {
        await tx.insert(col, 't1', { v: 1 });
        await tx.insert(col, 't2', { v: 2 });
        const read = await tx.get(col, 'k2');
        if (read !== undefined) {
          await tx.replace(col, read, { a: 'tx' });
        }
      });
      expect((await col.getMany(['t1', 't2'])).map((r) => r?.value)).toEqual([{ v: 1 }, { v: 2 }]);
      expect((await col.get('k2'))?.value).toEqual({ a: 'tx' });
    });

    it(`[${n}.3.2] a failing write rolls back the others and comes out as it was`, async (ctx) => {
      if (!col.store.capabilities.hasTransactions) {
        ctx.skip();
      }
      const error = await col.store
        .transaction(async (tx) => {
          await tx.insert(col, 't3', { v: 3 });
          const read = await tx.get(col, 't1');
          if (read !== undefined) {
            await tx.remove(col, read);
          }
          await tx.insert(col, 't2', { v: 'again' });
        })
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(StoreExistsError);
      expect(await col.exists('t3')).toBe(false);
      expect(await col.exists('t1')).toBe(true);
    });

    it(`[${n}.3.3] a failed transaction keeps the writes others made meanwhile`, async (ctx) => {
      if (!col.store.capabilities.hasTransactions) {
        ctx.skip();
      }
      await col.insert('o1', { v: 1 });
      const error = await col.store
        .transaction(async (tx) => {
          await tx.insert(col, 't4', { v: 4 });
          // Another caller writes outside the transaction before it fails.
          await col.remove('o1');
          await col.insert('o2', { v: 2 });
          await tx.insert(col, 't2', { v: 'again' });
        })
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(StoreExistsError);
      expect(await col.exists('t4')).toBe(false);
      expect(await col.exists('o1')).toBe(false);
      expect(await col.exists('o2')).toBe(true);
    });

    it(`[${n}.3.4] an error of the work's own comes out as it was thrown, never as a store error`, async (ctx) => {
      if (!col.store.capabilities.hasTransactions) {
        ctx.skip();
      }
      // A mistake of the work, after a write: it rolls back, the error stays the work's.
      const own = new TypeError('not a store error');
      const error = await col.store
        .transaction(async (tx) => {
          await tx.insert(col, 't5', { v: 5 });
          throw own;
        })
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(error).toBe(own);
      expect(await col.exists('t5')).toBe(false);
    });
  });

  describe(`[${n}.4] checks and failures`, () => {
    it(`[${n}.4.1] refuses invalid keys, paths and conditions`, async () => {
      await expect(col.get('')).rejects.toThrow(DeveloperError);
      await expect(col.find({ where: [{ path: 'a b', op: 'null' }] })).rejects.toThrow(
        DeveloperError,
      );
      await expect(col.find({ where: [{ path: 'a', op: 'eq' }] })).rejects.toThrow(DeveloperError);
      await expect(
        col.find({ where: [{ path: 'a', op: 'gt', values: [1, 'x'] }] }),
      ).rejects.toThrow(DeveloperError);
      await expect(col.find({ limit: -1 })).rejects.toThrow(DeveloperError);
      await expect(col.increment('c', { delta: 0 })).rejects.toThrow(DeveloperError);
    });

    it(`[${n}.4.2] answers a ping while connected`, async () => {
      await expect(col.store.ping()).resolves.toBeUndefined();
    });

    it(
      `[${n}.4.3] fails with StoreUnavailableError once closed`,
      async () => {
        await target?.dispose?.();
        target = { collection: col };
        await col.store.close();
        await expect(col.get('k1')).rejects.toThrow(StoreUnavailableError);
        await expect(col.store.ping()).rejects.toThrow(StoreUnavailableError);
      },
      SETUP_MS,
    );

    it(`[${n}.4.4] refuses paths through __proto__, constructor or prototype`, async () => {
      for (const segment of ['__proto__', 'constructor', 'prototype']) {
        await expect(col.patch('k1', { set: { [`${segment}.polluted`]: 1 } })).rejects.toThrow(
          DeveloperError,
        );
        await expect(col.patch('k1', { set: { [`a.${segment}`]: 1 } })).rejects.toThrow(
          DeveloperError,
        );
        await expect(col.patch('k1', { unset: [`${segment}.x`] })).rejects.toThrow(DeveloperError);
        await expect(col.find({ where: [{ path: `${segment}.x`, op: 'null' }] })).rejects.toThrow(
          DeveloperError,
        );
      }
      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    });
  });
}

/**
 * Unique indexes, for every driver: `entityStoreUniqueSuite(2, 5, create)` after `entityStoreSuite`,
 * on a collection of its own. A store with `hasUniqueIndexes` must enforce them; one without must
 * refuse them.
 */
export function entityStoreUniqueSuite(
  file: number,
  section: number,
  create: EntityStoreSuiteFactory,
): void {
  const id = `${String(file)}.${String(section)}`;
  let target: EntityStoreSuiteTarget | undefined;
  let col: StoreCollection;
  const hasUnique = (): boolean => col.store.capabilities.hasUniqueIndexes;
  const indexOf = async (call: Promise<unknown>): Promise<unknown> => {
    const error = await call.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(StoreExistsError);
    return (error as StoreExistsError).params['index'];
  };

  describe(`[${id}] unique indexes`, () => {
    beforeAll(async () => {
      target = await create(`unique_${String(process.pid)}_${String(Date.now())}`);
      col = target.collection;
    }, SETUP_MS);

    afterAll(async () => {
      if (target === undefined) {
        return;
      }
      await target.dispose?.();
      await col.store.close();
    }, SETUP_MS);

    const code = (): string => `ux_${col.name}_code`;
    const scopeSku = (): string => `ux_${col.name}_scope_sku`;

    it(`[${id}.1] a second record with the values fails with the index; missing values and records outside the condition do not count`, async (ctx) => {
      if (!hasUnique()) {
        ctx.skip();
      }
      const index = {
        name: code(),
        fields: ['code'],
        unique: true,
        where: [{ path: 'trashedAt', op: 'undefined' as const }],
      };
      await col.ensureIndex(index);
      await col.ensureIndex(index);
      await col.insert('a', { code: 'x' });
      expect(await indexOf(col.insert('b', { code: 'x' }))).toBe(code());
      expect(await col.exists('b')).toBe(false);
      await col.insert('c', { other: 1 });
      await col.insert('d', { other: 2 });
      await col.insert('t', { code: 'x', trashedAt: '2026-11-07' });
    });

    it(`[${id}.2] replace, patch and upsert are checked too`, async (ctx) => {
      if (!hasUnique()) {
        ctx.skip();
      }
      await col.insert('e', { code: 'y' });
      expect(await indexOf(col.replace('e', { code: 'x' }))).toBe(code());
      expect(await indexOf(col.patch('e', { set: { code: 'x' } }))).toBe(code());
      expect(await indexOf(col.upsert('f', { code: 'x' }))).toBe(code());
      expect((await col.get('e'))?.value).toEqual({ code: 'y' });
      await col.replace('e', { code: 'y', more: true });
    });

    it(`[${id}.3] a transaction that breaks it writes nothing`, async (ctx) => {
      if (!hasUnique() || !col.store.capabilities.hasTransactions) {
        ctx.skip();
      }
      const error = await col.store
        .transaction(async (tx) => {
          await tx.insert(col, 'g1', { code: 'w' });
          await tx.insert(col, 'g2', { code: 'x' });
        })
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(StoreExistsError);
      expect((error as StoreExistsError).params['index']).toBe(code());
      expect(await col.getMany(['g1', 'g2'])).toEqual([undefined, undefined]);
    });

    it(`[${id}.4] several fields are unique together`, async (ctx) => {
      if (!hasUnique()) {
        ctx.skip();
      }
      await col.ensureIndex({ name: scopeSku(), fields: ['scope', 'sku'], unique: true });
      await col.insert('h', { scope: 1, sku: 'z' });
      await col.insert('i', { scope: 2, sku: 'z' });
      await col.insert('n', { sku: 'z' });
      expect(await indexOf(col.insert('j', { scope: 1, sku: 'z' }))).toBe(scopeSku());
    });

    it(`[${id}.5] a removed record frees its values`, async (ctx) => {
      if (!hasUnique()) {
        ctx.skip();
      }
      await col.remove('a');
      await col.insert('b', { code: 'x' });
    });

    it(`[${id}.6] an index the records already break is not made`, async (ctx) => {
      if (!hasUnique()) {
        ctx.skip();
      }
      await col.insert('k', { dup: 1 });
      await col.insert('l', { dup: 1 });
      await expect(
        col.ensureIndex({ name: `ux_${col.name}_dup`, fields: ['dup'], unique: true }),
      ).rejects.toThrow(StoreExistsError);
      await col.insert('m', { dup: 1 });
    });

    it(`[${id}.7] a store without unique indexes refuses one`, async (ctx) => {
      if (hasUnique()) {
        ctx.skip();
      }
      await expect(
        col.ensureIndex({ name: `ux_${col.name}_code`, fields: ['code'], unique: true }),
      ).rejects.toThrow(DeveloperError);
    });
  });
}
