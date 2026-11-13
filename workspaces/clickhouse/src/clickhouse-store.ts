import { container, DeveloperError, Token, type ErrorParams } from '@leyyo/core';
import { ColumnarAuthenticationError, ColumnarUnavailableError, columnars } from '@leyyo/columnar';
import { ColumnarClickhouse } from '@leyyo/columnar-clickhouse';
import {
  EntityStore,
  EntityStoreSetup,
  StoreChangedError,
  StoreCollection,
  StoreExistsError,
  StoreMissingError,
  StoreUnavailableError,
  storeCheck,
  type StoreCapabilities,
  type StoreGroupQuery,
  type StoreGroupResult,
  type StoreIndex,
  type StorePatch,
  type StoreQuery,
  type StoreRecord,
  type StoreValue,
  type StoreWhere,
  type StoreWriteOptions,
} from '@leyyo/entity';
import { ClickhouseBuilder } from './builder.ts';

/** How the ClickHouse database of the store is given: its name, a DI token or itself (`prv.6.3`). */
export type ClickhouseDatabaseRef = string | Token<ColumnarClickhouse> | ColumnarClickhouse;

/** Options the setup collects, by setup method. */
export interface ClickhouseEntityStoreOptions {
  readonly database?: ClickhouseDatabaseRef;
}

/**
 * A plain column of a collection's table, computed by ClickHouse from the record when a row is
 * written (`MATERIALIZED`), so reports and BI tools read it without JSON functions.
 */
export interface ClickhouseColumn {
  /** The column name; snake_case. */
  readonly name: string;
  /** The dotted path of the value in the record. */
  readonly path: string;
  /** The ClickHouse type of the value, made `Nullable`: `UInt16`, `Decimal(18, 2)`, `String`. */
  readonly type: string;
}

/** The setup of `ClickhouseEntityStore`: `.database(...)`, `.attach()`. */
export class ClickhouseEntityStoreSetup extends EntityStoreSetup<
  ClickhouseEntityStore,
  ClickhouseEntityStoreOptions
> {
  /**
   * The ClickHouse database of `@leyyo/columnar-clickhouse` the tables live in (its default
   * database), by its name, a DI token or itself; `main` when left out.
   */
  database(database: ClickhouseDatabaseRef): this {
    return this.set('database', database);
  }
}

const COLUMN = /^[a-z][a-z0-9_]*$/;
const TYPE = /^[A-Za-z][A-Za-z0-9_]*(\([0-9, ]+\))?$/;
// The columns of every table; a plain column never takes one of these names.
const OWN_COLUMNS: ReadonlySet<string> = new Set(['key', 'value', 'cas', 'is_deleted', 'doc']);

/** The CAS of the last write of the process, so CAS values only grow. */
let lastCas = 0;

/**
 * A new CAS: microseconds since the epoch, above the last one. It is also the version of the row
 * (`ReplacingMergeTree(cas, is_deleted)`), so the latest write wins.
 */
function newCas(): number {
  lastCas = Math.max(Date.now() * 1000, lastCas + 1);
  return lastCas;
}

/** Whether a value is a plain object (not an array, not null). */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The body after a patch: set paths are created, a parent that is not an object is replaced. */
function patched(value: StoreValue, patch: StorePatch): StoreValue {
  const next = structuredClone(value);
  for (const [path, v] of Object.entries(patch.set ?? {})) {
    const segments = path.split('.');
    const last = segments.pop() ?? path;
    let target: Record<string, unknown> = next;
    for (const segment of segments) {
      const child = target[segment];
      target = isObject(child) ? child : (target[segment] = {});
    }
    target[last] = structuredClone(v);
  }
  for (const path of patch.unset ?? []) {
    const segments = path.split('.');
    const last = segments.pop() ?? path;
    let parent: unknown = next;
    for (const segment of segments) {
      parent = isObject(parent) ? parent[segment] : undefined;
    }
    if (isObject(parent)) {
      Reflect.deleteProperty(parent, last);
    }
  }
  return next;
}

/**
 * An entity store on ClickHouse, over a database of `@leyyo/columnar-clickhouse`:
 * `ClickhouseEntityStore.create('analytics').database('main').attach()`. It is a replica for
 * reports, fed from the outbox of the store that owns the records (`ClickhouseEntityMirror`), never
 * written by repositories: it has no transactions, so a repository refuses it
 * (`leyyo.entity.no-transactions`).
 *
 * A collection is a `ReplacingMergeTree(cas, is_deleted)` table ordered by `key`:
 * `(key String, value String, cas UInt64, is_deleted UInt8)`, the record as JSON text, plus `doc
 * JSON` (the record as ClickHouse's JSON type, a typed subcolumn per path for BI tools) and the
 * plain columns of `ensureColumns`, all computed from `value` when a row is written. A write adds
 * a row, a removal a row with `is_deleted`; reads use `FINAL`, so only the latest row of a key
 * counts. Every condition, order and group runs in ClickHouse over the JSON text.
 *
 * ClickHouse has no row locks or compare-and-set: `insert`, `replace`, `patch`, `remove` and
 * `increment` read, check and then write, which is right for one writer per key (the mirror, whose
 * events of a record come in order), not for writers that race.
 */
export class ClickhouseEntityStore extends EntityStore<ColumnarClickhouse> {
  private readonly _given: ClickhouseDatabaseRef | undefined;
  private _resolved: ColumnarClickhouse | undefined;

  /** The setup of a ClickHouse entity store. */
  static create(name?: string): ClickhouseEntityStoreSetup {
    return new ClickhouseEntityStoreSetup(name, (o, n) => new ClickhouseEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<ClickhouseEntityStoreOptions>>,
  ) {
    super('clickhouse', name);
    this._given = options.database;
  }

  /**
   * The ClickHouse database.
   * @throws {DeveloperError} `leyyo.entity.clickhouse.not-connected` before `connect`.
   */
  get native(): ColumnarClickhouse {
    if (this._resolved === undefined) {
      throw new DeveloperError(
        'leyyo.entity.clickhouse.not-connected',
        `The ClickHouse database of the entity store ${this.name} is there once the entity store is connected`,
        {
          store: this.name,
          hint: 'The entity store finds its ClickHouse database at connect, which the host runs at bootstrap.',
          fix: 'Read native after bootstrap (in a handler or an @OnBootstrap step that runs after the stores), not in a constructor.',
        },
      );
    }
    return this._resolved;
  }

  /** Whether the store is connected and its database open. */
  get isConnected(): boolean {
    return this._resolved?.isConnected === true;
  }

  /** No unique indexes and no transactions. */
  get capabilities(): StoreCapabilities {
    return { hasUniqueIndexes: false, hasTransactions: false };
  }

  /**
   * Opens the database when it is not open.
   * @throws {DeveloperError} `leyyo.columnar.not-found`, `leyyo.columnar.wrong-class` and
   * `leyyo.entity.clickhouse.wrong-database`.
   * @throws {StoreUnavailableError} When it cannot be reached.
   */
  async connect(): Promise<void> {
    if (this.isConnected) {
      return;
    }
    const database = this._resolve();
    if (!database.isConnected) {
      await this.mapped({ op: 'connect' }, () => database.connect());
    }
    this._resolved = database;
  }

  /** Lets the database go; it stays open for its other users and closes with its own host. */
  close(): Promise<void> {
    this._resolved = undefined;
    return Promise.resolve();
  }

  /**
   * @throws {DeveloperError} `leyyo.entity.store.invalid-collection`.
   */
  collection(name: string): ClickhouseStoreCollection {
    return new ClickhouseStoreCollection(this, name);
  }

  /** Runs a call on the database; its errors come out as errors of `@leyyo/entity`. */
  async mapped<T>(params: ErrorParams, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      if (e instanceof ColumnarUnavailableError || e instanceof ColumnarAuthenticationError) {
        throw StoreUnavailableError.from(e, { store: this.name, ...params });
      }
      throw e;
    }
  }

  protected async sendPing(): Promise<void> {
    await this.mapped({ op: 'ping' }, () => this.native.ping());
  }

  /** Never called: the base refuses a transaction of a store without them. */
  protected runTransaction<T>(): Promise<T> {
    throw new DeveloperError(
      'leyyo.entity.clickhouse.no-transactions',
      `The entity store ${this.name} (clickhouse) has no transactions`,
      {
        store: this.name,
        hint: 'ClickHouse writes rows one by one; nothing groups them into one atomic change.',
        fix: 'Write the records in the store that owns them and let ClickhouseEntityMirror copy them here.',
      },
    );
  }

  /**
   * The database given by its name, a DI token or itself.
   * @throws {DeveloperError} `leyyo.entity.clickhouse.wrong-database` for a database of another kind.
   */
  private _resolve(): ColumnarClickhouse {
    const given = this._given;
    const database: unknown =
      given === undefined || typeof given === 'string'
        ? columnars.get(given)
        : given instanceof Token
          ? container.get(given)
          : given;
    if (!(database instanceof ColumnarClickhouse)) {
      throw new DeveloperError(
        'leyyo.entity.clickhouse.wrong-database',
        `The columnar database of the entity store ${this.name} is not a ClickHouse database`,
        {
          store: this.name,
          hint: 'ClickhouseEntityStore works on a connection of @leyyo/columnar-clickhouse only.',
          fix: "Point .database(...) at a ColumnarClickhouse connection: ColumnarClickhouse.create('main') with ClickhouseEntityStore.create('analytics').database('main').",
        },
      );
    }
    return database;
  }
}

/** A row as read: the key, the JSON text and the CAS (a string, as a 64-bit integer). */
interface ClickhouseRow {
  readonly key: string;
  readonly value: string;
  readonly cas: string;
}

/** A collection of a ClickHouse entity store: a table of the database. */
export class ClickhouseStoreCollection extends StoreCollection<string> {
  private readonly _store: ClickhouseEntityStore;

  /**
   * Takes the store and the name.
   * @throws {DeveloperError} `leyyo.entity.store.invalid-collection`.
   */
  constructor(store: ClickhouseEntityStore, name: string) {
    super(store, name);
    this._store = store;
  }

  /** The quoted name of the table, in the default database of the connection. */
  get native(): string {
    return `\`${this.name}\``;
  }

  /** The quoted name of the table. */
  get table(): string {
    return this.native;
  }

  /**
   * Adds the plain columns that are missing, each computed from the record when a row is written
   * (`MATERIALIZED`, `Nullable` of its type: `NULL` when the record has no value of the type
   * there); older rows compute it when read. Run by a command, after `ensureCollection`.
   * @throws {DeveloperError} `leyyo.entity.clickhouse.invalid-column`.
   */
  async ensureColumns(columns: readonly ClickhouseColumn[]): Promise<void> {
    for (const column of columns) {
      this._checkColumn(column);
    }
    for (const column of columns) {
      const keys = storeCheck
        .path(column.path)
        .map((s) => `'${s}'`)
        .join(', ');
      const type = `Nullable(${column.type})`;
      await this._run(
        undefined,
        `ALTER TABLE ${this.table} ADD COLUMN IF NOT EXISTS \`${column.name}\` ${type} ` +
          `MATERIALIZED JSONExtract(value, ${keys}, '${type}')`,
      );
    }
  }

  protected async readOne(key: string): Promise<StoreRecord | undefined> {
    const rows = await this._select(key, 'key = {key:String}', { key });
    return rows[0] === undefined ? undefined : this._record(rows[0]);
  }

  protected async readMany(keys: readonly string[]): Promise<(StoreRecord | undefined)[]> {
    const rows = await this._select(undefined, 'key IN {keys:Array(String)}', { keys: [...keys] });
    const byKey = new Map(rows.map((r) => [r.key, this._record(r)]));
    return keys.map((k) => byKey.get(k));
  }

  protected async checkExists(key: string): Promise<boolean> {
    return (await this.readOne(key)) !== undefined;
  }

  /** Checks the key, then writes; for one writer per key. */
  protected async writeNew(key: string, value: StoreValue): Promise<string | undefined> {
    if (await this.checkExists(key)) {
      throw new StoreExistsError({ store: this.store.name, collection: this.name, key });
    }
    return this._write(key, value);
  }

  protected async writeReplace(
    key: string,
    value: StoreValue,
    options: StoreWriteOptions,
  ): Promise<string | undefined> {
    await this._current(key, options);
    return this._write(key, value);
  }

  protected async writeUpsert(key: string, value: StoreValue): Promise<string | undefined> {
    return this._write(key, value);
  }

  protected async writePatch(
    key: string,
    patch: StorePatch,
    options: StoreWriteOptions,
  ): Promise<string | undefined> {
    const found = await this._current(key, options);
    return this._write(key, patched(found.value, patch));
  }

  protected async writeRemove(key: string, options: StoreWriteOptions): Promise<void> {
    await this._current(key, options);
    await this._write(key, {}, true);
  }

  /** A counter is a record `{ value }`, read and written again. */
  protected async writeIncrement(key: string, delta: number, initial: number): Promise<number> {
    const found = await this.readOne(key);
    const next = found === undefined ? initial : Number(found.value['value'] ?? 0) + delta;
    await this._write(key, { ...found?.value, value: next });
    return next;
  }

  protected async readQuery(query: StoreQuery): Promise<StoreRecord[]> {
    const sql = new ClickhouseBuilder();
    const where = sql.where(query.where ?? []);
    const order = (query.orderBy ?? []).flatMap((o) => sql.orderKeys(o.path, o.direction));
    const statement = [
      `SELECT key, value, cas FROM ${this._live()} WHERE ${where}`,
      order.length > 0 ? `ORDER BY ${order.join(', ')}` : '',
      this._window(query.limit, query.offset),
    ]
      .filter((p) => p !== '')
      .join(' ');
    const rows = await this._run<ClickhouseRow>(undefined, statement, sql.parameters);
    return rows.map((r) => this._record(r));
  }

  protected async readCount(where: readonly StoreWhere[]): Promise<number> {
    const sql = new ClickhouseBuilder();
    const condition = sql.where(where);
    const rows = await this._run<{ n: string }>(
      undefined,
      `SELECT count() AS n FROM ${this._live()} WHERE ${condition}`,
      sql.parameters,
    );
    return Number(rows[0]?.n ?? 0);
  }

  protected async readGroups(query: StoreGroupQuery): Promise<StoreGroupResult> {
    const sql = new ClickhouseBuilder();
    const where = sql.where(query.where ?? []);
    const groupBy = query.groupBy.map((p) => sql.groupKey(p));
    const having = (query.having ?? []).map((h) => {
      const value = query.values.find((v) => v.as === h.as);
      return value === undefined ? '1' : `(${sql.having(sql.aggregate(value), h)})`;
    });
    const columns = [
      ...groupBy.map((g, i) => `${g} AS g${String(i)}`),
      ...query.values.map((v, i) => `${sql.aggregate(v)} AS a${String(i)}`),
    ];
    const grouped = [
      `SELECT ${columns.join(', ')} FROM ${this._live()} WHERE ${where}`,
      groupBy.length > 0 ? `GROUP BY ${groupBy.map((_g, i) => `g${String(i)}`).join(', ')}` : '',
      having.length > 0 ? `HAVING ${having.join(' AND ')}` : '',
    ]
      .filter((p) => p !== '')
      .join(' ');
    const order = (query.orderBy ?? []).flatMap((o) => {
      const at = query.groupBy.indexOf(o.by);
      if (at !== -1) {
        return sql.orderKeysOfJson(`g${String(at)}`, o.direction);
      }
      const alias = `a${String(query.values.findIndex((v) => v.as === o.by))}`;
      return [o.direction === 'asc' ? `${alias} ASC NULLS FIRST` : `${alias} DESC NULLS LAST`];
    });
    const page = [
      `SELECT * FROM (${grouped}) t`,
      order.length > 0 ? `ORDER BY ${order.join(', ')}` : '',
      this._window(query.limit, query.offset),
    ]
      .filter((p) => p !== '')
      .join(' ');
    const rows = await this._run<Record<string, unknown>>(undefined, page, sql.parameters);
    const [total] = await this._run<{ n: string }>(
      undefined,
      `SELECT count() AS n FROM (${grouped}) t`,
      sql.parameters,
    );
    return {
      groups: rows.map((r) => ({
        keys: query.groupBy.map((_p, i) => JSON.parse(String(r[`g${String(i)}`])) as unknown),
        values: Object.fromEntries(
          query.values.map((v, i) => {
            const raw = r[`a${String(i)}`];
            return [v.as, raw === null || raw === undefined ? null : Number(raw)];
          }),
        ),
      })),
      total: Number(total?.n ?? 0),
    };
  }

  /** Creates the table unless it exists. */
  protected async writeCollection(): Promise<void> {
    await this._run(
      undefined,
      `CREATE TABLE IF NOT EXISTS ${this.table} (key String, value String, cas UInt64, ` +
        `is_deleted UInt8 DEFAULT 0, doc JSON MATERIALIZED value::JSON) ` +
        'ENGINE = ReplacingMergeTree(cas, is_deleted) ORDER BY key',
    );
  }

  /**
   * A data-skipping index (`bloom_filter`) over the paths' JSON texts, or over the elements of the
   * list (`isList`, the JSON texts `intersects` and `includes` compare). ClickHouse has no partial
   * indexes, so the conditions of `where` are left out: the index covers every row, which only
   * makes it larger.
   */
  protected async writeIndex(index: StoreIndex): Promise<void> {
    const fn = index.isList === true ? 'JSONExtractArrayRaw' : 'JSONExtractRaw';
    const fields = index.fields
      .map(
        (f) =>
          `${fn}(value, ${storeCheck
            .path(f)
            .map((s) => `'${s}'`)
            .join(', ')})`,
      )
      .join(', ');
    await this._run(
      undefined,
      `ALTER TABLE ${this.table} ADD INDEX IF NOT EXISTS \`${index.name}\` (${fields}) ` +
        'TYPE bloom_filter GRANULARITY 1',
    );
  }

  /** The latest row of every live key. */
  private _live(): string {
    return `(SELECT key, value, cas FROM ${this.table} FINAL WHERE is_deleted = 0)`;
  }

  private _window(limit: number | undefined, offset: number | undefined): string {
    return [
      limit === undefined ? '' : `LIMIT ${String(limit)}`,
      offset === undefined || offset === 0 ? '' : `OFFSET ${String(offset)}`,
    ]
      .filter((p) => p !== '')
      .join(' ');
  }

  /**
   * The record of the key, checked against the CAS of the write.
   * @throws {StoreMissingError} When there is none.
   * @throws {StoreChangedError} When `cas` is given and differs.
   */
  private async _current(key: string, options: StoreWriteOptions): Promise<StoreRecord> {
    const found = await this.readOne(key);
    if (found === undefined) {
      throw new StoreMissingError({ store: this.store.name, collection: this.name, key });
    }
    if (options.cas !== undefined && options.cas !== found.cas) {
      throw new StoreChangedError({ store: this.store.name, collection: this.name, key });
    }
    return found;
  }

  /** Adds the row of a write (or of a removal); its CAS. */
  private async _write(key: string, value: StoreValue, isDeleted = false): Promise<string> {
    const cas = newCas();
    await this._store.mapped({ collection: this.name, key, op: 'write' }, () =>
      this._store.native.insert(this.name, [
        { key, value: JSON.stringify(value), cas, is_deleted: isDeleted ? 1 : 0 },
      ]),
    );
    return String(cas);
  }

  private async _select(
    key: string | undefined,
    where: string,
    parameters: Record<string, unknown>,
  ): Promise<ClickhouseRow[]> {
    return this._run<ClickhouseRow>(
      key,
      `SELECT key, value, cas FROM ${this.table} FINAL WHERE ${where} AND is_deleted = 0`,
      parameters,
    );
  }

  private _record(row: ClickhouseRow): StoreRecord {
    return {
      key: row.key,
      value: JSON.parse(row.value) as StoreValue,
      cas: row.cas,
    };
  }

  /**
   * @throws {DeveloperError} `leyyo.entity.clickhouse.invalid-column`.
   */
  private _checkColumn(column: ClickhouseColumn): void {
    storeCheck.path(column.path);
    if (!COLUMN.test(column.name) || OWN_COLUMNS.has(column.name) || !TYPE.test(column.type)) {
      throw new DeveloperError(
        'leyyo.entity.clickhouse.invalid-column',
        `A plain column of ${this.name} has a snake_case name of its own and a ClickHouse type: ${column.name} ${column.type}`,
        {
          collection: this.name,
          name: column.name,
          type: column.type,
          hint: `Column names go into DDL unquoted by meaning and must not clash with ${[...OWN_COLUMNS].join(', ')}; the type is one ClickHouse type, made Nullable here.`,
          fix: "Give a column like { name: 'sale_date_year', path: 'saleDateParts.year', type: 'UInt16' }; clickhouseColumns.of(definition) makes them for an entity.",
        },
      );
    }
  }

  private async _run<R>(
    key: string | undefined,
    statement: string,
    parameters?: Record<string, unknown>,
  ): Promise<R[]> {
    const params: ErrorParams =
      key === undefined ? { collection: this.name } : { collection: this.name, key };
    const result = await this._store.mapped(params, () =>
      this._store.native.execute<R>(statement, parameters),
    );
    return result.rows;
  }
}
