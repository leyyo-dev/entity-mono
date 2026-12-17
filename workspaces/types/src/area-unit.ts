// leyyo-define:literal
const ITEMS = ['mm2', 'cm2', 'm2', 'ha', 'km2', 'sq-in', 'sq-ft', 'acre'] as const;
/**
 * A unit of area: square millimetre, square centimetre, square metre, hectare, square kilometre,
 * and the international square inch, square foot and acre.
 */
export type AreaUnit = (typeof ITEMS)[number];
/** Every value of `AreaUnit`. */
export const AreaUnitItems: readonly [AreaUnit, ...AreaUnit[]] = ITEMS;
