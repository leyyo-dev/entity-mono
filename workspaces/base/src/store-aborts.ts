import { ConflictError } from '@leyyo/core';

/**
 * The classes a driver reports an abort with, by name: `SqlDeadlockError` of `@leyyo/sql` (a
 * deadlock or a serialization failure: PostgreSQL 40001 and 40P01, MySQL 1213 and 1205, SQL Server
 * 1205 and 3960, Oracle ORA-00060 and ORA-08177) and `DocumentConflictError` of `@leyyo/document`
 * (Firestore ABORTED, a transaction conflict of DynamoDB or Cosmos DB).
 */
const ABORT_NAMES: ReadonlySet<string> = new Set(['SqlDeadlockError', 'DocumentConflictError']);

/**
 * Tells a store's own abort of a write from every other failure: the database stopped the call
 * for another transaction (a deadlock, a serialization failure, an aborted transaction), wrote
 * nothing, and the same call may pass when tried again. The record layer hands such an error on as
 * its driver made it, so it is told by the name of its class (a 409 of `@leyyo/sql` or
 * `@leyyo/document`); `@leyyo/entity` imports no database package for it.
 */
export interface StoreAborts {
  /** Whether the error is a store's abort of a write that may be tried again. */
  is(e: unknown): boolean;
}

class StoreAbortsImpl implements StoreAborts {
  is(e: unknown): boolean {
    return e instanceof ConflictError && ABORT_NAMES.has(e.name);
  }
}

/** The aborts of a record store the repositories try again (`RevisionSettings`). */
export const storeAborts: StoreAborts = new StoreAbortsImpl();
