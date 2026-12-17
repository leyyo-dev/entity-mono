import type { UnitKind } from '@leyyo/entity-types';

/** The units of each kind and their fixed factors, for `@Units` (`UnitDimension`). */
export interface UnitTable {
  /** The units of a kind, in the order of their literal (`WeightUnitItems`, ...). */
  unitsOf(kind: UnitKind): readonly string[];
  /** Whether `unit` is a unit of `kind`. */
  has(kind: UnitKind, unit: string): boolean;
  /**
   * A quantity in `unit` in every unit of its kind (`2 kg` → `{ mg: 2000000, g: 2000, kg: 2,
   * t: 0.002, oz: 70.5479238992, lb: 4.4092452437 }`), rounded to 12 significant digits, so a
   * conversion leaves no floating point noise (`0.30000000000000004`); `values[unit]` is the
   * quantity as given.
   */
  valuesOf(kind: UnitKind, unit: string, quantity: number): Record<string, number>;
}

/**
 * The factor of each unit to the base unit of its kind (gram, metre, litre, square metre). The
 * inch, foot, yard, mile and pound are those of the international yard and pound agreement (1959),
 * the gallons the US one (231 cubic inches) and the imperial one (4.54609 litres).
 */
const FACTORS: Readonly<Record<UnitKind, Readonly<Record<string, number>>>> = {
  weight: { mg: 0.001, g: 1, kg: 1000, t: 1_000_000, oz: 28.349523125, lb: 453.59237 },
  length: {
    mm: 0.001,
    cm: 0.01,
    m: 1,
    km: 1000,
    in: 0.0254,
    ft: 0.3048,
    yd: 0.9144,
    mi: 1609.344,
  },
  volume: {
    ml: 0.001,
    cl: 0.01,
    l: 1,
    m3: 1000,
    'us-fl-oz': 0.0295735295625,
    'us-gal': 3.785411784,
    'imp-gal': 4.54609,
  },
  area: {
    mm2: 0.000001,
    cm2: 0.0001,
    m2: 1,
    ha: 10_000,
    km2: 1_000_000,
    'sq-in': 0.00064516,
    'sq-ft': 0.09290304,
    acre: 4046.8564224,
  },
};

class UnitTableImpl implements UnitTable {
  unitsOf(kind: UnitKind): readonly string[] {
    return Object.keys(FACTORS[kind]);
  }

  has(kind: UnitKind, unit: string): boolean {
    return Object.hasOwn(FACTORS[kind], unit);
  }

  valuesOf(kind: UnitKind, unit: string, quantity: number): Record<string, number> {
    const factors = FACTORS[kind];
    const base = quantity * (factors[unit] ?? Number.NaN);
    const values: Record<string, number> = {};
    for (const [target, factor] of Object.entries(factors)) {
      values[target] = target === unit ? quantity : Number((base / factor).toPrecision(12));
    }
    return values;
  }
}

/** The units of each kind and their factors (`@Units`, `UnitDimension`). */
export const unitTable: UnitTable = new UnitTableImpl();
