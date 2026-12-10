// leyyo-define:literal
const ITEMS = ['many-to-one', 'one-to-one', 'many-to-many', 'one-to-many'] as const;
/**
 * The kind of a relation, derived from its options and never stored as one: `@Relation` alone is
 * `many-to-one`, with `@Unique` (alone) `one-to-one`, with `isMany` `many-to-many`; the side of an
 * `@Inverse` mirrors the relation it names (`one-to-many` for a `many-to-one`).
 */
export type RelationKind = (typeof ITEMS)[number];
/** Every value of `RelationKind`. */
export const RelationKindItems: readonly [RelationKind, ...RelationKind[]] = ITEMS;
