import { DeveloperError, type ErrorParams } from '@leyyo/core';
import { ColumnarAuthenticationError, ColumnarUnavailableError, columnars } from '@leyyo/columnar';
import { ColumnarClickhouse } from '@leyyo/columnar-clickhouse';
import {
  RecordStoreSetup,
  PooledRecordStore,
  type RecordStore,
  StoreChangedError,
  StoreCollection,
  StoreExistsError,
  StoreMissingError,
  StoreUnavailableError,
  storeCheck,
  storeMatcher,
  type PooledConnectionRef,
  type StoreCapabilities,
  type StoreRecordCapabilities,
  type StoreGroupQuery,
  type StoreGroupResult,
  type StoreIndex,
  type StorePatch,
  type StoreQuery,
  type StoreRecord,
  type StoreValue,
  type StoreWhere,
  type StoreWriteOptions,
  storePatcher,
} from '@leyyo/record';
import { ClickhouseBuilder } from './builder.ts';

/** Options the setup collects, by setup method. */
export interface ClickhouseRecordStoreOptions {
  readonly database?: PooledConnectionRef<ColumnarClickhouse>;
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

/** The setup of `ClickhouseRecordStore`: `.database(...)`, `.attach()`. */
export class ClickhouseRecordStoreSetup extends RecordStoreSetup<
  ClickhouseRecordStore,
  ClickhouseRecordStoreOptions
> {
  /**
   * The ClickHouse database of `@leyyo/columnar-clickhouse` the tables live in (its default
   * database), by its name, a DI token or itself; `main` when left out.
   */
  database(database: PooledConnectionRef<ColumnarClickhouse>): this {
    return this.set('database', database);
  }
}

const COLUMN = /^[a-z][a-z0-9_]*$/;
const TYPE = /^[A-Za-z][A-Za-z0-9_]*(\([0-9, ]+\))?$/;
// The columns of every table; a plain column never takes one of these names.
const OWN_COLUMNS: ReadonlySet<string> = new Set(['key', 'value', 'cas', 'is_deleted', 'doc']);

/** The CAS of the last write of the process, so CAS values only grow. */
let lastCas = 0;
/** The last version of a mirrored state (`versionOf`). */
let lastVersion = 0;

/**
 * A new CAS: microseconds since the epoch, above the last one. It is also the version of the row
 * (`ReplacingMergeTree(cas, is_deleted)`), so the latest write wins.
 */
function newCas(): number {
  lastCas = Math.max(Date.now() * 1000, lastCas + 1);
  return lastCas;
}

/**
 * A version for a state about to be read from another store, by the clock of that store
 * (`RecordStore.now()`), which every pod shares: above every one this process took before.
 * @internal
 */
export async function versionOf(source: RecordStore): Promise<number> {
  lastVersion = Math.max((await source.now()) * 1000, lastVersion + 1);
  return lastVersion;
}

/**
 * A record store on ClickHouse, over a database of `@leyyo/columnar-clickhouse`:
 * `ClickhouseRecordStore.create('analytics').database('main').attach()`. It is a replica for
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
export class ClickhouseRecordStore extends PooledRecordStore<ColumnarClickhouse> {
  /** The setup of a ClickHouse record store. */
  static create(name?: string): ClickhouseRecordStoreSetup {
    return new ClickhouseRecordStoreSetup(name, (o, n) => new ClickhouseRecordStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<ClickhouseRecordStoreOptions>>,
  ) {
    super('clickhouse', name, options.database, ColumnarClickhouse);
  }

  /** No unique indexes and no transactions. */
  get capabilities(): StoreCapabilities {
    return { hasUniqueIndexes: false, hasTransactions: false };
  }

  /**
   * None of the record layer: ClickHouse has no compare-and-set to claim or sweep under, and it is
   * a replica fed from the outbox, never the owner of system records.
   */
  override get recordCapabilities(): StoreRecordCapabilities {
    return { claimDue: 'none', expire: 'none', clock: 'none' };
  }

  /**
   * @throws {DeveloperError} `leyyo.record.store.invalid-collection`.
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
        throw StoreUnavailableError.from(e, {
          connection: this.name,
          driver: this.tech,
          ...params,
        });
      }
      throw e;
    }
  }

  /** Never called: the base refuses a transaction of a store without them. */
  protected runTransaction<T>(): Promise<T> {
    throw new DeveloperError(
      'leyyo.entity.clickhouse.no-transactions',
      `The record store ${this.name} (clickhouse) has no transactions`,
      {
        store: this.name,
        hint: 'ClickHouse writes rows one by one; nothing groups them into one atomic change.',
        fix: 'Write the records in the store that owns them and let ClickhouseEntityMirror copy them here.',
      },
    );
  }

  protected lookup(name: string | undefined): unknown {
    return columnars.get(name);
  }
}

/** A row as read: the key, the JSON text and the CAS (a string, as a 64-bit integer). */
interface ClickhouseRow {
  readonly key: string;
  readonly value: string;
  readonly cas: string;
}

/** A collection of a ClickHouse record store: a table of the database. */
export class ClickhouseStoreCollection extends StoreCollection<string> {
  private readonly _store: ClickhouseRecordStore;

  /**
   * Takes the store and the name.
   * @throws {DeveloperError} `leyyo.record.store.invalid-collection`.
   */
  constructor(store: ClickhouseRecordStore, name: string) {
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
      throw new StoreExistsError({
        connection: this.store.name,
        driver: this.store.tech,
        collection: this.name,
        key,
      });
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
    return this._write(key, storePatcher.apply(found.value, patch));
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
    const orderBy = query.orderBy ?? [];
    const matched = sql.where(query.where ?? []);
    const where =
      query.after === undefined ? matched : `${matched} AND (${sql.after(orderBy, query.after)})`;
    const order = orderBy.flatMap((o) => sql.orderKeys(o.path, o.direction));
    if (order.length > 0) {
      // The key ends every order, so equal order values never change places between two pages.
      order.push(`key ${storeMatcher.keyDirection(orderBy) === 'asc' ? 'ASC' : 'DESC'}`);
    }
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
    if (storeMatcher.hasGroupOrder(query)) {
      // The group keys the order does not name end it, so pages of groups hold every group once.
      query.groupBy.forEach((path, i) => {
        if (query.orderBy?.some((o) => o.by === path) !== true) {
          order.push(...sql.orderKeysOfJson(`g${String(i)}`, 'asc'));
        }
      });
    }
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
      throw new StoreMissingError({
        connection: this.store.name,
        driver: this.store.tech,
        collection: this.name,
        key,
      });
    }
    if (options.cas !== undefined && options.cas !== found.cas) {
      throw new StoreChangedError({ store: this.store.name, collection: this.name, key });
    }
    return found;
  }

  /**
   * Writes the state of a record another store owns, `undefined` when it is gone there, as of
   * `version`: a `versionOf(source)` taken before the state was read. The row with the
   * highest version counts, so a state read earlier never hides one read later, in whatever order
   * they are written. A record that is gone gets its row also when there is no row to hide yet.
   */
  async mirror(key: string, value: StoreValue | undefined, version: number): Promise<void> {
    await this._write(key, value ?? {}, value === undefined, version);
  }

  /** Adds the row of a write (or of a removal); its CAS. */
  private async _write(
    key: string,
    value: StoreValue,
    isDeleted = false,
    cas = newCas(),
  ): Promise<string> {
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
