import type { EntityDefinition } from '@leyyo/entity';
import type { ClickhouseColumn } from './clickhouse-store.ts';

/** The parts `@DateParts` stores (`datePartsTool.of`) and their ClickHouse types. */
const DATE_PARTS: readonly (readonly [string, string])[] = [
  ['dateKey', 'UInt32'],
  ['year', 'UInt16'],
  ['quarter', 'UInt8'],
  ['month', 'UInt8'],
  ['week', 'UInt8'],
  ['weekYear', 'UInt16'],
  ['day', 'UInt8'],
  ['dayOfWeek', 'UInt8'],
  ['hour', 'UInt8'],
];

/** The plain ClickHouse columns of an entity's records. */
export interface ClickhouseColumns {
  /**
   * The plain columns of the date parts and the exchange values of an entity, for
   * `ClickhouseStoreCollection.ensureColumns`:
   *
   * - every date with parts (`@DateParts`, the `dateParts` option): `{date}_{part}` from
   *   `{date}Parts.{part}`, e.g. `sale_date_year UInt16`, `created_at_date_key UInt32`;
   * - every `@Exchange` amount: `{field}_amount Float64`, `{field}_currency String` (the
   *   currency's id), `{field}_rate_at Date` and `{field}_{currency} Decimal(18, 2)` for each of
   *   `currencies` (the values stored in that currency), e.g. `total_usd`.
   *
   * Names are the snake_case of the fields.
   */
  of(definition: EntityDefinition, currencies?: readonly string[]): ClickhouseColumn[];
}

class ClickhouseColumnsImpl implements ClickhouseColumns {
  of(definition: EntityDefinition, currencies: readonly string[] = []): ClickhouseColumn[] {
    const parts = definition.dateParts.flatMap((date) =>
      DATE_PARTS.map(([part, type]) => ({
        name: `${this._snake(date)}_${this._snake(part)}`,
        path: `${date}Parts.${part}`,
        type,
      })),
    );
    const amounts = [...definition.fields.values()]
      .filter((f) => f.exchange !== undefined)
      .flatMap((f) => {
        const name = this._snake(f.name);
        return [
          { name: `${name}_amount`, path: `${f.name}.amount`, type: 'Float64' },
          { name: `${name}_currency`, path: `${f.name}.currency.id`, type: 'String' },
          { name: `${name}_rate_at`, path: `${f.name}.rateAt`, type: 'Date' },
          ...currencies.map((c) => ({
            name: `${name}_${this._snake(c)}`,
            path: `${f.name}.values.${c}`,
            type: 'Decimal(18, 2)',
          })),
        ];
      });
    return [...parts, ...amounts];
  }

  /** `saleDate` → `sale_date`. */
  private _snake(name: string): string {
    return name
      .replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2')
      .replaceAll('-', '_')
      .toLowerCase();
  }
}

/** The plain ClickHouse columns of an entity's records. */
export const clickhouseColumns: ClickhouseColumns = new ClickhouseColumnsImpl();
