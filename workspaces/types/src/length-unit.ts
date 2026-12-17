// leyyo-define:literal
const ITEMS = ['mm', 'cm', 'm', 'km', 'in', 'ft', 'yd', 'mi'] as const;
/**
 * A unit of length: millimetre, centimetre, metre, kilometre, and the international inch, foot,
 * yard and statute mile (1959).
 */
export type LengthUnit = (typeof ITEMS)[number];
/** Every value of `LengthUnit`. */
export const LengthUnitItems: readonly [LengthUnit, ...LengthUnit[]] = ITEMS;
