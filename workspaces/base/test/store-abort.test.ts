import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import type { BaseError } from '@leyyo/core';
import { Field, settings } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { DocumentConflictError } from '@leyyo/document';
import {
  Entity,
  entityContext,
  Repo,
  repositories,
  RevisionConflictError,
  RevisionSettings,
  WorkerStoppedError,
  type OutboxEvent,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import {
  recordStores,
  StoreAbortedError,
  StoreChangedError,
  StoreCollection,
  type RecordStore,
  type StoreTransaction,
} from '@leyyo/record';
import { SqlDeadlockError } from '@leyyo/sql';
import { openStores, useStoreRun } from './stores.ts';

// The seats of a concert hall, held and released by many box offices at once. A database may stop
// one of two transactions that wait for each other (a deadlock, a serialization failure, an
// aborted transaction); the drivers report it as `SqlDeadlockError` (PostgreSQL 40001 and 40P01,
// MySQL 1213, SQL Server 1205, Oracle ORA-00060) or `DocumentConflictError` (Firestore ABORTED, a DynamoDB
// transaction conflict), and the record store hands it on as `StoreAbortedError` with the
// driver's error as its cause. On the memory store, or on the server whose keys are set.
@Entity('test.abort.Seat', { mode: 'current', softDelete: true })
class Seat {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  row!: string;
  @Field('leyyo.core.PlainText | undefined')
  heldBy?: string;
}

// The store of the run as `stores.ts` picks it: a SQL server, whose row locks deadlock.
const isLocking =
  testTool.envOf('DOCUMENT_COUCHBASE')['url'] === undefined &&
  testTool.envOf('DOCUMENT_MONGODB')['url'] === undefined &&
  ['SQL_POSTGRES', 'SQL_MYSQL', 'SQL_MSSQL', 'SQL_ORACLE'].some(
    (p) => testTool.envOf(p)['host'] !== undefined,
  );

// A store that finds a conflict when a transaction writes or commits, the memory store too. On SQL
// the read itself takes the lock, so two readers never cross; CouchDB has no transactions.
const isCrossingRead = !(
  [
    ['SQL_POSTGRES', 'host'],
    ['SQL_MYSQL', 'host'],
    ['SQL_MSSQL', 'host'],
    ['SQL_ORACLE', 'host'],
    ['SQL_SQLITE', 'file'],
  ] as const
).some(([prefix, key]) => testTool.envOf(prefix)[key] !== undefined);

// Firestore's emulator holds a write back until the transaction that read the record ends.
const isReadLocking = testTool.envOf('FIRESTORE_EMULATOR')['host'] !== undefined;

// The tickets of the box office: numbered by a counter, checked and counted by hooks.
@Entity('test.abort.Ticket', { mode: 'current', softDelete: true })
class Ticket {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('leyyo.core.PlainText')
  seat!: string;
  @Field('leyyo.core.PlainText | undefined')
  stamp?: string;
}

class TicketRepo extends Repo<Ticket> {
  befores = 0;
  afters = 0;

  constructor() {
    super(Ticket, { collection: 'tickets', ids: 'counter' });
  }

  protected override beforeInsert(record: Ticket): void {
    this.befores++;
    record.stamp = `printed-${String(this.befores)}`;
  }

  protected override afterInsert(): void {
    this.afters++;
  }
}

let seats: Repo;
let tickets: TicketRepo;
let store: RecordStore;
let closeStores: () => Promise<void>;
let sequence = 0;
const nextId = (): string => `s-${String(++sequence)}`;

/** The abort of a SQL database, as the record store hands its driver's error on. */
const deadlock = (): BaseError =>
  StoreAbortedError.from(new SqlDeadlockError({ connection: 'main', op: 'transaction' }), {
    connection: 'main',
    driver: 'postgres',
    op: 'transaction',
  });
/** The abort of a document store, the same way. */
const aborted = (): BaseError =>
  StoreAbortedError.from(new DocumentConflictError({ connection: 'main', op: 'transaction' }), {
    connection: 'main',
    driver: 'firestore',
    op: 'transaction',
  });

/**
 * Lets the next `aborts` transactions of the store end in the abort before their work runs, as a
 * database that picked the transaction as the victim; returns how many transactions were asked for.
 */
function abortingTransactions(aborts: number, abort: () => BaseError): { readonly count: number } {
  const inner = store.transaction.bind(store);
  const state = { count: 0 };
  let left = aborts;
  vi.spyOn(store, 'transaction').mockImplementation((work) => {
    state.count++;
    if (left > 0) {
      left--;
      return Promise.reject(abort());
    }
    return inner(work);
  });
  return state;
}

/** The same for a write outside a transaction: the next `aborts` replaces of a collection. */
function abortingReplaces(aborts: number, abort: () => BaseError): { readonly count: number } {
  const state = { count: 0 };
  let left = aborts;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the collection as this, below
  const inner = StoreCollection.prototype.replace;
  vi.spyOn(StoreCollection.prototype, 'replace').mockImplementation(function (
    this: StoreCollection,
    ...args
  ) {
    state.count++;
    if (left > 0) {
      left--;
      return Promise.reject(abort());
    }
    return inner.apply(this, args);
  });
  return state;
}

/** The same for an insert outside a transaction: the next `aborts` inserts of a collection. */
function abortingInserts(aborts: number, abort: () => BaseError): { readonly count: number } {
  const state = { count: 0 };
  let left = aborts;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the collection as this, below
  const inner = StoreCollection.prototype.insert;
  vi.spyOn(StoreCollection.prototype, 'insert').mockImplementation(function (
    this: StoreCollection,
    ...args
  ) {
    state.count++;
    if (left > 0) {
      left--;
      return Promise.reject(abort());
    }
    return inner.apply(this, args);
  });
  return state;
}

/**
 * Lets the next `aborts` transactions of the store run their work and then end in the abort, as a
 * database that stops a transaction at its last statement or its commit: all of it is rolled back.
 */
function abortingAfterWork(aborts: number, abort: () => BaseError): { readonly count: number } {
  const inner = store.transaction.bind(store);
  const state = { count: 0 };
  let left = aborts;
  vi.spyOn(store, 'transaction').mockImplementation((work) => {
    state.count++;
    if (left <= 0) {
      return inner(work);
    }
    left--;
    return inner(async (tx) => {
      await work(tx);
      throw abort();
    });
  });
  return state;
}

/** The events waiting in the outbox for a topic. */
async function waiting(topic: string): Promise<OutboxEvent[]> {
  const records = await store.collection('leyyo_broker_outbox').find({ isConsistent: true });
  return records.map((r) => r.value as unknown as OutboxEvent).filter((e) => e.topic === topic);
}

/** The rejection of a call. */
async function rejectionOf(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => undefined,
    (e: unknown) => e,
  );
}

useStoreRun();

beforeAll(async () => {
  closeStores = await openStores(
    ['seats', 'seat_locks', 'tickets', 'leyyo_broker_outbox'],
    'abort',
  );
  store = recordStores.get();
  entityContext.use({ client: () => 'box-office', user: () => 'amara-okafor' });
  seats = repoOf(Seat, { collection: 'seats', ids: 'given' });
  tickets = new TicketRepo();
}, 180_000);

afterEach(() => {
  vi.restoreAllMocks();
  settings.$testReset();
});

afterAll(async () => {
  await closeStores();
  repositories.$testReset();
  entityContext.$testReset();
}, 180_000);

describe("a store's own transaction abort in the conflict retry loop", () => {
  test('[entity-t1082] an abort of the store is tried again like a conflict: update, change, merge, patch, trash and remove land', async () => {
    settings.$testSet(RevisionSettings, {
      conflictRetries: 4,
      retryDelayMs: 0,
      maxRetryDelayMs: 0,
    });
    for (const abort of [deadlock, aborted]) {
      const id = nextId();
      await seats.insert({ id, row: 'A' });
      // A write with work alongside runs in a transaction of the store.
      const alongside = (): Promise<void> => Promise.resolve();
      const writes: readonly (() => Promise<unknown>)[] = [
        () => seats.update(id, { heldBy: 'u' }, { alongside }),
        () => seats.change(id, () => ({ heldBy: 'c' }), { alongside }),
        () => seats.merge(id, { heldBy: 'm' }, { alongside }),
        () => seats.patch(id, [{ op: 'replace', path: '/heldBy', value: 'p' }], { alongside }),
        () => seats.trash(id),
      ];
      for (const write of writes) {
        const tries = abortingTransactions(2, abort);
        await write();
        // Two aborted transactions, then the one that committed.
        assert.equal(tries.count, 3);
        vi.restoreAllMocks();
      }
      assert.equal(await seats.find(id), undefined);
      const other = nextId();
      await seats.insert({ id: other, row: 'B' });
      const tries = abortingTransactions(2, abort);
      await seats.remove(other);
      assert.equal(tries.count, 3);
      vi.restoreAllMocks();
    }
  });

  test('[entity-t1083] a write outside a transaction is tried again too, and a write that names its revision as well: the abort says nothing about the revision', async () => {
    settings.$testSet(RevisionSettings, {
      conflictRetries: 4,
      retryDelayMs: 0,
      maxRetryDelayMs: 0,
    });
    const id = nextId();
    const created = await seats.insert({ id, row: 'C' });
    // Nothing reads the seat's events: the update is one replace under the CAS of its read.
    const plain = abortingReplaces(3, deadlock);
    const updated = await seats.update(id, { heldBy: 'plain' });
    assert.equal(plain.count, 4);
    assert.equal(updated._revision, (created._revision ?? 0) + 1);
    vi.restoreAllMocks();
    // With the revision the caller read: the abort is tried again on the same revision.
    const conditional = abortingReplaces(1, aborted);
    const next = await seats.update(id, { heldBy: 'named' }, { revision: updated._revision });
    assert.equal(conditional.count, 2);
    assert.equal(next._revision, (updated._revision ?? 0) + 1);
    vi.restoreAllMocks();
    // A revision that is not the record's is still refused at once, without another try.
    const stale = abortingReplaces(0, deadlock);
    const refused = await rejectionOf(
      seats.update(id, { heldBy: 'stale' }, { revision: updated._revision }),
    );
    assert.ok(refused instanceof RevisionConflictError);
    assert.equal(stale.count, 0);
  });

  test("[entity-t1084] the tries are bounded by conflictRetries: after the last one the store's abort comes out with the driver's error as its cause, and a transaction of the call is never tried again", async () => {
    settings.$testSet(RevisionSettings, {
      conflictRetries: 3,
      retryDelayMs: 0,
      maxRetryDelayMs: 0,
    });
    const id = nextId();
    await seats.insert({ id, row: 'D' });
    for (const abort of [deadlock, aborted]) {
      const tries = abortingReplaces(Number.POSITIVE_INFINITY, abort);
      const error = await rejectionOf(seats.update(id, { heldBy: 'never' }));
      // The first try and three more; the abort of the store with the driver's error as its
      // cause, not a revision conflict.
      assert.equal(tries.count, 4);
      assert.ok(error instanceof StoreAbortedError);
      assert.equal(error.$causes[0]?.name, abort().$causes[0]?.name);
      assert.ok(!(error instanceof RevisionConflictError));
      vi.restoreAllMocks();
    }
    assert.equal((await seats.get(id))['heldBy'], undefined);
    // A transaction of the call the database stops at its commit: everything is rolled back, and
    // neither the transaction nor the write inside it runs again (the caller decides).
    const inner = store.transaction.bind(store);
    let asked = 0;
    let writes = 0;
    vi.spyOn(store, 'transaction').mockImplementation(async (work) => {
      asked++;
      await inner(async (tx) => {
        await work(tx);
        throw deadlock();
      });
      return undefined;
    });
    const error = await rejectionOf(
      repositories.transaction(async () => {
        writes++;
        await seats.update(id, { heldBy: 'in-transaction' });
      }),
    );
    assert.ok(error instanceof StoreAbortedError);
    assert.equal(asked, 1);
    assert.equal(writes, 1);
    assert.equal((await seats.get(id))['heldBy'], undefined);
  });
});

describe("a store's abort of an insert and of a bulk job", () => {
  test('[entity-t1089] an insert the store aborts is tried again under the same id: a given id, a counter number made once, beforeInsert on every try and afterInsert once', async () => {
    settings.$testSet(RevisionSettings, {
      conflictRetries: 4,
      retryDelayMs: 0,
      maxRetryDelayMs: 0,
    });
    // One insert, no transaction: the insert itself is stopped twice.
    const id = nextId();
    const plain = abortingInserts(2, deadlock);
    const seat = await seats.insert({ id, row: 'F' });
    assert.equal(plain.count, 3);
    assert.equal(seat['id'], id);
    assert.equal((await seats.get(id))._revision, 1);
    vi.restoreAllMocks();
    // In a transaction (work alongside), stopped before its work and after it.
    const alongside = (): Promise<void> => Promise.resolve();
    for (const stop of [abortingTransactions, abortingAfterWork]) {
      const next = nextId();
      const tries = stop(2, aborted);
      await seats.insert({ id: next, row: 'F' }, { alongside });
      assert.equal(tries.count, 3);
      assert.equal((await seats.get(next))._revision, 1);
      vi.restoreAllMocks();
    }
    // A counter id: three tries, one number; the hook before on each try, the one after once.
    const before = await tickets.insert({ seat: 'F-1' });
    tickets.befores = 0;
    tickets.afters = 0;
    const counted = abortingInserts(2, deadlock);
    const ticket = await tickets.insert({ seat: 'F-2' });
    // Each try inserts the record once (the counter's own document is no insert of the repo).
    assert.equal(counted.count, 3);
    assert.equal(ticket.id, before.id + 1);
    assert.equal(tickets.befores, 3);
    assert.equal(tickets.afters, 1);
    assert.equal((await tickets.get(ticket.id)).stamp, 'printed-3');
    vi.restoreAllMocks();
    assert.equal((await tickets.insert({ seat: 'F-3' })).id, before.id + 2);
  });

  test('[entity-t1090] the events and the unique work of an aborted insert are rolled back with it: one record and one event after the try that landed; the tries are bounded and a transaction of the call is never tried again', async () => {
    settings.$testSet(RevisionSettings, {
      conflictRetries: 2,
      retryDelayMs: 0,
      maxRetryDelayMs: 0,
    });
    const topic = 'velo.hall.seat-added';
    const id = nextId();
    // Each aborted transaction wrote the record and its event before the store stopped it.
    const tries = abortingAfterWork(2, deadlock);
    await seats.insert({ id, row: 'G' }, { events: [{ topic, data: { id } }] });
    assert.equal(tries.count, 3);
    vi.restoreAllMocks();
    const events = (await waiting(topic)).filter((e) => (e.data as { id?: string }).id === id);
    assert.equal(events.length, 1);
    assert.equal((await seats.get(id))._revision, 1);
    // Bounded: the first try and two more, then the abort; no record and no event stay.
    const lost = nextId();
    const always = abortingAfterWork(Number.POSITIVE_INFINITY, deadlock);
    const error = await rejectionOf(
      seats.insert({ id: lost, row: 'G' }, { events: [{ topic, data: { id: lost } }] }),
    );
    assert.equal(always.count, 3);
    assert.ok(error instanceof StoreAbortedError);
    assert.ok(error.$causes[0] instanceof SqlDeadlockError);
    vi.restoreAllMocks();
    assert.equal(await seats.find(lost), undefined);
    assert.equal(
      (await waiting(topic)).filter((e) => (e.data as { id?: string }).id === lost).length,
      0,
    );
    // Inside a transaction of the call the insert runs once: the caller owns the transaction.
    const inner = store.transaction.bind(store);
    let asked = 0;
    let writes = 0;
    vi.spyOn(store, 'transaction').mockImplementation(async (work) => {
      asked++;
      await inner(async (tx) => {
        await work(tx);
        throw deadlock();
      });
      return undefined;
    });
    const refused = await rejectionOf(
      repositories.transaction(async () => {
        writes++;
        await seats.insert({ id: lost, row: 'G' });
      }),
    );
    assert.ok(refused instanceof StoreAbortedError);
    assert.equal(asked, 1);
    assert.equal(writes, 1);
    vi.restoreAllMocks();
    assert.equal(await seats.find(lost), undefined);
  });

  test('[entity-t1091] a bulk job handles a record the store aborted again, bounded by conflictRetries; after the last try the job ends with the abort, what it did stays done and the stopped record is left for the next run', async () => {
    settings.$testSet(RevisionSettings, {
      conflictRetries: 2,
      retryDelayMs: 0,
      maxRetryDelayMs: 0,
    });
    const soon = new Date(Date.now() + 60_000);
    const rowOf = (row: string): Promise<number> =>
      store
        .collection('seats')
        .count([{ path: 'row', op: 'eq', values: [row] }], { isConsistent: true });
    // What the tests before left in the trash.
    await seats.purgeTrash(soon);
    const kept: string[] = [];
    for (const row of ['H', 'H', 'H', 'I', 'I', 'I']) {
      const id = nextId();
      await seats.insert({ id, row });
      if (row === 'H') {
        await seats.trash(id);
      } else {
        kept.push(id);
      }
    }
    // The purge removes each record in a transaction of its own: two of them are stopped once.
    const transient = abortingTransactions(2, deadlock);
    assert.equal(await seats.purgeTrash(soon, { batchSize: 2 }), 3);
    assert.equal(transient.count, 5);
    vi.restoreAllMocks();
    assert.equal(await rowOf('H'), 0);
    // Stopped for good at its second record: the first one stays done, the job ends in the abort.
    for (const id of kept) {
      await seats.trash(id);
    }
    const inner = store.transaction.bind(store);
    let asked = 0;
    vi.spyOn(store, 'transaction').mockImplementation((work) =>
      ++asked >= 2 ? Promise.reject(aborted()) : inner(work),
    );
    const stopped = await rejectionOf(seats.purgeTrash(soon, { batchSize: 1 }));
    assert.ok(stopped instanceof StoreAbortedError);
    assert.ok(!(stopped instanceof WorkerStoppedError));
    // One purge landed; the second record was tried three times (the first try and two more).
    assert.equal(asked, 4);
    vi.restoreAllMocks();
    assert.equal(await rowOf('I'), 2);
    // The next run handles what was left.
    assert.equal(await seats.purgeTrash(soon, { batchSize: 1 }), 2);
    assert.equal(await rowOf('I'), 0);
  });
});

// Two writers that take two locks in the opposite order: the database stops one of them
// (PostgreSQL 40P01 after its deadlock timeout, MySQL 1213 at once, SQL Server 1205 and Oracle
// ORA-00060 after a few seconds). No wait of the test decides
// the order: each writer takes its second lock only once both hold their first.
describe.skipIf(!isLocking)('a real deadlock', () => {
  /**
   * The work alongside of two writers that cross: each locks its first record, waits until both
   * hold theirs, then asks for the other's. `runs` counts how often the work ran.
   */
  function crossing(locks: StoreCollection): {
    readonly runs: () => number;
    readonly locking: (one: string, other: string) => (tx: StoreTransaction) => Promise<void>;
  } {
    let arrived = 0;
    let runs = 0;
    let open: () => void = () => undefined;
    const both = new Promise<void>((resolve) => {
      open = resolve;
    });
    return {
      runs: () => runs,
      locking: (one, other) => async (tx) => {
        runs++;
        await tx.get(locks, one);
        if (++arrived >= 2) {
          open();
        }
        await both;
        await tx.get(locks, other);
      },
    };
  }

  test('[entity-t1085] the writer the database stopped is tried again and lands after the other one: two updates, then two inserts whose events are rolled back with the stopped one', async () => {
    const locks = store.collection('seat_locks');
    await locks.insert('left', { id: 'left' });
    await locks.insert('right', { id: 'right' });
    const first = nextId();
    const second = nextId();
    await seats.insert({ id: first, row: 'E' });
    await seats.insert({ id: second, row: 'E' });
    const deadlocks: unknown[] = [];
    const inner = store.transaction.bind(store);
    vi.spyOn(store, 'transaction').mockImplementation((work) =>
      inner(work).catch((e: unknown) => {
        deadlocks.push(e);
        throw e;
      }),
    );
    const updates = crossing(locks);
    const [a, b] = await Promise.all([
      seats.update(
        first,
        { heldBy: 'left-first' },
        { alongside: updates.locking('left', 'right') },
      ),
      seats.update(
        second,
        { heldBy: 'right-first' },
        { alongside: updates.locking('right', 'left') },
      ),
    ]);
    assert.equal(a['heldBy'], 'left-first');
    assert.equal(b['heldBy'], 'right-first');
    // One writer was stopped once, by the database's own deadlock error, and ran again.
    assert.equal(deadlocks.length, 1);
    assert.ok(deadlocks[0] instanceof StoreAbortedError);
    assert.ok(deadlocks[0].$causes[0] instanceof SqlDeadlockError);
    assert.equal(updates.runs(), 3);
    assert.equal((await seats.get(first))._revision, 2);
    assert.equal((await seats.get(second))._revision, 2);
    // Two inserts the same way: each wrote its record and its event before it asked for its
    // second lock, so the stopped one had both written when the database rolled it back.
    const topic = 'velo.hall.seat-added';
    const third = nextId();
    const fourth = nextId();
    const inserts = crossing(locks);
    const [c, d] = await Promise.all([
      seats.insert(
        { id: third, row: 'E' },
        { events: [{ topic, data: { id: third } }], alongside: inserts.locking('left', 'right') },
      ),
      seats.insert(
        { id: fourth, row: 'E' },
        { events: [{ topic, data: { id: fourth } }], alongside: inserts.locking('right', 'left') },
      ),
    ]);
    assert.equal(c['id'], third);
    assert.equal(d['id'], fourth);
    assert.equal(deadlocks.length, 2);
    assert.ok(deadlocks[1] instanceof StoreAbortedError);
    assert.ok(deadlocks[1].$causes[0] instanceof SqlDeadlockError);
    assert.equal(inserts.runs(), 3);
    assert.equal((await seats.get(third))._revision, 1);
    assert.equal((await seats.get(fourth))._revision, 1);
    // One event per seat: the event of the stopped try went with its transaction.
    const added = (await waiting(topic)).map((e) => (e.data as { id?: string }).id);
    assert.equal(added.filter((id) => id === third).length, 1);
    assert.equal(added.filter((id) => id === fourth).length, 1);
  }, 60_000);
});

// These stores take no lock on a read (Firestore's emulator does): two writers that read the same
// record and both write it are told apart at the write or the commit, and one is stopped.
describe.skipIf(!isCrossingRead)('a real conflict of two transactions', () => {
  test('[entity-t1107] two writes that read one record alongside and both change it: one is stopped by the store and runs again, so no change is lost and each event is there once', async () => {
    const locks = store.collection('seat_locks');
    await locks.insert('gate', { id: 'gate', passed: 0 });
    const topic = 'velo.hall.gate-passed';
    const ids = [nextId(), nextId()] as const;
    const aborts: unknown[] = [];
    const inner = store.transaction.bind(store);
    vi.spyOn(store, 'transaction').mockImplementation((work) =>
      inner(work).catch((e: unknown) => {
        aborts.push(e);
        throw e;
      }),
    );
    let runs = 0;
    let open: () => void = () => undefined;
    const both = new Promise<void>((resolve) => {
      open = resolve;
    });
    const pass = async (tx: StoreTransaction): Promise<void> => {
      const gate = await tx.get(locks, 'gate');
      assert.ok(gate !== undefined);
      // Both read the same count before either writes it.
      if (++runs >= 2) {
        open();
      }
      await both;
      const passed = Number(gate.value['passed']) + 1;
      await tx.replace(locks, gate, { id: 'gate', passed });
    };
    await Promise.all(
      ids.map((id) =>
        seats.insert({ id, row: 'K' }, { events: [{ topic, data: { id } }], alongside: pass }),
      ),
    );
    assert.equal((await locks.get('gate'))?.value['passed'], 2);
    // The work of the stopped one ran again, by the driver's own retry or by the repository's.
    assert.ok(runs >= 3, `the work ran ${String(runs)} times`);
    assert.ok(
      aborts.every((e) => e instanceof StoreAbortedError || e instanceof StoreChangedError),
    );
    const added = (await waiting(topic)).map((e) => (e.data as { id?: string }).id).sort();
    assert.deepEqual(added, [...ids].sort());
    for (const id of ids) {
      assert.equal((await seats.get(id))._revision, 1);
    }
  }, 60_000);

  test('[entity-t1108] an update that names its revision is tried again too when only the record of the work alongside changed: the revision the caller read still stands', async () => {
    const locks = store.collection('seat_locks');
    await locks.insert('door', { id: 'door', passed: 0 });
    const id = nextId();
    await seats.insert({ id, row: 'L' });
    let runs = 0;
    const updated = await seats.update(
      id,
      { heldBy: 'li-wei' },
      {
        revision: 1,
        alongside: async (tx) => {
          const door = await tx.get(locks, 'door');
          assert.ok(door !== undefined);
          if (++runs === 1 && !isReadLocking) {
            // Another box office writes the record between the read and the write.
            await locks.replace('door', { id: 'door', passed: 10 });
          }
          await tx.replace(locks, door, {
            id: 'door',
            passed: Number(door.value['passed']) + 1,
          });
        },
      },
    );
    assert.equal(updated._revision, 2);
    assert.equal(runs, isReadLocking ? 1 : 2);
    assert.equal((await locks.get('door'))?.value['passed'], isReadLocking ? 1 : 11);
  }, 60_000);
});
