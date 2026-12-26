// leyyo-define:literal
const ITEMS = ['record', 'list', 'report', 'raw'] as const;
/**
 * What a read of an entity was: records asked by their ids or a unique value, a page of a list, a
 * report (no record is shown), or a record as stored (`repo.raw`).
 */
export type EntityReadKind = (typeof ITEMS)[number];
/** Every value of `EntityReadKind`. */
export const EntityReadKindItems: readonly [EntityReadKind, ...EntityReadKind[]] = ITEMS;
