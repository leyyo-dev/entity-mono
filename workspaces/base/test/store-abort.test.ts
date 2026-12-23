import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import type { BaseError } from '@leyyo/core';
import { Field, settings } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { DocumentConflictError } from '@leyyo/document';
import {
  Entity,
  entityContext,
  repositories,
  RevisionConflictError,
  RevisionSettings,
  type Repo,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import {
  recordStores,
  StoreCollection,
  type RecordStore,
  type StoreTransaction,
} from '@leyyo/record';
import { SqlDeadlockError } from '@leyyo/sql';
import { openStores } from './stores.ts';

// The seats of a concert hall, held and released by many box offices at once. A database may stop
// one of two transactions that wait for each other (a deadlock, a serialization failure, an
// aborted transaction); the drivers report it as `SqlDeadlockError` (PostgreSQL 40001 and 40P01,
// MySQL 1213, SQL Server 1205) or `DocumentConflictError` (Firestore ABORTED, a DynamoDB
// transaction conflict). On the memory store, or on the server whose keys are set.
@Entity('test.abort.Seat', { mode: 'current', softDelete: true })
class Seat {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  row!: string;
  @Field('leyyo.core.PlainText | undefined')
  heldBy?: string;
}

// The store of the run as `stores.ts` picks it: PostgreSQL or MySQL, whose row locks deadlock.
const isLocking =
  testTool.envOf('DOCUMENT_COUCHBASE')['url'] === undefined &&
  testTool.envOf('DOCUMENT_MONGODB')['url'] === undefined &&
  (testTool.envOf('SQL_POSTGRES')['host'] !== undefined ||
    testTool.envOf('SQL_MYSQL')['host'] !== undefined);

let seats: Repo;
let store: RecordStore;
let closeStores: () => Promise<void>;
let sequence = 0;
const nextId = (): string => `s-${String(++sequence)}`;

/** The abort of a SQL database, as its driver reports it. */
const deadlock = (): BaseError => new SqlDeadlockError({ database: 'main', op: 'transaction' });
/** The abort of a document store, as its driver reports it. */
const aborted = (): BaseError => new DocumentConflictError({ store: 'main', op: 'transaction' });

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

/** The rejection of a call. */
async function rejectionOf(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => undefined,
    (e: unknown) => e,
  );
}

beforeAll(async () => {
  closeStores = await openStores(['seats', 'seat_locks', 'outbox'], 'abort');
  store = recordStores.get();
  entityContext.use({ client: () => 'box-office', user: () => 'amara-okafor' });
  seats = repoOf(Seat, { collection: 'seats', ids: 'given' });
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

  test("[entity-t1084] the tries are bounded by conflictRetries: after the last one the driver's error comes out as it is, and a transaction of the call is never tried again", async () => {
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
      // The first try and three more; the error of the driver, not a revision conflict.
      assert.equal(tries.count, 4);
      assert.ok(error instanceof abort().constructor);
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
    assert.ok(error instanceof SqlDeadlockError);
    assert.equal(asked, 1);
    assert.equal(writes, 1);
    assert.equal((await seats.get(id))['heldBy'], undefined);
  });
});

// Two writers that take two locks in the opposite order: the database stops one of them
// (PostgreSQL 40P01 after its deadlock timeout, MySQL 1213 at once). No wait of the test decides
// the order: each writer takes its second lock only once both hold their first.
describe.skipIf(!isLocking)('a real deadlock', () => {
  test('[entity-t1085] the writer the database stopped is tried again and lands after the other one', async () => {
    const locks = store.collection('seat_locks');
    await locks.insert('left', { id: 'left' });
    await locks.insert('right', { id: 'right' });
    const first = nextId();
    const second = nextId();
    await seats.insert({ id: first, row: 'E' });
    await seats.insert({ id: second, row: 'E' });
    let arrived = 0;
    let runs = 0;
    let open: () => void = () => undefined;
    const both = new Promise<void>((resolve) => {
      open = resolve;
    });
    const locking =
      (one: string, other: string) =>
      async (tx: StoreTransaction): Promise<void> => {
        runs++;
        await tx.get(locks, one);
        if (++arrived >= 2) {
          open();
        }
        await both;
        await tx.get(locks, other);
      };
    const deadlocks: unknown[] = [];
    const inner = store.transaction.bind(store);
    vi.spyOn(store, 'transaction').mockImplementation((work) =>
      inner(work).catch((e: unknown) => {
        deadlocks.push(e);
        throw e;
      }),
    );
    const [a, b] = await Promise.all([
      seats.update(first, { heldBy: 'left-first' }, { alongside: locking('left', 'right') }),
      seats.update(second, { heldBy: 'right-first' }, { alongside: locking('right', 'left') }),
    ]);
    assert.equal(a['heldBy'], 'left-first');
    assert.equal(b['heldBy'], 'right-first');
    // One writer was stopped once, by the database's own deadlock error, and ran again.
    assert.equal(deadlocks.length, 1);
    assert.ok(deadlocks[0] instanceof SqlDeadlockError);
    assert.equal(runs, 3);
    assert.equal((await seats.get(first))._revision, 2);
    assert.equal((await seats.get(second))._revision, 2);
  }, 60_000);
});
