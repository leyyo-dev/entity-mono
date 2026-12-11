// leyyo-define:literal
const ITEMS = ['immutable', 'tree'] as const;
/**
 * What kind of model an entity is (entity-824). `immutable` is written (`@Entity({ traits })`):
 * its records are never changed or deleted. `tree` is derived: the entity has a `parent` relation
 * to itself.
 */
export type EntityTrait = (typeof ITEMS)[number];
/** Every value of `EntityTrait`. */
export const EntityTraitItems: readonly [EntityTrait, ...EntityTrait[]] = ITEMS;
