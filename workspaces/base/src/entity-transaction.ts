import { DeveloperError, logger, type AnyClass } from '@leyyo/core';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { RecordStore, StoreTransaction } from '@leyyo/record';
import type { Repo } from './repo.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('EntityTransactions'));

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
 * What a write leaves for after its commit. The cache clears of a commit all run before its first
 * hook, so a slow hook never holds one back.
 * @internal
 */
interface CommitWork {
  /** `clear` for the cache work, `hook` for the `after*` hooks. */
  readonly kind: 'clear' | 'hook';
  /** Runs in the turn of the commit, before anything else of it and before the caller goes on. */
  readonly begin?: () => void;
  run(): Promise<void>;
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
  /**
   * Runs the work once the transaction committed, the clears first, each kind in the order given;
   * never after a rollback.
   */
  afterCommit(work: CommitWork): void;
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
   * Whether the running call is inside an open transaction of the store's database that its reads
   * and writes join on their own (`@Transactional`, `transaction` of `@leyyo/sql`;
   * `RecordStore.isInTransaction`): what it reads may roll back, so no cache keeps it, and a write
   * that failed is not tried again there.
   */
  isJoined(store: RecordStore): boolean;
  /**
   * Runs the work once the writes the call made on the store so far are committed: after the
   * transaction of the call (`repositories.transaction`), or after the open transaction of the
   * database (`isJoined`), and never after a rollback; else now, awaited. Of one commit the
   * clears run first, then the hooks, each in the order given.
   */
  afterCommit(store: RecordStore, work: CommitWork): Promise<void>;
  /**
   * The error of a write of `entity` on `store` inside a transaction of another store.
   * @throws {DeveloperError} `leyyo.entity.transaction.other-store`, always.
   */
  refuseStore(unit: EntityUnit, store: RecordStore, entity?: string): never;
}

/**
 * What a record store says of the transactions it joins; a `@leyyo/record` before 2026-12-25 has
 * none of it.
 */
interface JoiningStore {
  readonly isInTransaction?: boolean;
  afterCommit?(work: () => void): void;
}

/** One try of a transaction: a store may run the work again (a transient conflict). */
class EntityUnitImpl implements EntityUnit {
  readonly store: RecordStore;
  readonly tx: StoreTransaction;
  /** What the writes left for after the commit, in their order. */
  readonly works: CommitWork[] = [];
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

  afterCommit(work: CommitWork): void {
    this.works.push(work);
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
}

/** Runs what follows a commit, the clears first; a failure is logged, the writes stay. */
async function runCommitted(store: RecordStore, works: readonly CommitWork[]): Promise<void> {
  const clears = works.filter((w) => w.kind === 'clear');
  const hooks = works.filter((w) => w.kind === 'hook');
  for (const work of [...clears, ...hooks]) {
    try {
      await work.run();
    } catch (e) {
      log.error('a step after the commit of a transaction failed; the writes stay', e, {
        store: store.name,
      });
    }
  }
}

class EntityTransactionsImpl implements EntityTransactions {
  private readonly _running = new AsyncLocalStorage<EntityUnitImpl>();
  /** The work of the commit whose callbacks run now (they run in one turn), in their order. */
  private _batch: CommitWork[] | undefined;

  current(): EntityUnit | undefined {
    return this._running.getStore();
  }

  isJoined(store: RecordStore): boolean {
    return (store as JoiningStore).isInTransaction === true;
  }

  async afterCommit(store: RecordStore, work: CommitWork): Promise<void> {
    const unit = this._running.getStore();
    if (unit?.store === store) {
      unit.afterCommit(work);
      return;
    }
    if (!this._putOff(store, [work])) {
      work.begin?.();
      await work.run();
    }
  }

  /**
   * Puts the works off to the commit of the open transaction of the database; `false` when the
   * call is in none, so they are due now.
   */
  private _putOff(store: RecordStore, works: readonly CommitWork[]): boolean {
    const joining = store as JoiningStore;
    if (joining.isInTransaction !== true || joining.afterCommit === undefined) {
      return false;
    }
    const inCall = AsyncLocalStorage.snapshot();
    joining.afterCommit(() => {
      for (const work of works) {
        inCall(() => work.begin?.());
      }
      this._later(
        store,
        works.map((w) => ({ kind: w.kind, run: () => inCall(() => w.run()) })),
      );
    });
    return true;
  }

  /** Runs the works of one commit one after the other, from the end of the turn of the commit on. */
  private _later(store: RecordStore, works: readonly CommitWork[]): void {
    if (this._batch !== undefined) {
      this._batch.push(...works);
      return;
    }
    const batch = [...works];
    this._batch = batch;
    queueMicrotask(() => {
      this._batch = undefined;
      void runCommitted(store, batch);
    });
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
    // Awaited, unless the transaction joined an open one of the database: then after its commit.
    const works = tries.at(-1)?.works ?? [];
    if (!this._putOff(store, works)) {
      for (const done of works) {
        done.begin?.();
      }
      await runCommitted(store, works);
    }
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
