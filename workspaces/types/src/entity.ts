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
