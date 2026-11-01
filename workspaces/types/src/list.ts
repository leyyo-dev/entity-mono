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
