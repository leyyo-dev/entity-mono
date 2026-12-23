import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Field } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import type { Repo } from '@leyyo/entity';
import {
  Entity,
  entities,
  entityContext,
  entityNames,
  IsolationMissingError,
  Relation,
  repositories,
  Unique,
  type OutboxEvent,
  type OutboxHandler,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { drainOutbox, repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { EntityOutbox } from '@leyyo/entity/outbox';

@Entity('test.keys.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  code!: string;
}

@Entity('test.keys.Item', { isolation: ['tenant', 'region'], mode: 'current' })
class Item {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  code!: string;
}

@Entity('test.keys.Holder', { isolation: ['tenant', 'region'], mode: 'current' })
class Holder {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Item, { onDelete: 'mark' })
  item!: { id: string };
  @Field('object')
  @Relation(() => Country, { onDelete: 'mark' })
  country!: { id: string };
}

let tenant = 't1';
let region = 'eu';
let store: MemoryRecordStore;
let countries: Repo;
let items: Repo;
// The keys of the id counters, as `collection/key`.
const counters: string[] = [];

/** The keys of a collection of the store, sorted. */
const keysOf = (collection: string): string[] => [...store.docs(collection).keys()].sort();

beforeAll(async () => {
  // A reader of the lifecycle events, as an application attaches one: without it no write
  // leaves one (prd.11).
  entities.hook({ lifecycle: {} });
  // A store without unique indexes, so the unique keys are documents too.
  store = MemoryRecordStore.create().uniqueIndexes(false).isolationKeys(true).attach();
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
  entities.$testReset();
  await store.close();
  cache.$testReset();
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('keys that start with the isolation (hasIsolationKeys)', () => {
  test('[entity-t179] the store reports it; others keep the old layout', () => {
    assert.equal(store.hasIsolationKeys, true);
    assert.equal(MemoryRecordStore.create('plain').attach().hasIsolationKeys, false);
  });

  test('[entity-t180] a record, its unique key and its id counter start with the isolation', async () => {
    const item = await items.insert({ code: 'A' });
    assert.equal(item['id'], 1);
    testMatch.same(keysOf('items'), ['t1::eu::1', 't1::eu::unique::code::A']);
    testMatch.same(counters, ['items/t1::eu::counter']);
    assert.equal((await items.findBy('code', 'A'))?.['id'], 1);
  });

  test('[entity-t181] a global entity starts with _', async () => {
    const country = await countries.insert({ code: 'TR' });
    testMatch.same(keysOf('countries'), [`_::${String(country['id'])}`, '_::unique::code::TR']);
    assert.equal((await countries.findBy('code', 'TR'))?.['id'], country['id']);
  });

  test('[entity-t182] the trash record and the outbox events start with the isolation; recover and the relay find them', async () => {
    // The lifecycle events of the earlier writes go first.
    for (const key of keysOf('outbox')) {
      await store.collection('outbox').remove(key);
    }
    const item = await items.insert({ code: 'B' });
    const trashId = await items.trash(item['id'] as number);
    testMatch.same(keysOf('trashes'), [`t1::eu::${trashId}`]);
    // Its record-created and its record-trashed.
    const events = keysOf('outbox');
    assert.equal(events.length, 2);
    for (const key of events) {
      assert.match(key, /^t1::eu::[0-9a-f-]{36}$/);
      const id = (store.docs('outbox').get(key)?.value as unknown as OutboxEvent).id;
      assert.equal(key, `t1::eu::${id}`);
    }
    assert.equal(await items.recover(trashId), 1);
    testMatch.same(keysOf('trashes'), []);
    const country = await countries.get((await countries.findBy('code', 'TR'))?.['id'] as string);
    await countries.trash(country['id'] as string);
    assert.equal(keysOf('outbox').filter((k) => k.startsWith('_::')).length, 1);
    const seen: string[] = [];
    const handler: OutboxHandler = {
      handle: (topic) => {
        seen.push(topic);
        return Promise.resolve();
      },
    };
    const relay = EntityOutbox.create('relay-1')
      .configure({ handlers: [handler] })
      .attach();
    // One round takes the due events of each record in order: the three of the item, the one of
    // the country.
    assert.equal(await relay.runOnce(), 4);
    await drainOutbox(relay);
    assert.equal(seen.length, 4);
    testMatch.same(keysOf('outbox'), []);
  });

  test('[entity-t183] another isolation gets keys of its own', async () => {
    tenant = 't2';
    try {
      await items.insert({ code: 'A' });
      testMatch.same(
        keysOf('items').filter((k) => k.startsWith('t2::')),
        ['t2::eu::1', 't2::eu::unique::code::A'],
      );
      assert.equal(counters.at(-1), 'items/t2::eu::counter');
    } finally {
      tenant = 't1';
    }
  });
});

@Entity('test.keys.Note', { isolation: ['tenant', 'region'], mode: 'current' })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  text!: string;
}

describe('cache keys of the isolation', () => {
  const inIsolation = async <R>(t: string, r: string, work: () => Promise<R>): Promise<R> => {
    const before = [tenant, region] as const;
    [tenant, region] = [t, r];
    try {
      return await work();
    } finally {
      [tenant, region] = before;
    }
  };

  test('[entity-t184] values with dots never share the keys of another isolation', async () => {
    await CacheMemory.create('keys').configure({}).attach().connect();
    const notes = repoOf(Note, { collection: 'notes', cache: 'keys', ids: 'given' });
    await inIsolation('acme.com', 'x', async () => {
      await notes.insert({ id: 'n1', text: 'of acme.com' });
      // Read once, so the cache holds it.
      assert.equal((await notes.find('n1'))?.['text'], 'of acme.com');
    });
    await inIsolation('acme', 'com.x', async () => {
      assert.equal(await notes.find('n1'), undefined);
    });
  });

  test('[entity-t185] the isolation of the lookup caches holds no . or :, so no two give one text', () => {
    const lookups = [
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
    for (const [a, b] of lookups) {
      assert.notEqual(entityNames.isolationKey(a), entityNames.isolationKey(b));
      // The shared lookup cache joins the parts with `.`; every part is free of `.` and `:`.
      for (const part of [...a, ...b]) {
        assert.doesNotMatch(entityNames.keyPart(part), /[.:]/);
      }
    }
    assert.equal(entityNames.isolationKey([]), '');
  });
});

describe('isolation values with ::', () => {
  test('[entity-t186] a value with :: is no isolation: a call fails closed, an event or a job finds nothing', async () => {
    const notes = repositories.list().find((r) => r.definition.fqn === 'test.keys.Note');
    assert.ok(notes !== undefined);
    const before = [tenant, region] as const;
    // `["a::b", "c"]` and `["a", "b::c"]` would give one key, `a::b::c::<id>`.
    for (const [t, r] of [
      ['a::b', 'c'],
      ['a', 'b::c'],
    ] as const) {
      [tenant, region] = [t, r];
      try {
        for (const call of [
          () => notes.insert({ id: 'n2', text: 'never written' }),
          () => notes.find('n1'),
          () => notes.list(),
        ]) {
          const error = await testTool.rejectionOf(call());
          assert.ok(error instanceof IsolationMissingError, `${t} ${r}`);
        }
      } finally {
        [tenant, region] = before;
      }
    }
    // An event or a job that names such an isolation reads no record.
    assert.equal(await notes.readIn({ tenant: 'acme::com', region: 'x' }, 'n1'), undefined);
    assert.equal(await notes.stateIn({ tenant: 'acme', region: 'com::x' }, 'n1'), undefined);
    await assert.rejects(
      notes.clearCache({ isolation: { tenant: 'a::b', region: 'c' }, ids: ['n1'] }),
      IsolationMissingError,
    );
  });
});

describe('empty isolation values', () => {
  test('[entity-t756] an empty value is no isolation: a call fails closed', async () => {
    const notes = repositories.list().find((r) => r.definition.fqn === 'test.keys.Note');
    assert.ok(notes !== undefined);
    const before = [tenant, region] as const;
    for (const [t, r] of [
      ['', 'eu'],
      ['t1', ''],
    ] as const) {
      [tenant, region] = [t, r];
      try {
        for (const call of [
          () => notes.insert({ id: 'n3', text: 'never written' }),
          () => notes.find('n1'),
          () => notes.list(),
        ]) {
          const error = await testTool.rejectionOf(call());
          assert.ok(error instanceof IsolationMissingError, `'${t}' '${r}'`);
        }
      } finally {
        [tenant, region] = before;
      }
    }
  });
});
