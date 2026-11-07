import { afterEach, describe, expect, it } from 'vitest';
import { container, DeveloperError, token } from '@leyyo/core';
import { documents, type DocumentStore } from '@leyyo/document';
import { MemoryDocumentStore } from '@leyyo/document/testing';
import { entityStores, StoreUnavailableError } from '@leyyo/entity';
import { entityStoreSuite, entityStoreUniqueSuite } from '@leyyo/entity/testing';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  type DocumentEntityStoreOptions,
} from '@leyyo/entity-document';

/** The adapter on the memory document store, as the database adapters are on theirs. */
class MemoryAdapter extends DocumentEntityStore<MemoryDocumentStore> {
  static create(name?: string): DocumentEntityStoreSetup<MemoryAdapter, MemoryDocumentStore> {
    return new DocumentEntityStoreSetup(name, (o, n) => new MemoryAdapter(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentEntityStoreOptions<MemoryDocumentStore>>>,
  ) {
    super('memory', name, options.store, MemoryDocumentStore);
  }
}

const codeOf = async (call: () => Promise<unknown>): Promise<unknown> =>
  call().then(
    () => undefined,
    (e: unknown) => (e as DeveloperError).code,
  );

describe('[2] on a memory document store', () => {
  const create = async (name: string) => {
    entityStores.$testReset();
    documents.$testReset();
    const prefix = name.replaceAll('_', '-');
    const store = MemoryDocumentStore.create(`${prefix}-doc`).attach();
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
    const store = MemoryDocumentStore.create('main').attach();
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
      await codeOf(() => MemoryAdapter.create('none').store('missing').attach().connect()),
    ).toBe('leyyo.document.not-found');
    const key = token<MemoryDocumentStore>('test.entity.document.NotAStore');
    container.provide(key, { useValue: {} as DocumentStore as MemoryDocumentStore });
    expect(await codeOf(() => MemoryAdapter.create('wrong').store(key).attach().connect())).toBe(
      'leyyo.entity.document.wrong-store',
    );
  });
});
