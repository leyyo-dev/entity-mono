/**
 * The id of an entity. A `bigint` id is stored and sent as a string, since JSON has no `bigint`;
 * front ends always see a string.
 */
export type EntityId = string | number | bigint;

/**
 * A relation or an enum value embedded in another entity. It holds only the id of its target and
 * nested portions, never names or other plain values; those are read through pairs.
 * @example `brand: { id: 'b1', country: { id: 'TR' } }`
 */
export interface Portion<I extends EntityId = string> {
  /** The id of the target entity, or the key of the enum value. */
  id: I;
}

/**
 * The short form of an entity for combos and auto-suggest, the same shape for every entity:
 * `name` in the caller's language, and what a list item shows next to it.
 */
export interface Pair<I extends EntityId = string> {
  /** The id of the entity, or the key of the enum value. */
  id: I;
  /** The display name. */
  name: string;
  /** An icon name or URL. */
  icon?: string;
  /** The text color, e.g. `#d32f2f`. */
  color?: string;
  /** The background color. */
  bgColor?: string;
  /** A link to the record, e.g. its page. */
  url?: string;
}

/**
 * Who wrote a record: `[user, client, actor]`, taken from the token (`sub`, `azp`, `act`).
 *
 * - `client` is written only when the entity asks for it; `actor` only for delegation and
 *   impersonation.
 * - Trailing empty slots are always removed: `['u1']`, never `['u1', null]`.
 * - `[null]` means there was no user.
 */
export type SysUser = [user: string | null, client?: string | null, actor?: string];

/**
 * The parts of a date, stored next to it (`saleDate` → `saleDateParts`) so lists and reports filter
 * and group by them without date functions; always UTC, like the date.
 */
export interface DatePortion {
  /** `yyyymmdd` as a number: `20261106`. */
  readonly dateKey: number;
  readonly year: number;
  /** 1 to 4. */
  readonly quarter: number;
  /** 1 to 12. */
  readonly month: number;
  /** The ISO 8601 week, 1 to 53; it belongs to `weekYear`. */
  readonly week: number;
  /** The year of the ISO week: the first days of January may belong to the week of last year. */
  readonly weekYear: number;
  /** The day of the month, 1 to 31. */
  readonly day: number;
  /** ISO: Monday is 1, Sunday 7. */
  readonly dayOfWeek: number;
  /** 0 to 23. */
  readonly hour: number;
}

/**
 * An amount with its value in every exchange currency, at the rates of one day
 * (`ExchangePortion<ExchangeCurrency>` of `@leyyo/caller-geo`). Clients write `currency` and
 * `amount`; the repository writes `values` and `rateAt` and keeps them when the rates change later.
 */
export interface ExchangePortion<C extends string = string> {
  /** The currency the amount really is in. */
  readonly currency: Portion<C>;
  /** The real amount, in `currency`. */
  readonly amount: number;
  /** The day of the rates used, `yyyy-mm-dd` (UTC). */
  readonly rateAt: string;
  /** The amount in every exchange currency, rounded to 2 decimals; `values[currency]` is `amount`. */
  readonly values: Readonly<Partial<Record<C, number>>>;
}
