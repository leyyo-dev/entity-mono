// leyyo-define:literal
const ITEMS = ['ml', 'cl', 'l', 'm3', 'us-fl-oz', 'us-gal', 'imp-gal'] as const;
/**
 * A unit of volume: millilitre, centilitre, litre, cubic metre, the US fluid ounce and gallon,
 * and the imperial gallon.
 */
export type VolumeUnit = (typeof ITEMS)[number];
/** Every value of `VolumeUnit`. */
export const VolumeUnitItems: readonly [VolumeUnit, ...VolumeUnit[]] = ITEMS;
