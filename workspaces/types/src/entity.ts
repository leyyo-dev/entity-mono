/**
 * The id of an entity. A `bigint` id is stored and sent as a string, since JSON has no `bigint`;
 * front ends always see a string.
 */
export type EntityId = string | number | bigint;

/**
 * A ref: a relation or an enum value stored inside another record. It holds only the id of its
 * target and nested refs, never names or other plain values; those are read through lookups. An
 * entity's own ref type extends it (`interface OrderRef extends BaseRef { customer: CustomerRef }`).
 * @example `brand: { id: 'b1', country: { id: 'TR' } }`
 */
export interface BaseRef<I extends EntityId = string> {
  /** The id of the target entity, or the key of the enum value. */
  id: I;
}

/**
 * A lookup: the short form of a record or an enum value for combos, menus and auto-suggest, with
 * `name` in the caller's language. Models shown with an icon or colors use `DisplayLookup`.
 * @example `{ id: 'b1', name: 'Acme' }`
 */
export interface BaseLookup<I extends EntityId = string> {
  /** The id of the entity, or the key of the enum value. */
  id: I;
  /** The display name. */
  name: string;
}

/**
 * A lookup with what a menu, a combo or a badge shows next to the name. An entity has one when a
 * display key has a source (`@InLookup('icon')`, or a function in the `lookup` option of
 * `@Entity`), an enum or a literal when its definition gives its values display fields
 * (`defineLiteral(CountryItems, fqn, { display: { TR: { icon: 'flag-tr' } } })`); the keys without
 * a value are left out.
 */
export interface DisplayLookup<I extends EntityId = string> extends BaseLookup<I> {
  // `id` and `name` repeated: `leyyo extract` does not record a parent with type arguments yet.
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
 * A node of a lookup tree (`GET .../lookup-nodes` of an entity with a `parent` relation to
 * itself): its lookup, its parent's id (none for a root) and whether it has children, so a tree
 * loads one level at a time.
 */
export interface LookupNode<I extends EntityId = string> extends DisplayLookup<I> {
  // `id` and `name` repeated: `leyyo extract` does not record a parent with type arguments yet.
  /** The id of the entity. */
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
  /** The id of the parent node; none for a root. */
  parentId?: I;
  /** Whether a node lists this one as its parent. */
  hasChildren: boolean;
}

/**
 * A lookup wrapped with what belongs to its use in one record, not to its source: `lookup` is the
 * related record's lookup as reads give it, `custom` the record's own values about it (a caption,
 * an order, a role). A field of the related thing itself extends the lookup type instead
 * (`interface ImageLookup extends FileLookup { alt: string }`).
 * @example `cover: { lookup: { id: 'f1', name: 'cover.jpg' }, custom: { caption: 'Front' } }`
 */
export interface LookupWrap<T extends BaseLookup<EntityId>, E = Record<string, unknown>> {
  /** The lookup of the related record. */
  lookup: T;
  /** The values of this use of it in the record; missing when it has none. */
  custom?: E;
}

/**
 * Who wrote a record, as it is stored and travels in events: plain ids, taken from the token and
 * the call's context. Empty parts are left out: `{}` means nothing was known.
 *
 * - `user` is the user (`jwt.sub`); a service writing with its own token has none.
 * - `client` is the application the token was issued to (`jwt.azp`), e.g. `web` or
 *   `billing-service`; a write without an incoming client (a job, a command, the start) has none.
 * - `actor` is there only when someone acts for the user (`jwt.act.sub`: delegation,
 *   impersonation); an actor equal to the user is left out.
 * - `kind` is the kind of the call's context (`asl.kind` of `@leyyo/core`): `http`, `graphql`,
 *   `ws`, `grpc`, `event`, `mqtt`, `cron`, `cli`, `command`, `app` or `test`.
 * - `source` names the call within its kind: the topic of an `event` or `mqtt` call, the job of a
 *   `cron` call.
 *
 * Responses send it as a `SysUserView`.
 */
export interface SysUser {
  user?: string;
  client?: string;
  actor?: string;
  kind?: string;
  source?: string;
}

/**
 * Who wrote a record, as responses send it: `user` and `actor` are lookups read through the users
 * hook of `@leyyo/entity`, `client` through its clients hook; without the hook each is
 * `{ id, name: id }`, and a lookup that the hook could not give is named `?{id}`.
 */
export interface SysUserView {
  user?: DisplayLookup;
  client?: DisplayLookup;
  actor?: DisplayLookup;
  kind?: string;
  source?: string;
}

/**
 * The system fields of every entity as answers send them (the leyyo rule `pag.3`): the front end's
 * type of an entity extends it (`interface Bike extends SystemFields { name: string }`). The
 * repository writes them; `_trashId`, `_schema` and `_auth` stay in the backend.
 */
export interface SystemFields<I extends EntityId = string> {
  id: I;
  /** When it was written first (ISO 8601, UTC). */
  createdAt?: string;
  createdBy?: SysUserView;
  /** When it was written last (ISO 8601, UTC). */
  updatedAt?: string;
  updatedBy?: SysUserView;
  /** The revision: 1 after the insert, raised by every write; sent back by an edit (`?revision=`). */
  _revision?: number;
  /** The actions the caller may take on the record (`?actions=true`, the leyyo rule `pag.4`). */
  _actions?: string[];
}

/**
 * The system fields of a record as it is stored, the form the repository of `@leyyo/entity` reads
 * and writes on the server: it writes all of them on the insert and raises `_revision` with every
 * write. `createdBy` and `updatedBy` are as stored (`SysUser`), not as answers send them
 * (`SystemFields`, `SysUserView`). The hidden ones (`_trashId`, `_schema`, `_auth`) are not here.
 */
export interface StoredFields {
  /** When it was written first (ISO 8601, UTC). */
  createdAt: string;
  createdBy: SysUser;
  /** When it was written last (ISO 8601, UTC). */
  updatedAt: string;
  updatedBy: SysUser;
  /** The revision: 1 after the insert, raised by every write. */
  _revision: number;
}

/**
 * A record of `T` as it is stored, its system fields typed (`StoredFields`): what the reads and
 * writes of a repository give (`repo.get(id)._revision` is a `number`), so an entity class need
 * not declare them (`declare readonly _revision: number`). A field the class declares itself keeps
 * its own type as well (the two types are joined).
 * @example `const bike: Stored<Bike> = await bikes.get(id);`
 */
export type Stored<T> = T & StoredFields;

/**
 * The identity of a record: the FQN of its entity and its id, plus its isolation values only for
 * an isolated entity (an id is unique within its isolation). The one-string URN is only a derived
 * key for event keys and logs, never stored.
 * @example `{ entity: 'velo.shop.Product', id: '42', isolation: { tenant: 't1' } }`
 */
export interface RecordIdentity<I extends EntityId = string> {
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
 * Going out it is filled like a ref, with the lookup of its record.
 * @example `subject: { entity: 'velo.shop.Order', id: '42' }`
 */
export interface RecordRef<I extends EntityId = string> {
  /** The FQN of the entity of the record. */
  entity: string;
  /** The id of the record. */
  id: I;
}

/**
 * The parts of a date, stored next to it (`saleDate` → `saleDateParts`) so lists and reports filter
 * and group by them without date functions; always UTC, like the date.
 */
export interface DateDimension {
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
 * (`MoneyDimension<ExchangeCurrency>` of `@leyyo/caller-geo`). Clients write `currency` and
 * `amount`; the repository writes `values` and `rateAt` and keeps them when the rates change later.
 */
export interface MoneyDimension<C extends string = string> {
  /** The currency the amount really is in. */
  readonly currency: BaseRef<C>;
  /** The real amount, in `currency`. */
  readonly amount: number;
  /** The day of the rates used, `yyyy-mm-dd` (UTC). */
  readonly rateAt: string;
  /** The amount in every exchange currency, rounded to 2 decimals; `values[currency]` is `amount`. */
  readonly values: Readonly<Partial<Record<C, number>>>;
}

/**
 * A quantity with its value in every unit of its kind, e.g. a weight in kg and lb; like
 * `MoneyDimension` but without a day of rates, since units convert at fixed factors
 * (`UnitDimension<WeightUnit>`). `@Units(kind)` of `@leyyo/entity` fills it: clients write `unit`
 * and `quantity`, the repository writes `values`.
 */
export interface UnitDimension<U extends string = string> {
  /** The unit the quantity really is in. */
  readonly unit: BaseRef<U>;
  /** The real quantity, in `unit`. */
  readonly quantity: number;
  /** The quantity in every unit of its kind; `values[unit]` is `quantity`. */
  readonly values: Readonly<Partial<Record<U, number>>>;
}
