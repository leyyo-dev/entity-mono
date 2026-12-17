import type { SysUserView } from './entity.ts';
import type { FilterOp } from './filter-op.ts';

/**
 * One condition of a list filter: a field, an operator and its values. The field is a path:
 * property names joined with `.` (`address.city`), and `[]` after a list to reach the fields of
 * its elements (`lines[].price`, `tags[].id`); a condition through `[]` matches a record when one
 * element matches.
 */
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

/**
 * Conditions joined with OR in a list filter: one of them holds (`{ or: [{ name: 'status', op:
 * 'eq', values: ['open'] }, { name: 'owner', op: 'eq', values: ['u1'] }] }`). Two conditions at
 * least; a group holds conditions only, never another group.
 */
export interface FilterGroup {
  or: FilterCondition[];
}

/** A part of the `where` of a list filter: a condition, or a group of conditions joined with OR. */
export type FilterWhere = FilterCondition | FilterGroup;

/**
 * The body of `POST .../filter`: the search, the conditions and the sort. The parts of `where` are
 * joined with AND; a `FilterGroup` among them joins its own conditions with OR.
 */
export interface FilterRequest {
  query?: string;
  where?: FilterWhere[];
  orderBy?: FilterOrder[];
}

/** How a list was cut; the values the call really used. */
export interface Pagination {
  limit?: number;
  offset?: number;
  total?: number;
  more?: boolean;
  /**
   * The token of the next page (Google AIP-158, the leyyo rule `pag.7`): there while more records
   * follow and the last one has a value in every sort key; the last page has none. Opaque: sent
   * back as `pageToken` with the same sort, filters and search.
   */
  nextPageToken?: string;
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
