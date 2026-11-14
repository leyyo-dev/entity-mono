import { afterEach, describe, expect, it } from 'vitest';
import { DeveloperError, Field } from '@leyyo/core';
import { MemoryEntityStore } from '@leyyo/entity/testing';
import {
  Entity,
  entityContext,
  entityStores,
  Filterable,
  Repo,
  repositories,
  storePatcher,
} from '@leyyo/entity';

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
    const store = entityStores.get('main') as MemoryEntityStore;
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
      store: 'main',
      driver: 'memory',
    });
    expect(store.docs('notes').size).toBe(0);
    await expect(notes.list({})).rejects.toThrow(DeveloperError);
  });
});

describe('[13.2] patches applied in memory', () => {
  it('[13.2.1] set creates paths and replaces a parent that is no object; unset removes', () => {
    const value = { a: 1, b: { c: 2, d: 3 }, e: 'text' };
    const next = storePatcher.apply(value, {
      set: { 'b.c': 5, 'e.f': true, 'g.h': 'new' },
      unset: ['b.d', 'x.y'],
    });
    expect(next).toEqual({ a: 1, b: { c: 5 }, e: { f: true }, g: { h: 'new' } });
    // A copy: the record itself stays as it was.
    expect(value).toEqual({ a: 1, b: { c: 2, d: 3 }, e: 'text' });
  });

  it('[13.2.2] a path into a prototype is refused, never walked', () => {
    for (const patch of [
      { set: { '__proto__.polluted': true } },
      { unset: ['constructor.prototype'] },
    ]) {
      expect(() => storePatcher.apply({}, patch)).toThrow(DeveloperError);
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
});
