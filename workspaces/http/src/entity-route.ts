// leyyo-define:literal
const ITEMS = [
  'lookups',
  'lookupsOf',
  'lookup',
  'lookupNodes',
  'refsOf',
  'refsByCode',
  'ref',
  'rollupsOf',
  'filter',
  'report',
  'trash',
  'list',
  'create',
  'one',
  'replace',
  'patch',
  'remove',
  'recover',
  'clone',
  'raw',
] as const;
/** A standard route of an entity, named by its method of `EntityApiShape`. */
export type EntityRoute = (typeof ITEMS)[number];
/** Every value of `EntityRoute`, in the order the routes are declared. */
export const EntityRouteItems: readonly [EntityRoute, ...EntityRoute[]] = ITEMS;
