import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  Filterable,
  InvalidPageTokenError,
  repositories,
  Sortable,
  type Repo,
} from '@leyyo/entity';
import type { FilterRequest } from '@leyyo/entity-types';
import { repoOf } from '@leyyo/entity/testing';
import { recordStores } from '@leyyo/record';

// Lists paged by page tokens (Google AIP-158, the leyyo rule pag.7; entity-36): keyset over the
// sort and the id.

@Entity('test.page-token.Item', { mode: 'current' })
class TokenItem {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  @Sortable()
  group!: string;
  @Field('number')
  @Filterable()
  @Sortable()
  price!: number;
  @Field('number | undefined')
  @Sortable()
  rank?: number;
}

@Entity('test.page-token.Mixed', { mode: 'current' })
class MixedItem {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('unknown')
  @Sortable()
  rank?: unknown;
}

let items: Repo<TokenItem>;
/** The groups and prices, with ties on both, so the id decides between equal keys. */
const ROWS: readonly [string, number][] = [
  ['a', 3],
  ['a', 3],
  ['a', 1],
  ['b', 5],
  ['b', 5],
  ['b', 2],
  ['c', 4],
];
const MIXED: FilterRequest = {
  orderBy: [
    { name: 'group', direction: 'asc' },
    { name: 'price', direction: 'desc' },
  ],
};

/**
 * Every page of a list by page token, as ids; the first page is counted when `isCounted`, the
 * pages read by a token never are.
 */
async function walk(request: FilterRequest, limit: number, isCounted = false): Promise<string[][]> {
  const pages: string[][] = [];
  let pageToken: string | undefined;
  for (;;) {
    const page = await items.list(request, {
      limit,
      isConsistent: true,
      ...(pageToken === undefined ? { shouldCount: isCounted } : { pageToken }),
    });
    pages.push(page.items.map((d) => d.id));
    if (pageToken === undefined && isCounted) {
      assert.equal(page.pagination.more, undefined);
      assert.equal(page.pagination.total, ROWS.length);
    } else {
      assert.equal(page.pagination.total, undefined);
    }
    if (page.pagination.nextPageToken === undefined) {
      assert.ok(page.pagination.more !== true);
      return pages;
    }
    assert.ok(page.pagination.more !== false);
    pageToken = page.pagination.nextPageToken;
  }
}

/** The page token after the first page of `request`. */
async function firstToken(request: FilterRequest): Promise<string> {
  const page = await items.list(request, { limit: 2, shouldCount: false, isConsistent: true });
  assert.ok(page.pagination.nextPageToken !== undefined);
  return page.pagination.nextPageToken;
}

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1', language: () => 'en', isolation: {} });
  items = repoOf(TokenItem, { collection: 'page_token_items' });
  for (const [group, price] of ROWS) {
    await items.insert({ group, price });
  }
});

afterAll(() => {
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('lists by page token', () => {
  test('[entity-t928] a page token walks a mixed sort with ties page by page, like the counted list', async () => {
    const all = await items.list(
      {
        orderBy: [...(MIXED.orderBy ?? []), { name: 'id', direction: 'asc' }],
      },
      { limit: 100, isConsistent: true },
    );
    const expected = all.items.map((d) => d.id);
    assert.equal(expected.length, ROWS.length);
    for (const limit of [1, 2, 3]) {
      for (const isCounted of [false, true]) {
        const pages = await walk(MIXED, limit, isCounted);
        testMatch.same(pages.flat(), expected);
        assert.ok(pages.every((p) => p.length > 0 && p.length <= limit));
      }
    }
    // The order itself: groups up, prices down, the id between equal ones.
    testMatch.same(
      all.items.map((d) => [d.group, d.price]),
      [
        ['a', 3],
        ['a', 3],
        ['a', 1],
        ['b', 5],
        ['b', 5],
        ['b', 2],
        ['c', 4],
      ],
    );
  });

  test('[entity-t929] the last page has no token; without a sort the id orders the pages', async () => {
    const page = await items.list(
      {},
      { limit: ROWS.length, shouldCount: false, isConsistent: true },
    );
    testMatch.same(page.pagination, { limit: ROWS.length, offset: 0, more: false });
    const ids = page.items.map((d) => d.id);
    testMatch.same(ids, [...ids].sort());
    testMatch.same((await walk({}, 4)).flat(), ids);
    // A filter narrows every page of the walk alike.
    const pages = await walk({ ...MIXED, where: [{ name: 'group', op: 'eq', values: ['b'] }] }, 2);
    testMatch.same(
      pages.map((p) => p.length),
      [2, 1],
    );
  });

  test('[entity-t930] a token that is not one, or one of another sort, is InvalidPageTokenError (400)', async () => {
    const refused = (problem: string): object =>
      testMatch.error({
        name: 'InvalidPageTokenError',
        params: { entity: 'test.page-token.Item', problem },
      });
    const notOne = refused('it is not a page token of a list');
    const token = await firstToken(MIXED);
    const { f } = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as { f: string };
    const made = (json: object): string => Buffer.from(JSON.stringify(json)).toString('base64url');
    for (const pageToken of [
      'x!y',
      Buffer.from('not json').toString('base64url'),
      made({ o: ['group', '-price', 'id'], f }),
      made({ o: ['group', '-price', 'id'], k: ['a', 3, 'x'] }),
      made({ o: ['group', '-price', 'id'], f, k: ['a', 3] }),
      made({ o: ['group', '-price', 'id'], f, k: ['a', 3, true] }),
      made({ o: ['group', '-price', 'id'], f, k: ['a', '3', 'x'] }),
      'a'.repeat(5000),
    ]) {
      await assert.rejects(items.list(MIXED, { pageToken }), notOne, pageToken.slice(0, 40));
    }
    await assert.rejects(
      items.list({ orderBy: [{ name: 'group', direction: 'asc' }] }, { pageToken: token }),
      refused('it was made for another sort'),
    );
    await assert.rejects(
      items.list(
        {
          orderBy: [
            { name: 'group', direction: 'desc' },
            { name: 'price', direction: 'desc' },
          ],
        },
        { pageToken: token },
      ),
      refused('it was made for another sort'),
    );
    const error = await items.list(MIXED, { pageToken: 'x!y' }).catch((e: unknown) => e);
    assert.ok(error instanceof InvalidPageTokenError);
    assert.equal(error.params['$status'], 400);
  });

  test('[entity-t931] a page token takes no offset, and a report takes no token', async () => {
    const token = await firstToken(MIXED);
    await assert.rejects(
      items.list(MIXED, { pageToken: token, offset: 2 }),
      testMatch.error({
        name: 'InvalidPageTokenError',
        params: { problem: 'a page token takes no offset' },
      }),
    );
    // An offset of 0, as a route sends without one, is no offset.
    const page = await items.list(MIXED, { pageToken: token, offset: 0, isConsistent: true });
    assert.equal(page.items.length, 5);
    await assert.rejects(
      items.report({ values: [{ as: 'n', fn: 'count' }] }, { pageToken: token }),
      testMatch.error({
        name: 'InvalidPageTokenError',
        params: { problem: 'a report pages by offset' },
      }),
    );
  });

  test('[entity-t932] a record without a value in a sort key gives a token too, and the pages go on', async () => {
    const sorted: FilterRequest = { orderBy: [{ name: 'rank', direction: 'asc' }] };
    const page = await items.list(sorted, { limit: 2, shouldCount: false, isConsistent: true });
    assert.equal(page.pagination.more, true);
    assert.ok(page.pagination.nextPageToken !== undefined);
    const all = await items.list(sorted, { limit: 100, isConsistent: true });
    for (const isCounted of [false, true]) {
      testMatch.same(
        (await walk(sorted, 2, isCounted)).flat(),
        all.items.map((d) => d.id),
      );
    }
  });

  test('[entity-t1126] pages go on past null, missing and boolean sort keys, up and down, and end', async () => {
    const mixed = repoOf(MixedItem, { collection: 'page_token_mixed', ids: 'given' });
    const values: unknown[] = [null, 2, undefined, true, null, 1, undefined, false, null];
    for (const [at, rank] of values.entries()) {
      await mixed.insert({ id: `m${String(at)}`, ...(rank === undefined ? {} : { rank }) });
    }
    for (const direction of ['asc', 'desc'] as const) {
      const request: FilterRequest = { orderBy: [{ name: 'rank', direction }] };
      const all = (await mixed.list(request, { limit: 100, isConsistent: true })).items;
      assert.equal(all.length, values.length);
      const got: unknown[] = [];
      let pageToken: string | undefined;
      do {
        const page = await mixed.list(request, {
          limit: 2,
          isConsistent: true,
          shouldCount: false,
          ...(pageToken === undefined ? {} : { pageToken }),
        });
        got.push(...page.items.map((d) => d['id']));
        pageToken = page.pagination.nextPageToken;
        assert.equal(page.pagination.more, pageToken !== undefined);
      } while (pageToken !== undefined && got.length <= values.length);
      testMatch.same(
        got,
        all.map((d) => d['id']),
      );
    }
  });

  test('[entity-t1127] a token without the key of its record, as an earlier version wrote it, is refused', async () => {
    const token = await firstToken(MIXED);
    const old = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    assert.ok(Reflect.deleteProperty(old, 'r') && old['k'] !== undefined);
    const pageToken = Buffer.from(JSON.stringify(old), 'utf8').toString('base64url');
    await assert.rejects(items.list(MIXED, { limit: 2, pageToken }), InvalidPageTokenError);
  });

  test('[entity-t933] a page token holds the sort, the shape of the filters and the keys of the last record', async () => {
    const page = await items.list(MIXED, { limit: 2, shouldCount: false, isConsistent: true });
    const next = page.pagination.nextPageToken ?? '';
    const last = page.items[1];
    assert.ok(last !== undefined);
    testMatch.like(JSON.parse(Buffer.from(next, 'base64url').toString('utf8')), {
      o: ['group', '-price', 'id'],
      f: testMatch.text(/^[A-Za-z0-9_-]{22}$/),
      k: [last.group, last.price, last.id],
    });
    // `select` leaves the sort keys out of the records, not out of the token.
    const cut = await items.list(MIXED, {
      limit: 2,
      shouldCount: false,
      isConsistent: true,
      select: ['group'],
    });
    assert.equal(cut.pagination.nextPageToken, next);
    assert.equal(cut.items[1]?.price, undefined);
  });

  test('[entity-t939] a counted list gives the token of its next page too, none on the last page', async () => {
    const page = await items.list(MIXED, { limit: 3, isConsistent: true });
    assert.equal(page.pagination.total, ROWS.length);
    assert.ok(page.pagination.nextPageToken !== undefined);
    // A page read by an offset gives one too, after its own last record.
    const middle = await items.list(MIXED, { limit: 3, offset: 3, isConsistent: true });
    assert.ok(middle.pagination.nextPageToken !== undefined);
    const after = await items.list(MIXED, {
      limit: 3,
      pageToken: middle.pagination.nextPageToken,
      isConsistent: true,
    });
    testMatch.same(after.pagination, { limit: 3, offset: 0, more: false });
    assert.equal(after.items.length, 1);
    const last = await items.list(MIXED, { limit: 3, offset: 6, isConsistent: true });
    testMatch.same(last.pagination, { limit: 3, offset: 6, total: ROWS.length });
  });

  test('[entity-t940] a page token is refused with other filters or another search', async () => {
    const narrowed: FilterRequest = { ...MIXED, where: [{ name: 'price', op: 'gt', values: [1] }] };
    const page = await items.list(narrowed, { limit: 2, isConsistent: true });
    const token = page.pagination.nextPageToken;
    assert.ok(token !== undefined);
    const refused = testMatch.error({
      name: 'InvalidPageTokenError',
      params: { problem: 'it was made for other filters or another search' },
    });
    await assert.rejects(items.list(MIXED, { pageToken: token }), refused);
    await assert.rejects(
      items.list(
        { ...MIXED, where: [{ name: 'price', op: 'gt', values: [2] }] },
        { pageToken: token },
      ),
      refused,
    );
    await assert.rejects(items.list({ ...narrowed, query: 'a' }, { pageToken: token }), refused);
    // The same filters page on.
    const next = await items.list(narrowed, { limit: 2, pageToken: token, isConsistent: true });
    assert.equal(next.items.length, 2);
  });
});
