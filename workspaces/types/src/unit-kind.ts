// leyyo-define:literal
const ITEMS = ['weight', 'length', 'volume', 'area'] as const;
/**
 * A kind of unit whose units convert at fixed factors (`@Units` of `@leyyo/entity`): `weight`
 * (`WeightUnit`), `length` (`LengthUnit`), `volume` (`VolumeUnit`), `area` (`AreaUnit`).
 */
export type UnitKind = (typeof ITEMS)[number];
/** Every value of `UnitKind`. */
export const UnitKindItems: readonly [UnitKind, ...UnitKind[]] = ITEMS;
