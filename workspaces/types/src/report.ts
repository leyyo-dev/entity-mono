import type { FilterCondition, FilterOrder } from './list.ts';
import type { ReportFn } from './report-fn.ts';

/** A value of each group: `fn` over the field `name`; `count` without a field counts records. */
export interface ReportValue {
  /** Its name in the rows, in `having` and in `orderBy`. */
  as: string;
  fn: ReportFn;
  name?: string;
}

/**
 * The body of `POST .../report`: the records that match `where`, grouped by the fields of
 * `groupBy` (one group of all of them when it is empty), with `values` per group. A condition of
 * `where` that names a value is a condition on the groups (HAVING), like those of `having`.
 * `orderBy` names a `groupBy` field or a value. Paging is in the query, as for lists.
 */
export interface ReportRequest {
  groupBy?: string[];
  /**
   * Fields of the records of a grouped relation that its portion does not hold, read from them:
   * `product.title` when `product` is grouped, through relations too (`product.supplier.name`).
   * A `groupBy` field below a grouped relation that is not stored there is a column as well.
   */
  columns?: string[];
  values?: ReportValue[];
  where?: FilterCondition[];
  having?: FilterCondition[];
  orderBy?: FilterOrder[];
}

/**
 * A row of a report: each `groupBy` field with its value (a relation or an enum as its pair,
 * `{ id, name }`), each column with its value and each value by its `as` (`null` when no record of the group has a number).
 */
export type ReportRow = Record<string, unknown>;
