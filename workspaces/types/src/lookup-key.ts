// leyyo-define:value-form -- the names of the properties of `DisplayLookup`
// leyyo-define:literal
const ITEMS = ['name', 'icon', 'color', 'bgColor', 'url'] as const;
/**
 * A key of a lookup besides its id, the same set for every entity: `name` (every lookup) and the
 * display keys of `DisplayLookup`. An entity on `BaseLookup` fills only `name`.
 */
export type LookupKey = (typeof ITEMS)[number];
/** Every key of a lookup besides its id. */
export const LookupKeyItems: readonly [LookupKey, ...LookupKey[]] = ITEMS;
