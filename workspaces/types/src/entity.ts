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
 * Who wrote a record: `[client, user, actor]`, taken from the token (`azp`, `sub`, `act`).
 *
 * - `client` is the application the token was issued to; a service writing with its own token has
 *   no user: `['billing-service']`.
 * - `actor` is there only when someone acts for the user (delegation, impersonation); an actor
 *   equal to the user is left out.
 * - Trailing empty slots are always removed: `['web']`, never `['web', null]`; `null` stands only
 *   in the middle or alone. `[null]` means nothing was known (a job without a caller).
 */
export type SysUser = [client: string | null, user?: string | null, actor?: string];

/**
 * The identity of a record: the FQN of its entity and its id, plus its isolation values only for
 * an isolated entity (an id is unique within its isolation). The one-string URN is only a derived
 * key for event keys and logs, never stored.
 * @example `{ entity: 'com.acme.shop.Product', id: '42', isolation: { tenant: 't1' } }`
 */
export interface RecordRef<I extends EntityId = string> {
  /** The FQN of the entity. */
  entity: string;
  /** The id of the record. */
  id: I;
  /** The isolation values by name; missing for a global entity. */
  isolation?: Readonly<Record<string, string>>;
}

/**
 * A polymorphic relation as stored: a record of any entity, e.g. what a notification is about.
 * It carries no isolation: a record relates only to records of its own isolation or to global ones.
 * Going out it is filled like a portion, with the pair of its record.
 * @example `subject: { entity: 'com.acme.shop.Order', id: '42' }`
 */
export interface RecordPortion<I extends EntityId = string> {
  /** The FQN of the entity of the record. */
  entity: string;
  /** The id of the record. */
  id: I;
}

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
  /**
   * The ISO 8601 week, 1 to 53; it belongs to `weekYear`.
   * @see ISO 8601
   */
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
