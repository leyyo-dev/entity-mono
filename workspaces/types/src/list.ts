import type { SysUserView } from './entity.ts';
import type { FilterOp } from './filter-op.ts';

/** One condition of a list filter: a field (dotted for nested ones), an operator and its values. */
export interface FilterCondition {
  name: string;
  op: FilterOp;
  values?: (string | number | boolean)[];
}

/** A sort key of a list filter. */
export interface FilterOrder {
  name: string;
  direction: 'asc' | 'desc';
}

/** The body of `POST .../filter`: the search, the conditions (joined with AND) and the sort. */
export interface FilterRequest {
  query?: string;
  where?: FilterCondition[];
  orderBy?: FilterOrder[];
}

/** How a list was cut; the values the call really used. */
export interface Pagination {
  limit?: number;
  offset?: number;
  total?: number;
  more?: boolean;
}

/** The answer of a list endpoint. */
export interface ListResponse<T> {
  items: T[];
  pagination: Pagination;
}

/**
 * A record in the trash, as `GET .../trash` sends it (a page of them, `ListResponse<TrashItem<T>>`):
 * the trash id, when it was moved to the trash and by whom, and the record as it was.
 */
export interface TrashItem<T> {
  /** The id of the delete that moved it; `POST .../:id/recover` brings back what it moved. */
  trashId: string;
  /** When it was moved to the trash (ISO 8601, UTC). */
  deletedAt: string;
  /** Who moved it to the trash. */
  deletedBy?: SysUserView;
  /**
   * It went to the trash with another record (a cascade): it comes back when that record is
   * recovered, not by its own recover.
   */
  isCascaded: boolean;
  /** The record as it was when it was moved. */
  record: T;
}
