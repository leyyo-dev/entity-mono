import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, Pii, type DeveloperError, type HookTransport } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Entity,
  entities,
  entityContext,
  EntityHookHost,
  entityNames,
  entitySchema,
  Filterable,
  recordFeeds,
  Relation,
  repositories,
  Rollup,
  Search,
  type EntityAnnounced,
  type EntityEventData,
  type LifecycleEvent,
  type OutboxEvent,
  type Repo,
} from '@leyyo/entity';
import { EntityOutbox } from '@leyyo/entity/outbox';
import { repoOf } from '@leyyo/entity/testing';
import { outboxes, outboxTargets } from '@leyyo/outbox';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';

// A note nothing reads the events of: no relation to it, no rollup, no search, no hook.
@Entity('test.inert.Note', { mode: 'current' })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  text!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Pii()
  author?: string;
}

// A shelf whose books go with it: the relation cascades.
@Entity('test.inert.Shelf', { mode: 'current' })
class Shelf {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.inert.Book', { mode: 'current' })
class Book {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Shelf, { onDelete: 'cascade' })
  shelf!: { id: string };
}

// A league that stores how many clubs it has: a stored rollup counts the clubs.
@Entity('test.inert.League', { mode: 'current' })
class League {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('number | undefined')
  @Rollup(() => Club, { via: 'league', fn: 'count', when: 'always' })
  clubs?: number;
}

@Entity('test.inert.Club', { mode: 'current' })
class Club {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Filterable()
  @Relation(() => League)
  league!: { id: string };
}

// A searched entity: fed once a hook takes documents.
@Entity('test.inert.Page', { mode: 'current' })
class Page {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Search('high')
  title!: string;
}

// An entity a mirror copies (`recordFeeds`).
@Entity('test.inert.Sale', { mode: 'current' })
class Sale {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('number')
  total!: number;
}

const ALL: readonly LifecycleEvent[] = [
  'record-created',
  'record-updated',
  'record-trashed',
  'record-removed',
];
const DELETES: readonly LifecycleEvent[] = ['record-trashed', 'record-removed'];

let store: MemoryRecordStore;
let notes: Repo;
let shelves: Repo;
let books: Repo;
let leagues: Repo;
let clubs: Repo;
let pages: Repo;
let sales: Repo;
let nextId = 0;

/** The events waiting in the outbox, in the order written. */
async function waiting(): Promise<OutboxEvent[]> {
  const records = await store.collection('leyyo_broker_outbox').find({ isConsistent: true });
  return records
    .map((r) => r.value as unknown as OutboxEvent)
    .sort((a, b) => a.revision - b.revision || a.seq - b.seq);
}

async function clear(): Promise<void> {
  const col = store.collection('leyyo_broker_outbox');
  for (const r of await col.find({ isConsistent: true })) {
    await col.remove(r.key);
  }
}

/** The lifecycle events waiting of an entity, by their names, in the order written. */
async function lifecycleOf(fqn: string): Promise<LifecycleEvent[]> {
  return (await waiting()).flatMap((e) => {
    const event = entityNames.eventOf(e.topic);
    return (e.data as EntityEventData).entity === fqn &&
      event !== undefined &&
      event !== 'ref-changed'
      ? [event]
      : [];
  });
}

/** One of each write of a record of the repository: insert, update, trash, remove. */
async function everyWrite(repo: Repo, more: Record<string, unknown>): Promise<string> {
  const id = `r${String(++nextId)}`;
  await repo.insert({ id, ...more });
  await repo.setInternal(id, '_mark', nextId);
  await repo.trash(id);
  await repo.remove(id);
  return id;
}

beforeAll(async () => {
  store = MemoryRecordStore.create().attach();
  await store.connect();
  entityContext.use({ user: () => 'u-1' });
  notes = repoOf(Note, { collection: 'notes', ids: 'given' });
  shelves = repoOf(Shelf, { collection: 'shelves', ids: 'given' });
  books = repoOf(Book, { collection: 'books', ids: 'given' });
  leagues = repoOf(League, { collection: 'leagues', ids: 'given' });
  clubs = repoOf(Club, { collection: 'clubs', ids: 'given' });
  pages = repoOf(Page, { collection: 'pages', ids: 'given' });
  sales = repoOf(Sale, { collection: 'sales', ids: 'given' });
});

afterEach(async () => {
  vi.restoreAllMocks();
  entities.$testReset();
  recordFeeds.$testReset();
  entitySchema.$testReset();
  outboxes.$testReset();
  outboxTargets.$testReset();
  await clear();
});

afterAll(() => {
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('a write nothing reads the events of', () => {
  test('[entity-t1033] leaves no outbox document; insert, update and setInternal open no transaction, a delete only its own', async () => {
    const transaction = vi.spyOn(store, 'transaction');
    await notes.insert({ id: 'n1', text: 'first', author: 'defne' });
    await notes.update('n1', { text: 'second' });
    await notes.replace('n1', { text: 'third' });
    await notes.setInternal('n1', '_mark', 1);
    assert.equal(transaction.mock.calls.length, 0);
    const stored = await notes.get('n1');
    assert.equal(stored['text'], 'third');
    assert.equal(stored['author'], undefined);
    assert.equal(stored._revision, 4);
    // A trash and a remove read and write in one: the transaction each would open anyway, and
    // nothing more.
    await notes.trash('n1');
    await notes.remove('n1');
    assert.equal(transaction.mock.calls.length, 2);
    testMatch.same(await waiting(), []);
    assert.equal((await store.collection('notes').find({ isConsistent: true })).length, 0);
    assert.equal(
      ALL.some((event) => notes.hasLifecycle(event)),
      false,
    );
    assert.equal(notes.hasEvents, false);
  });

  test('[entity-t1044] two updates at once both land: the one that lost the CAS is tried again, no update is lost and none leaves an event', async () => {
    await notes.insert({ id: 'n2', text: 'a' });
    const transaction = vi.spyOn(store, 'transaction');
    await Promise.all([
      notes.update('n2', { text: 'b' }),
      notes.update('n2', { author: 'ali' }),
      notes.setInternal('n2', '_mark', 2).catch(() => undefined),
    ]);
    const stored = await notes.get('n2');
    assert.equal(stored['text'], 'b');
    assert.equal(stored['author'], 'ali');
    assert.equal(transaction.mock.calls.length, 0);
    // A write inside a transaction of the call joins it, and still leaves nothing.
    await repositories.transaction(async () => {
      await notes.insert({ id: 'n3', text: 'in' });
      await notes.update('n3', { text: 'in too' });
    });
    assert.equal(transaction.mock.calls.length, 1);
    assert.equal((await notes.get('n3'))['text'], 'in too');
    testMatch.same(await waiting(), []);
    await notes.remove('n2');
    await notes.remove('n3');
  });
});

describe('the readers leyyo derives', () => {
  test('[entity-t1034] a relation that cascades turns on the delete events of its target, and nothing else', async () => {
    testMatch.same(
      ALL.filter((event) => shelves.hasLifecycle(event)),
      DELETES,
    );
    const id = await everyWrite(shelves, { name: 'top' });
    testMatch.same(await lifecycleOf('test.inert.Shelf'), DELETES);
    assert.equal(
      (await waiting()).every((e) => (e.data as EntityEventData).id === id),
      true,
    );
    // The owner itself has no reader.
    await clear();
    await shelves.insert({ id: 's-keep', name: 'low' });
    await everyWrite(books, { shelf: { id: 's-keep' } });
    testMatch.same(await lifecycleOf('test.inert.Book'), []);
    testMatch.same(await waiting(), []);
    await shelves.remove('s-keep');
  });

  test('[entity-t1035] a stored rollup turns on every event of the entity it counts, with the owners to count again', async () => {
    testMatch.same(
      ALL.filter((event) => clubs.hasLifecycle(event)),
      ALL,
    );
    await leagues.insert({ id: 'l1' });
    await clear();
    await everyWrite(clubs, { league: { id: 'l1' } });
    testMatch.same(await lifecycleOf('test.inert.Club'), ALL);
    const [created] = await waiting();
    testMatch.same((created?.data as EntityEventData).rollupOwners, { league: ['l1'] });
    // The league counts, nothing counts the league.
    testMatch.same(await lifecycleOf('test.inert.League'), []);
    assert.equal(
      ALL.some((event) => leagues.hasLifecycle(event)),
      false,
    );
  });

  test('[entity-t1036] the search feed turns on entity.record-written and the delete events once a hook takes documents', async () => {
    await everyWrite(pages, { title: 'before' });
    testMatch.same(await waiting(), []);
    entities.hook({ documentUpserted: () => Promise.resolve() });
    await everyWrite(pages, { title: 'after' });
    testMatch.same(await lifecycleOf('test.inert.Page'), DELETES);
    assert.equal(
      // The insert and the write of the internal field; a deleted record leaves search.
      (await waiting()).filter((e) => e.topic === 'entity.record-written').length,
      2,
    );
    // An entity without search fields is not fed by it.
    await clear();
    await everyWrite(notes, { text: 'plain' });
    testMatch.same(await waiting(), []);
  });

  test('[entity-t1037] a mirror (recordFeeds) turns them on for the entity it follows, until it stops', async () => {
    const stop = recordFeeds.follow('test.inert.Sale');
    await everyWrite(sales, { total: 1 });
    testMatch.same(await lifecycleOf('test.inert.Sale'), DELETES);
    assert.equal(sales.hasEvents, true);
    stop();
    await clear();
    await everyWrite(sales, { total: 2 });
    testMatch.same(await waiting(), []);
    assert.equal(sales.hasEvents, false);
  });
});

describe('a declared reader', () => {
  test('[entity-t1038] entities.hook({ lifecycle }) turns on exactly its events, for its models or for every entity; a transport declares none', async () => {
    const transport: HookTransport = {
      send: () => Promise.resolve(),
      request: () => Promise.resolve(undefined as never),
      consume: () => Promise.resolve(() => Promise.resolve()),
    };
    entities.hook(transport, { models: [Sale] });
    await everyWrite(sales, { total: 1 });
    testMatch.same(await waiting(), []);
    entities.hook(
      { lifecycle: { events: ['record-created', 'record-removed'] } },
      { models: [Note] },
    );
    await everyWrite(notes, { text: 'kept', author: 'defne' });
    await everyWrite(sales, { total: 2 });
    testMatch.same(await lifecycleOf('test.inert.Note'), ['record-created', 'record-removed']);
    testMatch.same(await lifecycleOf('test.inert.Sale'), []);
    // A default hook reads every entity; needs add up.
    await clear();
    entities.hook({ lifecycle: {} });
    await everyWrite(sales, { total: 3 });
    testMatch.same(await lifecycleOf('test.inert.Sale'), ALL);
    const [created] = await waiting();
    testMatch.like(created?.data, {
      entity: 'test.inert.Sale',
      isSystem: false,
      by: { user: 'u-1' },
    });
  });

  test('[entity-t1039] a package of leyyo declares its need with entities.$leyyo.needLifecycle and drops it', async () => {
    const drop = entities.$leyyo.needLifecycle('test.inert.Note', { events: ['record-removed'] });
    assert.equal(entities.$leyyo.hasLifecycle('test.inert.Note', 'record-removed'), true);
    assert.equal(entities.$leyyo.hasLifecycle('test.inert.Note', 'record-created'), false);
    assert.equal(entities.$leyyo.hasLifecycle('test.inert.Sale', 'record-removed'), false);
    await everyWrite(notes, { text: 'tied' });
    testMatch.same(await lifecycleOf('test.inert.Note'), ['record-removed']);
    drop();
    drop();
    await clear();
    await everyWrite(notes, { text: 'untied' });
    testMatch.same(await waiting(), []);
  });

  test('[entity-t1040] the values go only to a reader that keeps a history; without one nothing is protected and missing data protection stops nothing', async () => {
    // Events on, no history: the field is named, its value is not carried, and the @Pii field
    // without data protection is no error.
    entities.hook({ lifecycle: {} }, { models: [Note] });
    await notes.insert({ id: 'h1', text: 'one', author: 'defne' });
    await notes.update('h1', { text: 'two' });
    const plain = (await waiting()).map((e) => e.data as EntityEventData);
    assert.equal(plain.length, 2);
    assert.equal(plain[0]?.values, undefined);
    testMatch.same(plain[1]?.fields, ['text']);
    assert.equal(plain[1]?.values, undefined);
    // A reader that keeps a history: the events of its entity carry the values.
    await clear();
    entities.hook({ lifecycle: { hasValues: true } }, { models: [Sale] });
    assert.equal(entities.$leyyo.hasHistory('test.inert.Sale'), true);
    assert.equal(entities.$leyyo.hasHistory('test.inert.Note'), false);
    await sales.insert({ id: 'h2', total: 1 });
    await sales.update('h2', { total: 2 });
    testMatch.same(
      (await waiting()).map((e) => (e.data as EntityEventData).values),
      [{ total: { after: 1 } }, { total: { before: 1, after: 2 } }],
    );
    await notes.update('h1', { text: 'three' });
    // Once the notes have such a reader their protected field needs data protection, and the
    // write says so instead of sending the value in clear.
    entities.hook(
      { lifecycle: { events: ['record-updated'], hasValues: true } },
      { models: [Note] },
    );
    const error = await testTool.rejectionOf(notes.update('h1', { text: 'four' }));
    assert.equal((error as DeveloperError).code, 'leyyo.entity.history-without-protection');
    testMatch.like((error as DeveloperError).params, { fields: ['author'] });
    assert.equal((await notes.get('h1'))['text'], 'three');
    entities.$testReset();
    await notes.remove('h1');
    await sales.remove('h2');
  });

  test('[entity-t1056] record-trashed and record-removed carry the values only for a reader that keeps a history; with another reader nothing is copied or protected', async () => {
    // Events on, no history: the delete events say which record, never what it held; the @Pii
    // field without data protection is no error.
    entities.hook({ lifecycle: {} }, { models: [Note] });
    await notes.insert({ id: 'd1', text: 'one', author: 'defne' });
    await clear();
    await notes.trash('d1');
    await notes.remove('d1');
    const plain = (await waiting()).map((e) => e.data as EntityEventData);
    testMatch.same(
      (await waiting()).map((e) => entityNames.eventOf(e.topic)),
      ['record-trashed', 'record-removed'],
    );
    testMatch.same(
      plain.map((d) => d.values),
      [undefined, undefined],
    );
    await clear();
    // A reader that keeps a history: what the record held, as `before`.
    entities.hook({ lifecycle: { hasValues: true } }, { models: [Sale] });
    await sales.insert({ id: 'd2', total: 7 });
    await clear();
    await sales.trash('d2');
    assert.equal(await sales.purgeTrash(new Date(Date.now() + 60_000)), 1);
    testMatch.same(
      (await waiting()).map((e) => [
        entityNames.eventOf(e.topic),
        (e.data as EntityEventData).isSystem,
        (e.data as EntityEventData).values,
      ]),
      [
        ['record-trashed', false, { total: { before: 7 } }],
        ['record-removed', true, { total: { before: 7 } }],
      ],
    );
    // Such a reader of the notes needs data protection for their @Pii field: the delete is
    // refused, the record stays live.
    await notes.insert({ id: 'd3', text: 'one', author: 'defne' });
    entities.hook({ lifecycle: { hasValues: true } }, { models: [Note] });
    const error = await testTool.rejectionOf(notes.trash('d3'));
    assert.equal((error as DeveloperError).code, 'leyyo.entity.history-without-protection');
    assert.equal((await notes.get('d3'))['text'], 'one');
    entities.$testReset();
    await notes.remove('d3');
  });

  test('[entity-t1041] a reader attached later gets the events from then on; the writes made before left none and get none afterwards', async () => {
    await notes.insert({ id: 'late', text: 'one' });
    await notes.update('late', { text: 'two' });
    testMatch.same(await waiting(), []);
    entities.hook({ lifecycle: {} }, { models: [Note] });
    testMatch.same(await waiting(), []);
    await notes.update('late', { text: 'three' });
    await notes.insert({ id: 'later', text: 'new' });
    const events = await waiting();
    testMatch.same(
      events.map((e) => [entityNames.eventOf(e.topic), (e.data as EntityEventData).id, e.revision]),
      [
        ['record-created', 'later', 1],
        ['record-updated', 'late', 3],
      ],
    );
    await notes.remove('late');
    await notes.remove('later');
  });
});

describe('the schema step', () => {
  test('[entity-t1042] plans no outbox for repositories nothing reads the events of; a reader, a feed or an attached relay brings it', async () => {
    const collections = (): string[] => entitySchema.plan().map((c) => c.collection);
    const entitiesOf = (): readonly string[] | undefined =>
      entitySchema.plan().find((c) => c.collection === 'leyyo_broker_outbox')?.entities;
    // Derived readers: the shelf (cascade), the club (rollup) and the league (the job of its rollup).
    testMatch.same(entitiesOf(), ['test.inert.Shelf', 'test.inert.League', 'test.inert.Club']);
    repositories.$testReset();
    try {
      notes = repoOf(Note, { collection: 'notes', ids: 'given' });
      sales = repoOf(Sale, { collection: 'sales', ids: 'given' });
      testMatch.same(collections(), ['notes', 'sales']);
      await entitySchema.apply();
      entities.hook({ lifecycle: { events: ['record-removed'] } }, { models: [Sale] });
      testMatch.same(entitiesOf(), ['test.inert.Sale']);
      entities.$testReset();
      testMatch.same(entitiesOf(), undefined);
      // An application that sends events attaches the relay: its collection is planned.
      EntityOutbox.create().configure({ handlers: [] }).attach();
      testMatch.same(entitiesOf(), ['test.inert.Note', 'test.inert.Sale']);
      testMatch.same(
        entitySchema
          .plan()
          .find((c) => c.collection === 'leyyo_broker_outbox')
          ?.indexes.map((i) => i.name),
        [
          'ix_leyyo_broker_outbox_created_at_revision_seq',
          'ix_leyyo_broker_outbox_key_revision_seq',
        ],
      );
    } finally {
      repositories.$testReset();
      notes = repoOf(Note, { collection: 'notes', ids: 'given' });
      shelves = repoOf(Shelf, { collection: 'shelves', ids: 'given' });
      books = repoOf(Book, { collection: 'books', ids: 'given' });
      leagues = repoOf(League, { collection: 'leagues', ids: 'given' });
      clubs = repoOf(Club, { collection: 'clubs', ids: 'given' });
      pages = repoOf(Page, { collection: 'pages', ids: 'given' });
      sales = repoOf(Sale, { collection: 'sales', ids: 'given' });
    }
  });
});

describe('the models at start', () => {
  test('[entity-t1043] EntityHookHost builds the models only when a hook takes announced', () => {
    const list = vi.spyOn(repositories, 'list');
    const calls = (): number => list.mock.calls.length;
    const host = new EntityHookHost();
    host.announce();
    entities.hook({ lifecycle: {} });
    entities.hook({ documentUpserted: () => Promise.resolve() }, { models: [Page] });
    host.announce();
    assert.equal(calls(), 0);
    const heard: EntityAnnounced[] = [];
    entities.hook({
      announced: (event) => {
        heard.push(event);
      },
    });
    host.announce();
    assert.ok(calls() > 0);
    assert.equal(heard.length, 1);
    assert.ok(heard[0]?.models.some((m) => m.entity === 'test.inert.Note'));
  });
});
