import { afterEach, describe, expect, it } from 'vitest';
import { DeveloperError, Field } from '@leyyo/core';
import { DocumentScanLimitError, documents } from '@leyyo/document';
import { MemoryDocumentStore } from '@leyyo/document/testing';
import { Entity, entityContext, Filterable, Repo, repositories } from '@leyyo/entity';

@Entity('test.store.Note', { mode: 'current' })
class Note {
  @Field('text') id!: string;
  @Field('text') @Filterable() title!: string;
}

class NoteRepo extends Repo {
  constructor() {
    super(Note, { collection: 'notes' });
  }
}

afterEach(() => {
  documents.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[13.1] a store without transactions', () => {
  it('[13.1.1] fails with a developer error on the first use, before any write', async () => {
    await MemoryDocumentStore.create().attach().connect();
    const store = documents.get('default') as MemoryDocumentStore;
    Object.defineProperty(store, 'capabilities', {
      get: () => ({ hasUniqueIndexes: false, hasTransactions: false, hasDateType: false }),
    });
    entityContext.use({ user: () => 'u1', language: () => 'en', isolation: {} });
    const notes = new NoteRepo();
    const error = await notes.insert({ title: 'a' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeveloperError);
    expect((error as DeveloperError).code).toBe('leyyo.entity.no-transactions');
    expect((error as DeveloperError).params).toMatchObject({
      entity: 'test.store.Note',
      store: 'default',
      driver: 'memory',
    });
    expect(store.docs('notes').size).toBe(0);
    await expect(notes.list({})).rejects.toThrow(DeveloperError);
  });
});

describe('[13.2] queries the store cannot run', () => {
  it('[13.2.1] a scan past the store limit reaches the caller as DocumentScanLimitError', async () => {
    await MemoryDocumentStore.create().narrow().scanLimit(2).attach().connect();
    entityContext.use({ user: () => 'u1', language: () => 'en', isolation: {} });
    const notes = new NoteRepo();
    for (const title of ['a', 'b', 'c']) {
      await notes.insert({ title });
    }
    await expect(
      notes.list({ where: [{ name: 'title', op: 'eq', values: ['b'] }] }, { isConsistent: true }),
    ).rejects.toThrow(DocumentScanLimitError);
  });
});
