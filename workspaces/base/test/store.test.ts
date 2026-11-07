import { afterEach, describe, expect, it } from 'vitest';
import { DeveloperError, Field } from '@leyyo/core';
import { MemoryEntityStore } from '@leyyo/entity/testing';
import { Entity, entityContext, Filterable, Repo, repositories, entityStores } from '@leyyo/entity';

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
  entityStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[13.1] a store without transactions', () => {
  it('[13.1.1] fails with a developer error on the first use, before any write', async () => {
    await MemoryEntityStore.create().attach().connect();
    const store = entityStores.get('default') as MemoryEntityStore;
    Object.defineProperty(store, 'capabilities', {
      get: () => ({ hasUniqueIndexes: false, hasTransactions: false }),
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
