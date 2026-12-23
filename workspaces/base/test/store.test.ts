import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { container, DeveloperError, Field, token, type ErrorParams } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { Entity, entityContext, Filterable, Repo, repositories } from '@leyyo/entity';
import {
  recordStores,
  PooledRecordStore,
  StoreUnavailableError,
  storeCheck,
  storePatcher,
  type RecordConnectionScope,
  type StoreCapabilities,
  type StoreCollection,
} from '@leyyo/record';

@Entity('test.store.Note', { mode: 'current' })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  title!: string;
}

class NoteRepo extends Repo {
  constructor() {
    super(Note, { collection: 'notes' });
  }
}

afterEach(() => {
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('a store without transactions', () => {
  test('[entity-t387] fails with a developer error on the first use, before any write', async () => {
    await MemoryRecordStore.create().attach().connect();
    const store = recordStores.get('main') as MemoryRecordStore;
    Object.defineProperty(store, 'capabilities', {
      get: () => ({ hasUniqueIndexes: false, hasTransactions: false }),
    });
    entityContext.use({ user: () => 'u1', language: () => 'en', isolation: {} });
    const notes = new NoteRepo();
    const error = await testTool.rejectionOf(notes.insert({ title: 'a' }));
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.entity.no-transactions');
    testMatch.like(error.params, {
      entity: 'test.store.Note',
      store: 'main',
      driver: 'memory',
    });
    assert.equal(store.docs('notes').size, 0);
    await assert.rejects(notes.list({}), DeveloperError);
  });
});

describe('regular expressions in the process', () => {
  test('[entity-t721] an accepted expression at its worst runs in a time linear in the text on the memory store', async () => {
    // The most the bounds allow: an unbounded repeat and 16 ways to share the rest, never matching.
    const worst = ['/^a*a?a?a?a?b$/', `/a{0,15}${'a'.repeat(60)}b/`, '/^[^b]*a{0,7}a?b$/'];
    const long = 'a'.repeat(200_000);
    const started = performance.now();
    for (const pattern of worst) {
      assert.equal(storeCheck.test(pattern, long), false, pattern);
      assert.equal(storeCheck.test(pattern, `${long}b`), true, pattern);
    }
    const store = MemoryRecordStore.create().attach();
    await store.connect();
    const texts_ = store.collection('texts');
    await texts_.insert('long', { body: long });
    for (const pattern of worst) {
      const where = [
        { path: 'body', op: 'matches' as const, values: [pattern], isRegexAllowed: true },
      ];
      testMatch.same(await texts_.find({ where }), [], pattern);
    }
    // A backtracking engine would not end at all on this text; the bound is wide because the
    // run under coverage, beside other suites, takes several seconds.
    assert.ok(performance.now() - started < 30_000, 'six runs over 200 000 characters');
    // The state machine answers as the engine of JavaScript does.
    const texts = ['', 'a', 'ab', 'alpha', 'a.b', 'a-b_c 12', 'x\ny', 'AB-12', 'aaaa', 'b', ' 7 '];
    for (const source of [
      '',
      'a',
      '^a',
      'a$',
      '^a$',
      '^$',
      '^a*$',
      '^a+b?$',
      '^.+$',
      '.',
      '\\.',
      '\\d',
      '^\\D+$',
      '\\s\\d\\s',
      '^\\w+$',
      '\\W',
      '^\\S*$',
      '[a-c]{2}',
      '^[^a]',
      '[-a]',
      '[a\\-z]b',
      '[\\d_]',
      '^[A-Z]{2}-\\d{1,3}$',
      'a{0}b',
      'a{2,}',
      'a?a?a',
      'l.?h',
      '\\$',
      'a\\+',
    ]) {
      const expression = new RegExp(source);
      for (const text of texts) {
        // `a{2,}` and the like without ^ are outside the subset: they run on the engine itself.
        assert.equal(
          storeCheck.test(`/${source}/`, text),
          expression.test(text),
          `${source} on ${text}`,
        );
      }
    }
    // An expression of the service's own code is not narrowed.
    assert.equal(storeCheck.test('/^(al|ga)/', 'gamma'), true);
  }, 60_000);
});

describe('patches applied in memory', () => {
  test('[entity-t388] set creates paths and replaces a parent that is no object; unset removes', () => {
    const value = { a: 1, b: { c: 2, d: 3 }, e: 'text' };
    const next = storePatcher.apply(value, {
      set: { 'b.c': 5, 'e.f': true, 'g.h': 'new' },
      unset: ['b.d', 'x.y'],
    });
    testMatch.same(next, { a: 1, b: { c: 5 }, e: { f: true }, g: { h: 'new' } });
    // A copy: the record itself stays as it was.
    testMatch.same(value, { a: 1, b: { c: 2, d: 3 }, e: 'text' });
  });

  test('[entity-t389] a path into a prototype is refused, never walked', () => {
    for (const patch of [
      { set: { '__proto__.polluted': true } },
      { unset: ['constructor.prototype'] },
    ]) {
      assert.throws(() => storePatcher.apply({}, patch), DeveloperError);
    }
    assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  });
});

/** A connection of a pool of another package. */
class TestConnection {
  isConnected = false;
  pings = 0;
  async connect(): Promise<void> {
    await Promise.resolve();
    this.isConnected = true;
  }
  async ping(): Promise<void> {
    await Promise.resolve();
    this.pings++;
  }
}

/** A connection that cannot be reached. */
class DownConnection extends TestConnection {
  override async connect(): Promise<void> {
    await Promise.resolve();
    throw new Error('refused');
  }
}

/** The pool of that package, by name. */
const pool = new Map<string, unknown>();

class TestPooledStore extends PooledRecordStore<TestConnection> {
  constructor(given?: string | TestConnection | ReturnType<typeof token<TestConnection>>) {
    super('test', undefined, given, TestConnection);
  }
  get capabilities(): StoreCapabilities {
    return { hasUniqueIndexes: false, hasTransactions: false };
  }
  collection(): StoreCollection {
    throw new Error('not used');
  }
  async mapped<T>(params: ErrorParams, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      throw StoreUnavailableError.from(e, { store: this.name, ...params });
    }
  }
  protected lookup(name: string | undefined): unknown {
    return pool.get(name ?? 'main');
  }
  protected runTransaction<T>(): Promise<T> {
    throw new Error('not used');
  }
}

/** An adapter that runs on a client per request too. */
class PerRequestPooledStore extends TestPooledStore {
  protected override get connectionScopes(): readonly RecordConnectionScope[] {
    return ['process', 'request'];
  }
}

/** The key (`code`) of the developer error a call throws. */
async function keyOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (e) {
    return e instanceof DeveloperError ? (e as { code?: unknown }).code : e;
  }
  return undefined;
}

describe('a store over a connection of another pool', () => {
  afterEach(() => {
    pool.clear();
  });

  test('[entity-t390] finds the connection by name (main by default), opens it and never closes it', async () => {
    const main = new TestConnection();
    const other = new TestConnection();
    pool.set('main', main);
    pool.set('other', other);
    const store = new TestPooledStore();
    assert.equal(store.isConnected, false);
    await store.connect();
    assert.equal(store.native, main);
    assert.equal(main.isConnected, true);
    await store.ping();
    assert.equal(main.pings, 1);
    await store.close();
    assert.equal(store.isConnected, false);
    assert.equal(main.isConnected, true);
    const named = new TestPooledStore('other');
    await named.connect();
    assert.equal(named.native, other);
  });

  test('[entity-t391] takes a DI token or the connection itself', async () => {
    const given = new TestConnection();
    const key = token<TestConnection>('test.entity.store.PooledConnection');
    container.provide(key, { useValue: given });
    const byToken = new TestPooledStore(key);
    await byToken.connect();
    assert.equal(byToken.native, given);
    const itself = new TestPooledStore(new TestConnection());
    await itself.connect();
    assert.equal(itself.isConnected, true);
  });

  test('[entity-t392] native before connect and a connection of another class are developer errors', async () => {
    pool.set('main', {});
    const store = new TestPooledStore();
    assert.equal(await keyOf(() => store.native), 'leyyo.record.store.not-connected');
    assert.equal(await keyOf(() => store.connect()), 'leyyo.record.store.wrong-connection');
    pool.set('main', null);
    assert.equal(await keyOf(() => store.connect()), 'leyyo.record.store.wrong-connection');
  });

  test('[entity-t644] the store takes the connection scope of its connection and refuses one its adapter does not run', async () => {
    const unsaid = new TestConnection();
    pool.set('main', unsaid);
    const store = new TestPooledStore();
    assert.equal(store.connectionScope, 'process');
    await store.connect();
    assert.equal(store.isConnected, true);
    const perProcess = Object.assign(new TestConnection(), { connectionScope: 'process' as const });
    assert.equal(new TestPooledStore(perProcess).connectionScope, 'process');
    const perRequest = Object.assign(new TestConnection(), { connectionScope: 'request' as const });
    const refused = new TestPooledStore(perRequest);
    assert.equal(refused.connectionScope, 'request');
    await assert.rejects(
      refused.connect(),
      testMatch.error({
        code: 'leyyo.record.store.unsupported-scope',
        params: { connection: 'main', driver: 'test', scope: 'request', scopes: ['process'] },
      }),
    );
    assert.equal(refused.isConnected, false);
    assert.equal(perRequest.isConnected, false);
    const accepted = new PerRequestPooledStore(perRequest);
    await accepted.connect();
    assert.equal(accepted.isConnected, true);
    assert.equal(accepted.native, perRequest);
    assert.equal(MemoryRecordStore.create('scoped').attach().connectionScope, 'process');
  });

  test("[entity-t393] a connection that cannot open comes out through the adapter's mapping", async () => {
    pool.set('main', new DownConnection());
    const store = new TestPooledStore();
    await assert.rejects(store.connect(), StoreUnavailableError);
    assert.equal(store.isConnected, false);
  });
});

describe('the schema of a store', () => {
  afterEach(() => {
    recordStores.$testReset();
  });

  test('[entity-t752] connect makes no collection and no index; only ensureCollection and ensureIndex do', async () => {
    const store = MemoryRecordStore.create('lazy-schema').strictSchema(true).attach();
    await store.connect();
    const notes = store.collection('notes');
    testMatch.same(await notes.inspect(), { hasCollection: false, indexes: [] });
    await store.close();
    await store.connect();
    testMatch.same(await notes.inspect(), { hasCollection: false, indexes: [] });
    await notes.ensureCollection();
    testMatch.same(await notes.inspect(), { hasCollection: true, indexes: [] });
  });
});
