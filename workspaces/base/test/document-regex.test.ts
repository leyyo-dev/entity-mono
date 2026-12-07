import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { DocumentRegexLimitError, documents } from '@leyyo/document';
import { DocumentMemory } from '@leyyo/document/testing';
import { Entity, Filterable, InvalidFilterError, repositories } from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { recordStores, StoreRegexLimitError } from '@leyyo/record';
import {
  DocumentRecordStore,
  DocumentRecordStoreSetup,
  type DocumentRecordStoreOptions,
} from '@leyyo/record-document';

// The regular expressions of a filter on a document store: the field must allow them, and the
// store's match limit comes back as InvalidFilterError of the repository.

/** The adapter on the memory document store, as the database adapters are on theirs. */
class MemoryAdapter extends DocumentRecordStore<DocumentMemory> {
  static create(name?: string): DocumentRecordStoreSetup<MemoryAdapter, DocumentMemory> {
    return new DocumentRecordStoreSetup(name, (o, n) => new MemoryAdapter(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentRecordStoreOptions<DocumentMemory>>>,
  ) {
    super('memory', name, options.store, DocumentMemory);
  }
}

describe('regular expressions of callers', () => {
  @Entity('test.entity.document.Tag', { mode: 'current' })
  class Tag {
    @Field('leyyo.core.PlainText')
    id!: string;
    @Field('leyyo.core.PlainText')
    @Filterable({ isRegex: true })
    name!: string;
    @Field('leyyo.core.PlainText')
    @Filterable()
    note!: string;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    recordStores.$testReset();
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
  test('[entity-t748] list and report answer the match limit of the store as InvalidFilterError', async () => {
    const store = DocumentMemory.create('limit-doc').configure({}).attach();
    await MemoryAdapter.create().store(store).attach().connect();
    const tags = repoOf(Tag, { collection: 'tags', ids: 'given' });
    await tags.insert({ id: 't1', name: 'alpha', note: 'a' });
    const proto = Object.getPrototypeOf(store.collection('tags')) as {
      find: () => unknown;
      aggregate: () => unknown;
    };
    vi.spyOn(proto, 'find').mockRejectedValue(new DocumentRegexLimitError({ collection: 'tags' }));
    vi.spyOn(proto, 'aggregate').mockRejectedValue(
      new DocumentRegexLimitError({ collection: 'tags' }),
    );
    const where = [{ name: 'name', op: 'matches' as const, values: ['/^a*a?a?b$/'] }];
    const isInvalid = (e: unknown): boolean =>
      e instanceof InvalidFilterError &&
      e.params['entity'] === 'test.entity.document.Tag' &&
      e.$causes.some((c) => c instanceof StoreRegexLimitError);
    await assert.rejects(tags.list({ where }), isInvalid);
    await assert.rejects(tags.report({ where, values: [{ as: 'n', fn: 'count' }] }), isInvalid);
  });
});
