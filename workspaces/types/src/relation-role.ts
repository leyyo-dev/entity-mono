// leyyo-define:literal
const ITEMS = ['peer', 'parent'] as const;
/**
 * What the target of a relation is to the record that holds it, seen from that record (the
 * child): `parent` owns it (an order of its lines), `peer` is an association (a brand of a bike).
 */
export type RelationRole = (typeof ITEMS)[number];
/** Every value of `RelationRole`. */
export const RelationRoleItems: readonly [RelationRole, ...RelationRole[]] = ITEMS;
