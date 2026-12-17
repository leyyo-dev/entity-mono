// leyyo-define:literal
const ITEMS = ['mg', 'g', 'kg', 't', 'oz', 'lb'] as const;
/**
 * A unit of weight: milligram, gram, kilogram, metric tonne, and the avoirdupois ounce and pound
 * (international yard and pound agreement, 1959).
 */
export type WeightUnit = (typeof ITEMS)[number];
/** Every value of `WeightUnit`. */
export const WeightUnitItems: readonly [WeightUnit, ...WeightUnit[]] = ITEMS;
