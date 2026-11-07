import type { StoreIndex } from '@leyyo/entity';
import type { SqlBuilder } from './sql-builder.ts';

/**
 * What differs between SQL databases for an entity store: names, placeholders, the JSON type, row
 * locks, windows, tables and indexes, and how a broken key is told. Each adapter gives one.
 */
export abstract class SqlDialect {
  /** The literal of true in a condition. */
  readonly isTrue: string = 'TRUE';
  /** The literal of false in a condition. */
  readonly isFalse: string = 'FALSE';

  /** Whether the database enforces unique indexes on JSON fields. */
  abstract readonly hasUniqueIndexes: boolean;

  /** A quoted identifier: `"items"`, `` `items` ``, `[items]`. */
  abstract quote(name: string): string;

  /** The placeholder of the parameter at a 1-based position: `$1`, `?`, `@p0`, `:1`. */
  abstract placeholder(position: number): string;

  /** A parameter holding JSON text, as a value of the JSON column. */
  abstract jsonParam(placeholder: string): string;

  /** A parameter holding a number, as a number. */
  numberParam(placeholder: string): string {
    return placeholder;
  }

  /** The body of the JSON column as read by the driver. */
  abstract value(raw: unknown): Record<string, unknown>;

  /** A group key as read by the driver (JSON text, or the value itself); `null` when missing. */
  abstract groupKey(raw: unknown): unknown;

  /** A number of a group as read by the driver; `null` when there is none. */
  groupValue(raw: unknown): number | null {
    if (raw === null || raw === undefined) {
      return null;
    }
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }

  /** The builder of conditions over the JSON column `root`. */
  abstract builder(root: string, isInline?: boolean): SqlBuilder;

  /** `SELECT columns FROM table AS d WHERE where`, locking the rows until the transaction ends. */
  abstract locked(columns: string, table: string, where: string): string;

  /** The window of a query; `isOrdered` tells whether it has an ORDER BY already. */
  abstract window(
    limit: number | undefined,
    offset: number | undefined,
    isOrdered: boolean,
  ): string;

  /** A sort key: missing first in `asc`, last in `desc`. */
  abstract order(expression: string, direction: 'asc' | 'desc'): string;

  /** The statements that create the table of a collection unless it exists. */
  abstract createTable(table: string, name: string): readonly string[];

  /** The statements that create an index of a collection unless it exists. */
  abstract createIndex(table: string, index: StoreIndex): readonly string[];

  /**
   * Whether the error of an index statement says the index exists already, for databases without
   * `CREATE INDEX IF NOT EXISTS`; false by default (for every error).
   */
  isExistingIndex(e: unknown): boolean {
    return e === undefined;
  }

  /** Whether a broken constraint is the primary key (the record's key), not a unique index. */
  abstract isPrimaryKey(constraint: string): boolean;
}
