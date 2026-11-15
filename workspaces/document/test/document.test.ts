import { afterEach, describe, expect, it, vi } from 'vitest';
import { container, DeveloperError, Field, token } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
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
import { entityStoreSuite, entityStoreUniqueSuite, repoOf } from '@leyyo/entity/testing';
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

describe('[2] on a memory document store', () => {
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

describe('[3.1] setup', () => {
  afterEach(() => {
    entityStores.$testReset();
    documents.$testReset();
  });

  it('[3.1.1] finds the document store by its name, connects it and maps its errors', async () => {
    const store = DocumentMemory.create('main').configure({}).attach();
    const adapter = MemoryAdapter.create().store('main').attach();
    expect(adapter.isConnected).toBe(false);
    expect(() => adapter.native).toThrow(DeveloperError);
    await adapter.connect();
    expect(store.isConnected).toBe(true);
    expect(adapter.native).toBe(store);
    expect(adapter.capabilities).toEqual({ hasUniqueIndexes: true, hasTransactions: true });
    await adapter.close();
    expect(store.isConnected).toBe(true);
    await expect(adapter.collection('items').get('k')).rejects.toThrow(StoreUnavailableError);
  });

  it('[3.1.2] a missing name or a store of another kind is a developer error', async () => {
    expect(
      await testTool.rejectionCodeOf(() =>
        MemoryAdapter.create('none').store('missing').attach().connect(),
      ),
    ).toBe('leyyo.document.not-found');
    const key = token<DocumentMemory>('test.entity.document.NotAStore');
    container.provide(key, { useValue: {} as DocumentBase as DocumentMemory });
    expect(
      await testTool.rejectionCodeOf(() =>
        MemoryAdapter.create('wrong').store(key).attach().connect(),
      ),
    ).toBe('leyyo.entity.store.wrong-connection');
  });
});

describe('[3.2] regular expressions of callers', () => {
  @Entity('test.entity.document.Tag', { mode: 'current' })
  class Tag {
    @Field('text') id!: string;
    @Field('text') @Filterable({ isRegex: true }) name!: string;
    @Field('text') @Filterable() note!: string;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    entityStores.$testReset();
    documents.$testReset();
    repositories.$testReset();
  });

  it('[3.2.1] a field of @Filterable({ isRegex: true }) takes one; another field does not', async () => {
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
    expect(page.items.map((t) => t['id'])).toEqual(['t1']);
    expect(JSON.stringify(find.mock.calls)).toContain(
      '{"path":"name","op":"matches","values":["/^al.*$/"],"isRegexAllowed":true}',
    );
    await expect(
      tags.list({ where: [{ name: 'note', op: 'matches', values: ['/^a$/'] }] }),
    ).rejects.toBeInstanceOf(InvalidFilterError);
  });
});
