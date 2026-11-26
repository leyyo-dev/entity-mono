import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { container, DeveloperError, Field, token } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { documents, type DocumentBase } from '@leyyo/document';
import { DocumentMemory } from '@leyyo/document/testing';
import {
  Entity,
  entityStores,
  Filterable,
  InvalidFilterError,
  repositories,
  StoreUnavailableError,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { entityStoreSuite, entityStoreUniqueSuite } from '@leyyo/entity/testing/suite';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  type DocumentEntityStoreOptions,
} from '@leyyo/entity-document';

/** The adapter on the memory document store, as the database adapters are on theirs. */
class MemoryAdapter extends DocumentEntityStore<DocumentMemory> {
  static create(name?: string): DocumentEntityStoreSetup<MemoryAdapter, DocumentMemory> {
    return new DocumentEntityStoreSetup(name, (o, n) => new MemoryAdapter(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentEntityStoreOptions<DocumentMemory>>>,
  ) {
    super('memory', name, options.store, DocumentMemory);
  }
}

describe('on a memory document store', () => {
  const create = async (name: string) => {
    entityStores.$testReset();
    documents.$testReset();
    const prefix = name.replaceAll('_', '-');
    const store = DocumentMemory.create(`${prefix}-doc`).configure({}).attach();
    const adapter = MemoryAdapter.create(prefix).store(store).attach();
    await adapter.connect();
    return { collection: adapter.collection(name) };
  };
  entityStoreSuite(2, create);
  entityStoreUniqueSuite(2, 5, create);
});

describe('setup', () => {
  afterEach(() => {
    entityStores.$testReset();
    documents.$testReset();
  });

  test('[entity-t436] finds the document store by its name, connects it and maps its errors', async () => {
    const store = DocumentMemory.create('main').configure({}).attach();
    const adapter = MemoryAdapter.create().store('main').attach();
    assert.equal(adapter.isConnected, false);
    assert.throws(() => adapter.native, DeveloperError);
    await adapter.connect();
    assert.equal(store.isConnected, true);
    assert.equal(adapter.native, store);
    testMatch.same(adapter.capabilities, { hasUniqueIndexes: true, hasTransactions: true });
    await adapter.close();
    assert.equal(store.isConnected, true);
    await assert.rejects(adapter.collection('items').get('k'), StoreUnavailableError);
  });

  test('[entity-t437] a missing name or a store of another kind is a developer error', async () => {
    assert.equal(
      await testTool.rejectionCodeOf(() =>
        MemoryAdapter.create('none').store('missing').attach().connect(),
      ),
      'leyyo.document.not-found',
    );
    const key = token<DocumentMemory>('test.entity.document.NotAStore');
    container.provide(key, { useValue: {} as DocumentBase as DocumentMemory });
    assert.equal(
      await testTool.rejectionCodeOf(() =>
        MemoryAdapter.create('wrong').store(key).attach().connect(),
      ),
      'leyyo.entity.store.wrong-connection',
    );
  });
});

describe('regular expressions of callers', () => {
  @Entity('test.entity.document.Tag', { mode: 'current' })
  class Tag {
    @Field('leyyo.core.PlainText') id!: string;
    @Field('leyyo.core.PlainText') @Filterable({ isRegex: true }) name!: string;
    @Field('leyyo.core.PlainText') @Filterable() note!: string;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    entityStores.$testReset();
    documents.$testReset();
    repositories.$testReset();
  });

  test('[entity-t438] a field of @Filterable({ isRegex: true }) takes one; another field does not', async () => {
    const store = DocumentMemory.create('regex-doc').configure({}).attach();
    await MemoryAdapter.create().store(store).attach().connect();
    const tags = repoOf(Tag, { collection: 'tags', ids: 'given' });
    await tags.insert({ id: 't1', name: 'alpha', note: 'a' });
    await tags.insert({ id: 't2', name: 'beta', note: 'b' });
    // The document store refuses a regular expression its condition does not allow.
    const find = vi.spyOn(
      Object.getPrototypeOf(store.collection('tags')) as { find: () => unknown },
      'find',
    );
    const page = await tags.list(
      { where: [{ name: 'name', op: 'matches', values: ['/^al.*$/'] }] },
      { isConsistent: true },
    );
    testMatch.same(
      page.items.map((t) => t['id']),
      ['t1'],
    );
    assert.ok(
      JSON.stringify(find.mock.calls).includes(
        '{"path":"name","op":"matches","values":["/^al.*$/"],"isRegexAllowed":true}',
      ),
    );
    await assert.rejects(
      tags.list({ where: [{ name: 'note', op: 'matches', values: ['/^a$/'] }] }),
      InvalidFilterError,
    );
  });
});
