import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Field } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import type { Repo } from '@leyyo/entity';
import {
  Entity,
  entityContext,
  entityNames,
  entityStores,
  OutboxRelay,
  Relation,
  repositories,
  Unique,
  type OutboxEvent,
  type OutboxHandler,
} from '@leyyo/entity';
import { MemoryEntityStore, repoOf } from '@leyyo/entity/testing';

@Entity('test.keys.Country', { mode: 'current' })
class Country {
  @Field('text') id!: string;
  @Field('text') @Unique() code!: string;
}

@Entity('test.keys.Item', { isolation: ['tenant', 'region'], mode: 'current' })
class Item {
  @Field('text') id!: string;
  @Field('text') @Unique() code!: string;
}

@Entity('test.keys.Holder', { isolation: ['tenant', 'region'], mode: 'current' })
class Holder {
  @Field('text') id!: string;
  @Field('object') @Relation(() => Item, { onDelete: 'mark' }) item!: { id: string };
  @Field('object') @Relation(() => Country, { onDelete: 'mark' }) country!: { id: string };
}

let tenant = 't1';
let region = 'eu';
let store: MemoryEntityStore;
let countries: Repo;
let items: Repo;
// The keys of the id counters, as `collection/key`.
const counters: string[] = [];

/** The keys of a collection of the store, sorted. */
const keysOf = (collection: string): string[] => [...store.docs(collection).keys()].sort();

beforeAll(async () => {
  // A store without unique indexes, so the unique keys are documents too.
  store = MemoryEntityStore.create().uniqueIndexes(false).isolationKeys(true).attach();
  await store.connect();
  const increment = store.increment.bind(store);
  store.increment = (key, delta, initial) => {
    counters.push(key);
    return increment(key, delta, initial);
  };
  entityContext.use({
    user: () => 'u1',
    isolation: { tenant: () => tenant, region: () => region },
  });
  countries = repoOf(Country, { collection: 'countries' });
  items = repoOf(Item, { collection: 'items', ids: 'counter' });
  repoOf(Holder, { collection: 'holders' });
});

afterAll(async () => {
  await store.close();
  cache.$testReset();
  entityStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[19.1] keys that start with the isolation (hasIsolationKeys)', () => {
  it('[19.1.1] the store reports it; others keep the old layout', () => {
    expect(store.hasIsolationKeys).toBe(true);
    expect(MemoryEntityStore.create('plain').attach().hasIsolationKeys).toBe(false);
  });

  it('[19.1.2] a record, its unique key and its id counter start with the isolation', async () => {
    const item = await items.insert({ code: 'A' });
    expect(item['id']).toBe(1);
    expect(keysOf('items')).toEqual(['t1::eu::1', 't1::eu::unique::code::A']);
    expect(counters).toEqual(['items/t1::eu::counter']);
    expect((await items.findBy('code', 'A'))?.['id']).toBe(1);
  });

  it('[19.1.3] a global entity starts with _', async () => {
    const country = await countries.insert({ code: 'TR' });
    expect(keysOf('countries')).toEqual([`_::${String(country['id'])}`, '_::unique::code::TR']);
    expect((await countries.findBy('code', 'TR'))?.['id']).toBe(country['id']);
  });

  it('[19.1.4] the trash record and the outbox events start with the isolation; recover and the relay find them', async () => {
    const item = await items.insert({ code: 'B' });
    const trashId = await items.trash(item['id'] as number);
    expect(keysOf('trashes')).toEqual([`t1::eu::${trashId}`]);
    const events = keysOf('outbox');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatch(/^t1::eu::[0-9a-f-]{36}$/);
    const id = (store.docs('outbox').get(events[0] ?? '')?.value as unknown as OutboxEvent).id;
    expect(events[0]).toBe(`t1::eu::${id}`);
    expect(await items.recover(trashId)).toBe(1);
    expect(keysOf('trashes')).toEqual([]);
    const country = await countries.get((await countries.findBy('code', 'TR'))?.['id'] as string);
    await countries.trash(country['id'] as string);
    expect(keysOf('outbox').filter((k) => k.startsWith('_::'))).toHaveLength(1);
    const seen: string[] = [];
    const handler: OutboxHandler = {
      handle: (topic) => {
        seen.push(topic);
        return Promise.resolve();
      },
    };
    const relay = new OutboxRelay({ handlers: [handler] });
    expect(await relay.runOnce()).toBe(3);
    expect(seen).toHaveLength(3);
    expect(keysOf('outbox')).toEqual([]);
  });

  it('[19.1.5] another isolation gets keys of its own', async () => {
    tenant = 't2';
    try {
      await items.insert({ code: 'A' });
      expect(keysOf('items').filter((k) => k.startsWith('t2::'))).toEqual([
        't2::eu::1',
        't2::eu::unique::code::A',
      ]);
      expect(counters.at(-1)).toBe('items/t2::eu::counter');
    } finally {
      tenant = 't1';
    }
  });
});

@Entity('test.keys.Note', { isolation: ['tenant', 'region'], mode: 'current' })
class Note {
  @Field('text') id!: string;
  @Field('text') text!: string;
}

describe('[19.2] cache keys of the isolation', () => {
  const inIsolation = async <R>(t: string, r: string, work: () => Promise<R>): Promise<R> => {
    const before = [tenant, region] as const;
    [tenant, region] = [t, r];
    try {
      return await work();
    } finally {
      [tenant, region] = before;
    }
  };

  it('[19.2.1] values with dots never share the keys of another isolation', async () => {
    await CacheMemory.create('keys').configure({}).attach().connect();
    const notes = repoOf(Note, { collection: 'notes', cache: 'keys', ids: 'given' });
    await inIsolation('acme.com', 'x', async () => {
      await notes.insert({ id: 'n1', text: 'of acme.com' });
      // Read once, so the cache holds it.
      expect((await notes.find('n1'))?.['text']).toBe('of acme.com');
    });
    await inIsolation('acme', 'com.x', async () => {
      expect(await notes.find('n1')).toBeUndefined();
    });
  });

  it('[19.2.2] the isolation of the pair caches holds no . or :, so no two give one text', () => {
    const pairs = [
      [
        ['acme.com', 'x'],
        ['acme', 'com.x'],
      ],
      [
        ['a::b', 'c'],
        ['a', 'b::c'],
      ],
      [
        ['a:', ':b'],
        ['a', '::b'],
      ],
    ] as const;
    for (const [a, b] of pairs) {
      expect(entityNames.isolationKey(a)).not.toBe(entityNames.isolationKey(b));
      // The shared pair cache joins the parts with `.`; every part is free of `.` and `:`.
      for (const part of [...a, ...b]) {
        expect(entityNames.keyPart(part)).not.toMatch(/[.:]/);
      }
    }
    expect(entityNames.isolationKey([])).toBe('');
  });
});
