import type { FilterOp } from './filter-op.ts';
import type { RelationKind } from './relation-kind.ts';
import type { RelationRole } from './relation-role.ts';

/** `x-leyyo.relation` of a relation field: what it points to and how. */
export interface SchemaRelation {
  /** The FQN of the target entity. */
  readonly target: string;
  /** The kind, derived from the options of the relation. */
  readonly kind: RelationKind;
  /** What the target is to the record that holds it. */
  readonly role: RelationRole;
}

/**
 * `x-leyyo.filter` of a field a list may filter (`@Filterable`); a field without it is not
 * filterable.
 */
export interface SchemaFilter {
  /** The operators the field takes, by its type; left out when its type does not say them. */
  readonly ops?: readonly FilterOp[];
  /** In the filter row of its list by default. */
  readonly isFavorite?: true;
  /** `matches` takes a regular expression (`/.../`) too. */
  readonly isRegex?: true;
}

/** `x-leyyo.list` of a field a list shows or sorts by. */
export interface SchemaList {
  /** A column of the list when the caller names no fields (`@InList`). */
  readonly isDefault?: true;
  /** The list may be sorted by it (`@Sortable`). */
  readonly isSortable?: true;
}

/**
 * The properties `@leyyo/entity` writes into the `x-leyyo` object of a field's schema (next to
 * `widget` of `@leyyo/doc-types`).
 */
export interface EntityKeywordObject {
  /** On a relation field. */
  readonly relation?: SchemaRelation;
  /** On a filterable field. */
  readonly filter?: SchemaFilter;
  /** On a field of `@InList` or `@Sortable`. */
  readonly list?: SchemaList;
}
