import { locks } from '@leyyo/lock';
import type { SearchWriteTurn } from '@leyyo/entity';

/** How `searchWriteTurn` takes the lock of a record's search documents. */
export interface SearchWriteTurnOptions {
  /** The lock store, by its name in `locks`; `main` when missing. */
  readonly store?: string;
  /**
   * How long a write may wait for its turn, in milliseconds; 10 s by default. A write that
   * waited longer fails with `LockHeldError`, so its event is tried again.
   */
  readonly waitMs?: number;
  /** The lease of a turn, in milliseconds, renewed while the write runs; 30 s by default. */
  readonly leaseMs?: number;
}

const WAIT_MS = 10_000;
const LEASE_MS = 30_000;

/**
 * The turn of the search writes of one record among the processes that write an index, on a lock
 * of `@leyyo/lock` per record (entity-24): `searchIndexHook(engine, { writeTurn:
 * searchWriteTurn() })`. The hook reads the stored revision and writes inside the turn, so the
 * document of an older revision never lands after a newer one, whichever process wrote it. The
 * lock is `entity-search:{index}:{document id}` in the store `main`, held for the write and
 * renewed while it runs; a search engine takes no fence, so a write that outlives a lost lease is
 * not stopped: keep the lease well above the time a write takes.
 * @throws {DeveloperError} the errors of `locks.get` for a store never attached, at the first write.
 */
export function searchWriteTurn(options: SearchWriteTurnOptions = {}): SearchWriteTurn {
  const acquire = {
    waitMs: options.waitMs ?? WAIT_MS,
    leaseMs: options.leaseMs ?? LEASE_MS,
  };
  return (key, write) =>
    (options.store === undefined ? locks : locks.get(options.store)).withLock(
      `entity-search:${key}`,
      () => write(),
      acquire,
    );
}
