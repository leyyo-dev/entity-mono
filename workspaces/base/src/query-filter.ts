import { AsyncLocalStorage } from 'node:async_hooks';
import { DeveloperError, logger, testResets, type AnyClass } from '@leyyo/core';
import type { StoreWhere } from '@leyyo/record';
import { FQN } from './leyyo/namespace.ts';

/**
 * Which call of a repository asks: a list (`list`), a report (`report`), a read by id or key
 * (`read`), or a write (`write`): the record a write changes, trashes or removes, and the
 * record as it is stored after an insert or an update.
 */
export type QueryUse = 'list' | 'report' | 'read' | 'write';

/** What a query filter is asked: the record class and the read, for the active call. */
export interface QueryFilterQuestion {
  readonly cls: AnyClass;
  /** The FQN of the entity. */
  readonly entity: string;
  readonly use: QueryUse;
  /**
   * The action to answer for instead of the call's own: `_actions` of an answer asks the rules of
   * every action it offers (the leyyo rule `pag.4`), with `use` `write`.
   */
  readonly action?: string;
}

/**
 * The answer of a query filter: conditions every record of the read must also match (joined with
 * AND, `StoreOr` for OR), `'none'` when the caller may read no record, or `undefined` when the
 * filter does not restrict this read.
 */
export type QueryFilterAnswer = readonly StoreWhere[] | 'none' | undefined;

/**
 * Restricts the reads of repositories for the active call (who may read which records): a
 * security package registers one, reading the caller from the call's context.
 */
export type QueryFilter = (
  question: QueryFilterQuestion,
) => QueryFilterAnswer | Promise<QueryFilterAnswer>;

/** The query filter of the process. */
export interface QueryFilters {
  /**
   * Sets the filter, once at startup. Lists and reports add its conditions to their query (so
   * `limit`, `offset` and `total` stay right); reads by id or key (`find`, `get`, `getMany`,
   * `findBy`, `getBy`, `exists`) leave out a record that does not match them. Writes ask it with
   * `write`: `update`, `replace`, `upsert`, `setInternal`, `trash` and `remove` treat a
   * record that does not match as missing (`RecordNotFoundError`), and `insert` and `update` refuse
   * a record that would not match as it is stored (`RecordOutOfReachError`). The bulk jobs of the
   * workers (refs, cascades, upgrades, trash purges) never ask it.
   * @throws {DeveloperError} `leyyo.entity.query-filter-set` when one is set.
   */
  use(filter: QueryFilter): void;
  /** Whether a filter is set. */
  readonly isSet: boolean;
  /** The answer of the filter for the active call; `undefined` without a filter or inside `without`. */
  ask(question: QueryFilterQuestion): Promise<QueryFilterAnswer>;
  /**
   * Runs `work` with no query filter for the reads and writes of the repositories it makes, as the
   * bulk jobs of the workers do; the isolation of the call still applies. For a package that keeps
   * a field of records for everyone (the record ACL of a security package): it must see the
   * parents a caller is denied to pass the deny on, and it runs inside the filter itself. Never for
   * a caller's request. Logged (`info`) with the reason; nested calls log once.
   */
  without<R>(reason: string, work: () => R): R;
  /** Forgets the filter. Only for tests. */
  $testReset(): void;
}

const log = logger.named(FQN.of('QueryFilters'));

class QueryFiltersImpl implements QueryFilters {
  private _filter: QueryFilter | undefined;
  /** Whether the running work is inside `without` (bookkeeping only, `ctx.1.4`). */
  private readonly _bypass = new AsyncLocalStorage<string>();

  constructor() {
    testResets.register('leyyo.entity.query-filters', () => {
      this.$testReset();
    });
  }

  get isSet(): boolean {
    return this._filter !== undefined;
  }

  use(filter: QueryFilter): void {
    if (this._filter !== undefined) {
      throw new DeveloperError('leyyo.entity.query-filter-set', 'queryFilters.use is set already', {
        hint: 'One filter decides which records a call may read, so lists and reads never disagree.',
        fix: 'Keep one queryFilters.use(...): the one of the security package, or your own at startup.',
      });
    }
    this._filter = filter;
  }

  async ask(question: QueryFilterQuestion): Promise<QueryFilterAnswer> {
    if (this._filter === undefined || this._bypass.getStore() !== undefined) {
      return undefined;
    }
    return await this._filter(question);
  }

  without<R>(reason: string, work: () => R): R {
    if (this._bypass.getStore() !== undefined) {
      return work();
    }
    log.info('records are read and written without the query filter', { reason });
    return this._bypass.run(reason, work);
  }

  $testReset(): void {
    this._filter = undefined;
  }
}

/** The query filter of the process. */
export const queryFilters: QueryFilters = new QueryFiltersImpl();
