import { DeveloperError, logger, type AnyClass } from '@leyyo/core';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { RecordStore, StoreTransaction } from '@leyyo/record';
import type { Repo } from './repo.ts';

const log = logger.named('leyyo.entity.EntityTransactions');

/**
 * The transaction `repositories.transaction` hands to its work: the writes of every repository of
 * its store made inside the work commit together or not at all.
 */
export interface EntityTransaction {
  /** The name of the record store the transaction runs on. */
  readonly store: string;
  /**
   * The repository of the entity, as `repositories.of(cls)`; its writes inside the work join the
   * transaction.
   * @throws {DeveloperError} `leyyo.entity.no-repository` when none was created.
   */
  of(cls: AnyClass): Repo;
}

/** Options of `repositories.transaction`. */
export interface EntityTransactionOptions {
  /** The record store, by name; `main` when missing. Every write of the work is of this store. */
  readonly store?: string;
}

/**
 * One try of a transaction of `repositories.transaction`, as the repositories see it.
 * @internal
 */
export interface EntityUnit {
  /** The store of the transaction. */
  readonly store: RecordStore;
  /** The transaction of the store every write joins. */
  readonly tx: StoreTransaction;
  /**
   * Refuses a write once the transaction ended or one of its writes failed.
   * @throws {DeveloperError} `leyyo.entity.transaction.ended`; the error of the failed write.
   */
  assertOpen(entity: string): void;
  /** Keeps the error of a write that failed: the transaction rolls back with it. */
  fail(error: unknown): void;
  /** Runs the work once the transaction committed, in the order given; never after a rollback. */
  afterCommit(work: () => Promise<void>): void;
  /**
   * Takes a way to name an error the store reports only at its commit (a unique key a buffered
   * write claimed): the first answer other than `undefined` replaces the error.
   */
  onCommitError(map: (error: unknown) => unknown): void;
}

/**
 * The running transactions of `repositories.transaction`, one per call chain.
 * @internal
 */
export interface EntityTransactions {
  /** The transaction the running code is in, or `undefined`. */
  current(): EntityUnit | undefined;
  /**
   * Runs the work in a transaction of the store; inside one of the same store already, the work
   * joins it. The work's own error, or the error of a write it swallowed, rolls everything back.
   * @throws {DeveloperError} `leyyo.entity.transaction.no-transactions` for a store without
   * transactions, `leyyo.entity.transaction.other-store` inside a transaction of another store.
   */
  run<R>(store: RecordStore, work: () => Promise<R>): Promise<R>;
  /**
   * The error of a write of `entity` on `store` inside a transaction of another store.
   * @throws {DeveloperError} `leyyo.entity.transaction.other-store`, always.
   */
  refuseStore(unit: EntityUnit, store: RecordStore, entity?: string): never;
}

/** One try of a transaction: a store may run the work again (a transient conflict). */
class EntityUnitImpl implements EntityUnit {
  readonly store: RecordStore;
  readonly tx: StoreTransaction;
  private readonly _after: (() => Promise<void>)[] = [];
  private readonly _maps: ((error: unknown) => unknown)[] = [];
  private _failure: { readonly error: unknown } | undefined;
  private _isEnded = false;

  constructor(store: RecordStore, tx: StoreTransaction) {
    this.store = store;
    this.tx = tx;
  }

  assertOpen(entity: string): void {
    if (this._failure !== undefined) {
      throw this._failure.error;
    }
    if (this._isEnded) {
      throw new DeveloperError(
        'leyyo.entity.transaction.ended',
        `A write of ${entity} joined a transaction of ${this.store.name} that ended already`,
        {
          entity,
          store: this.store.name,
          hint: 'A write started inside the work of repositories.transaction and not awaited there runs after the transaction committed or rolled back.',
          fix: 'Await every write inside the work of repositories.transaction; start nothing there that writes later (a timer, a promise that is not awaited).',
        },
      );
    }
  }

  fail(error: unknown): void {
    this._failure ??= { error };
  }

  afterCommit(work: () => Promise<void>): void {
    this._after.push(work);
  }

  onCommitError(map: (error: unknown) => unknown): void {
    this._maps.push(map);
  }

  /** Ends the work: no write joins any more; the error of a write the work swallowed is thrown. */
  end(): void {
    this._isEnded = true;
    if (this._failure !== undefined) {
      throw this._failure.error;
    }
  }

  /** The error of the store's commit as the writes name it, else as it came. */
  named(error: unknown): unknown {
    for (const map of this._maps) {
      const mapped = map(error);
      if (mapped !== undefined) {
        return mapped;
      }
    }
    return error;
  }

  /** Runs what the writes left for after the commit; a failure is logged, the writes stay. */
  async committed(): Promise<void> {
    for (const work of this._after) {
      try {
        await work();
      } catch (e) {
        log.error('a step after the commit of a transaction failed; the writes stay', e, {
          store: this.store.name,
        });
      }
    }
  }
}

class EntityTransactionsImpl implements EntityTransactions {
  private readonly _running = new AsyncLocalStorage<EntityUnitImpl>();

  current(): EntityUnit | undefined {
    return this._running.getStore();
  }

  async run<R>(store: RecordStore, work: () => Promise<R>): Promise<R> {
    const outer = this._running.getStore();
    if (outer !== undefined) {
      if (outer.store !== store) {
        this.refuseStore(outer, store);
      }
      // No savepoint: the work is a part of the transaction around it.
      outer.assertOpen('a nested transaction');
      return work();
    }
    if (!store.capabilities.hasTransactions) {
      throw new DeveloperError(
        'leyyo.entity.transaction.no-transactions',
        `The record store ${store.name} (${store.tech}) has no transactions`,
        {
          store: store.name,
          driver: store.tech,
          hint: 'repositories.transaction keeps the writes of several records, their unique keys and their outbox events in one transaction of the store; this driver has none across records.',
          fix: 'Run it on a record store whose driver has transactions (the README of the driver says which have them); nothing is written without one.',
        },
      );
    }
    // The units of the tries, the last one last.
    const tries: EntityUnitImpl[] = [];
    let result: R;
    try {
      result = await store.transaction(async (tx) => {
        // A unit per try: a store that runs the work again starts with nothing left over.
        const unit = new EntityUnitImpl(store, tx);
        tries.push(unit);
        try {
          const value = await this._running.run(unit, work);
          unit.end();
          return value;
        } catch (e) {
          unit.fail(e);
          unit.end();
          throw e;
        }
      });
    } catch (e) {
      throw tries.at(-1)?.named(e) ?? e;
    }
    await tries.at(-1)?.committed();
    return result;
  }

  refuseStore(unit: EntityUnit, store: RecordStore, entity?: string): never {
    throw new DeveloperError(
      'leyyo.entity.transaction.other-store',
      `A transaction of the record store ${unit.store.name} cannot take a write of the store ${store.name}`,
      {
        ...(entity === undefined ? {} : { entity }),
        store: store.name,
        transaction: unit.store.name,
        hint: 'repositories.transaction runs on one record store; a write of another store would commit on its own and stay after a rollback.',
        fix: 'Keep the repositories written together on one store, or write the other record outside the transaction (for a write that must follow the commit: an outbox event of the first).',
      },
    );
  }
}

/**
 * The running transactions of `repositories.transaction`.
 * @internal
 */
export const entityTransactions: EntityTransactions = new EntityTransactionsImpl();
