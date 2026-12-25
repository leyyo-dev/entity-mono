// leyyo-define:value-form -- the names of the methods of `EntityApiShape`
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
  'list',
  'create',
  'one',
  'replace',
  'patch',
  'remove',
  'clone',
  'raw',
] as const;
/** A standard route of an entity, named by its method of `EntityApiShape`. */
export type EntityRoute = (typeof ITEMS)[number];
/** Every value of `EntityRoute`, in the order the routes are declared. */
export const EntityRouteItems: readonly [EntityRoute, ...EntityRoute[]] = ITEMS;
