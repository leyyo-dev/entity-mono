import type {
  StoreAny,
  StoreCondition,
  StoreGroupValue,
  StoreIndex,
  StoreScalar,
} from '@leyyo/entity';
import {
  SqlBuilder,
  SqlDialect,
  SqlEntityStore,
  SqlEntityStoreSetup,
  type SqlEntityStoreOptions,
  type SqlSelectNode,
  type SqlSession,
} from '@leyyo/entity-sql';
import { SqlMssql, mssql } from '@leyyo/sql-mssql';

// The `type` of an OPENJSON row.
const TYPE = { null: 0, string: 1, number: 2, boolean: 3, array: 4, object: 5 } as const;
// The collation that compares strings by code point.
const BINARY = 'Latin1_General_100_BIN2_UTF8';
// Splits the sort keys of one path, so each gets the direction.
const ORDER_SEPARATOR = '\u0000';

/** A JSON path of checked segments: `$."a"."b"`. */
function jsonPath(segments: readonly string[]): string {
  return `$${segments.map((s) => `."${s}"`).join('')}`;
}

/** A value of a `LIKE` pattern, its wildcards escaped with `\`. */
function likeEscaped(value: string): string {
  return value.replace(/[\\%_[]/g, (c) => `\\${c}`);
}

/** A scope of `any`: the joins its paths need, by path. */
type Scope = Map<string, string>;

/**
 * Conditions over a `json` column. SQL Server has no function that gives the type of a JSON value,
 * so each path is joined once with `OUTER APPLY OPENJSON(parent)` on its last segment: its `t`
 * is the type (missing: NULL), its `v` the value as text (objects and arrays as JSON). Paths never
 * step into arrays: their keys are indexes, never the names of a path.
 */
class MssqlBuilder extends SqlBuilder {
  private readonly _scopes: { readonly root: string; readonly joins: Scope }[] = [];
  private _joins = 0;

  constructor(dialect: SqlDialect, root: string, isInline = false) {
    super(dialect, root, isInline);
    this._scopes.push({ root, joins: new Map() });
  }

  /** The alias of the join of a path, `j0`; its columns are `t` and `v`. */
  path(path: string): string {
    const scope = this._scopes[this._scopes.length - 1];
    if (scope === undefined) {
      return 'NULL';
    }
    const found = scope.joins.get(path);
    if (found !== undefined) {
      return found;
    }
    const alias = `j${String(this._joins++)}`;
    scope.joins.set(path, alias);
    return alias;
  }

  override from(): string {
    return this._from(this._scopes[0]);
  }

  any(part: StoreAny): string {
    const list = this.path(part.any);
    const name = `v${String(this.variables++)}`;
    const scope = { root: `${name}.[value]`, joins: new Map<string, string>() };
    this._scopes.push(scope);
    try {
      const inner = this.where(part.where);
      return (
        `(${list}.t = ${String(TYPE.array)} AND EXISTS (SELECT 1 FROM OPENJSON(${list}.v) ${name}` +
        `${this._from(scope)} WHERE ${name}.[type] = ${String(TYPE.object)} AND ${inner}))`
      );
    } finally {
      this._scopes.pop();
    }
  }

  aggregate(value: StoreGroupValue): string {
    if (value.path === undefined) {
      return 'CAST(COUNT(*) AS float)';
    }
    const x = this.path(value.path);
    if (value.fn === 'count') {
      return `CAST(COUNT(CASE WHEN ${x}.t IS NOT NULL AND ${x}.t <> 0 THEN 1 END) AS float)`;
    }
    return `${value.fn.toUpperCase()}(CASE WHEN ${x}.t = ${String(TYPE.number)} THEN TRY_CAST(${x}.v AS float) END)`;
  }

  /**
   * The object as JSON text: `{`, a `,"key":value` per present key (the value as JSON text, an
   * object nested), the first comma cut, `}`. SQL Server has no function that builds JSON of a
   * value of any type.
   */
  protected project(nodes: readonly SqlSelectNode[]): string {
    const parts = nodes.map((n) => {
      const x = this.path(n.path);
      const whole = `CONCAT(N',"${n.key}":', ${this.groupKey(n.path)})`;
      const object =
        n.children.length === 0
          ? ''
          : `WHEN ${x}.t = ${String(TYPE.object)} THEN CONCAT(N',"${n.key}":', ${this.project(n.children)}) `;
      return `CASE WHEN ${x}.t IS NULL THEN N'' ${object}ELSE ${whole} END`;
    });
    return `CONCAT(N'{', STUFF(CONCAT(${[...parts, "N''", "N''"].join(', ')}), 1, 1, N''), N'}')`;
  }

  /** The value as JSON text, read back with `JSON.parse`; NULL when missing. */
  groupKey(path: string): string {
    const x = this.path(path);
    return (
      `CASE WHEN ${x}.t = ${String(TYPE.string)} THEN '"' + STRING_ESCAPE(${x}.v, 'json') + '"' ` +
      `WHEN ${x}.t = ${String(TYPE.null)} THEN 'null' ELSE ${x}.v END`
    );
  }

  /** Missing, null, false, true, numbers, strings, arrays, objects; then the value. */
  orderKey(path: string): string {
    const x = this.path(path);
    const rank =
      `CASE WHEN ${x}.t IS NULL THEN 0 WHEN ${x}.t = 0 THEN 1 ` +
      `WHEN ${x}.t = 3 AND ${x}.v = 'false' THEN 2 WHEN ${x}.t = 3 THEN 3 WHEN ${x}.t = 2 THEN 4 ` +
      `WHEN ${x}.t = 1 THEN 5 WHEN ${x}.t = 4 THEN 6 ELSE 7 END`;
    const number = `CASE WHEN ${x}.t = 2 THEN TRY_CAST(${x}.v AS float) END`;
    const text = `CASE WHEN ${x}.t = 1 THEN ${x}.v END COLLATE ${BINARY}`;
    return [rank, number, text].join(ORDER_SEPARATOR);
  }

  compare(x: string, condition: Pick<StoreCondition, 'op' | 'values'>): string {
    const values = condition.values ?? [];
    const [first, second] = values as [StoreScalar, StoreScalar];
    const t = `${x}.t`;
    const v = `${x}.v`;
    const text = `${v} COLLATE ${BINARY}`;
    const isValued = `${t} IS NOT NULL AND ${t} <> ${String(TYPE.null)}`;
    const isString = `${t} = ${String(TYPE.string)}`;
    const isNumber = `${t} = ${String(TYPE.number)}`;
    const isArray = `${t} = ${String(TYPE.array)}`;
    const isObject = `${t} = ${String(TYPE.object)}`;
    const str = (value: unknown): string =>
      this.param(String(value), (p) => `CAST(${p} AS nvarchar(max))`);
    const num = (value: number): string => this.param(value, (p) => `CAST(${p} AS float)`);
    // A scalar at the column of type `type` and value `value` (`e.[type]`, `e.[value]`).
    const equals = (type: string, value: string, scalar: StoreScalar): string => {
      if (typeof scalar === 'number') {
        return `(${type} = ${String(TYPE.number)} AND TRY_CAST(${value} AS float) = ${num(scalar)})`;
      }
      if (typeof scalar === 'boolean') {
        return `(${type} = ${String(TYPE.boolean)} AND ${value} = '${String(scalar)}')`;
      }
      return `(${type} = ${String(TYPE.string)} AND ${value} COLLATE ${BINARY} = ${str(scalar)})`;
    };
    const oneOf = (): string => `(${values.map((s) => equals(t, v, s)).join(' OR ')})`;
    const element = (scalar: StoreScalar): string =>
      `EXISTS (SELECT 1 FROM OPENJSON(${v}) e WHERE ${equals('e.[type]', 'e.[value]', scalar)})`;
    const all = (): string => `(${values.map((s) => element(s)).join(' AND ')})`;
    const some = (): string => `(${values.map((s) => element(s)).join(' OR ')})`;
    const keys = (): string =>
      `(${[...new Set(values.map(String))]
        .map((k) => `EXISTS (SELECT 1 FROM OPENJSON(${v}) e WHERE e.[key] = ${str(k)})`)
        .join(' AND ')})`;
    const like = (pattern: string): string => `${text} LIKE ${str(pattern)} ESCAPE '\\'`;
    const ordered = (op: string): string =>
      typeof first === 'number'
        ? `(${isNumber} AND TRY_CAST(${v} AS float) ${op} ${num(first)})`
        : `(${isString} AND ${text} ${op} ${str(first)})`;
    const between = (not: string): string =>
      typeof first === 'number'
        ? `(${isNumber} AND TRY_CAST(${v} AS float) ${not}BETWEEN ${num(first)} AND ${num(second as number)})`
        : `(${isString} AND ${text} ${not}BETWEEN ${str(first)} AND ${str(second)})`;
    const starts = (): string => like(`${likeEscaped(String(first))}%`);
    const ends = (): string => like(`%${likeEscaped(String(first))}`);
    const contains = (): string => like(`%${likeEscaped(String(first))}%`);
    // REGEXP_LIKE takes no nvarchar(max) pattern.
    const regex = (): string =>
      `REGEXP_LIKE(${v}, ${this.param(this.pattern(first), (p) => `CAST(${p} AS nvarchar(4000))`)})`;
    switch (condition.op) {
      case 'null':
        return `${t} = ${String(TYPE.null)}`;
      case 'not-null':
        return `(${isValued})`;
      case 'undefined':
        return `${t} IS NULL`;
      case 'not-undefined':
        return `${t} IS NOT NULL`;
      case 'true':
        return `(${t} = ${String(TYPE.boolean)} AND ${v} = 'true')`;
      case 'false':
        return `(${t} = ${String(TYPE.boolean)} AND ${v} = 'false')`;
      case 'empty-array':
        return `(${isArray} AND NOT EXISTS (SELECT 1 FROM OPENJSON(${v})))`;
      case 'not-empty-array':
        return `(${isArray} AND EXISTS (SELECT 1 FROM OPENJSON(${v})))`;
      case 'eq':
        return equals(t, v, first);
      case 'not-eq':
        return `(${isValued} AND NOT ${equals(t, v, first)})`;
      case 'gt':
        return ordered('>');
      case 'gte':
        return ordered('>=');
      case 'lt':
        return ordered('<');
      case 'lte':
        return ordered('<=');
      case 'between':
        return between('');
      case 'not-between':
        return between('NOT ');
      case 'starts':
        return `(${isString} AND ${starts()})`;
      case 'not-starts':
        return `(${isString} AND NOT (${starts()}))`;
      case 'ends':
        return `(${isString} AND ${ends()})`;
      case 'not-ends':
        return `(${isString} AND NOT (${ends()}))`;
      case 'contains':
        return `(${isString} AND ${contains()})`;
      case 'not-contains':
        return `(${isString} AND NOT (${contains()}))`;
      case 'matches':
        return `(${isString} AND ${regex()})`;
      case 'not-matches':
        return `(${isString} AND NOT ${regex()})`;
      case 'in':
        return oneOf();
      case 'not-in':
        return `(${isValued} AND NOT ${oneOf()})`;
      case 'includes':
        return `(${isArray} AND ${all()})`;
      case 'not-includes':
        return `(${isArray} AND NOT ${all()})`;
      case 'intersects':
        return `(${isArray} AND ${some()})`;
      case 'not-intersects':
        return `(${isArray} AND NOT ${some()})`;
      case 'exists':
        return `(${isObject} AND ${keys()})`;
      case 'not-exists':
        return `(${isObject} AND NOT ${keys()})`;
    }
  }

  protected override when(test: string, then: string): string {
    return `(${test} AND ${then})`;
  }

  /** The joins of a scope: one OPENJSON of the parent per path, on its last segment. */
  private _from(scope: { readonly root: string; readonly joins: Scope } | undefined): string {
    if (scope === undefined) {
      return '';
    }
    return [...scope.joins]
      .map(([path, alias]) => {
        const segments = this.segments(path);
        const last = segments.pop() ?? path;
        return (
          ` OUTER APPLY (SELECT TOP 1 o.[type] AS t, o.[value] AS v FROM OPENJSON(${scope.root}, ` +
          `'${jsonPath(segments)}') o WHERE o.[key] = N'${last}') ${alias}`
        );
      })
      .join('');
  }
}

/**
 * The SQL of SQL Server 2025 and Azure SQL: the native `json` column, `@p0` placeholders,
 * `UPDLOCK` row locks, `OFFSET ... FETCH` windows. Unique indexes on JSON fields are not enforced:
 * an index on a computed column counts every NULL, and a filtered index cannot name one.
 */
class MssqlDialect extends SqlDialect {
  override readonly isTrue = '1 = 1';
  override readonly isFalse = '1 = 0';
  readonly hasUniqueIndexes = false;

  quote(name: string): string {
    return `[${name}]`;
  }

  placeholder(position: number): string {
    return `@p${String(position - 1)}`;
  }

  jsonParam(placeholder: string): string {
    return `CAST(${placeholder} AS json)`;
  }

  value(raw: unknown): Record<string, unknown> {
    return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
  }

  groupKey(raw: unknown): unknown {
    return typeof raw === 'string' ? (JSON.parse(raw) as unknown) : null;
  }

  builder(root: string, isInline = false): SqlBuilder {
    return new MssqlBuilder(this, root, isInline);
  }

  locked(columns: string, table: string, where: string): string {
    return `SELECT ${columns} FROM ${table} d WITH (UPDLOCK, ROWLOCK, HOLDLOCK) WHERE ${where}`;
  }

  window(limit: number | undefined, offset: number | undefined, isOrdered: boolean): string {
    if (limit === undefined && offset === undefined) {
      return '';
    }
    // OFFSET ... FETCH needs an ORDER BY.
    return [
      isOrdered ? '' : 'ORDER BY (SELECT NULL)',
      `OFFSET ${String(offset ?? 0)} ROWS`,
      limit === undefined ? '' : `FETCH NEXT ${String(limit)} ROWS ONLY`,
    ]
      .filter((p) => p !== '')
      .join(' ');
  }

  /** SQL Server sorts NULL first in ASC and last in DESC already. */
  order(expression: string, direction: 'asc' | 'desc'): string {
    const suffix = direction === 'asc' ? ' ASC' : ' DESC';
    return expression
      .split(ORDER_SEPARATOR)
      .map((e) => `${e}${suffix}`)
      .join(', ');
  }

  createTable(table: string, name: string): readonly string[] {
    return [
      `IF OBJECT_ID(N'${table}', N'U') IS NULL CREATE TABLE ${table} (` +
        `[key] nvarchar(250) COLLATE ${BINARY} NOT NULL CONSTRAINT [PK_${name}] PRIMARY KEY, ` +
        '[value] json NOT NULL, [cas] char(36) NOT NULL)',
    ];
  }

  /**
   * A computed column per field (`JSON_VALUE` of its path) and an index on them; the conditions of
   * a partial index are left out, so it covers every record.
   */
  createIndex(table: string, index: StoreIndex): readonly string[] {
    if (index.isList === true) {
      // SQL Server indexes no elements of a JSON list; the conditions read them through OPENJSON.
      return [];
    }
    const columns = index.fields.map((f, i) => ({
      name: `${index.name}_${String(i)}`,
      path: jsonPath(f.split('.')),
    }));
    return [
      ...columns.map(
        (c) =>
          `IF COL_LENGTH(N'${table}', N'${c.name}') IS NULL ALTER TABLE ${table} ADD [${c.name}] AS ` +
          `CAST(JSON_VALUE(CAST([value] AS nvarchar(max)), '${c.path}') AS nvarchar(450))`,
      ),
      `IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'${index.name}' AND object_id = ` +
        `OBJECT_ID(N'${table}')) CREATE INDEX [${index.name}] ON ${table} (` +
        `${columns.map((c) => `[${c.name}]`).join(', ')})`,
    ];
  }

  isPrimaryKey(constraint: string): boolean {
    return constraint.startsWith('PK_');
  }
}

/** The setup of `MssqlEntityStore`: `.database(...)`, `.schema(...)`, `.attach()`. */
export class MssqlEntityStoreSetup extends SqlEntityStoreSetup<MssqlEntityStore, SqlMssql> {}

/**
 * An entity store on SQL Server 2025 and Azure SQL, over a database of `@leyyo/sql-mssql`:
 * `MssqlEntityStore.create().database('main').schema('sales').attach()`. A collection is a table
 * `(key nvarchar(250) PRIMARY KEY, value json, cas char(36))` on the native `json` type; older
 * versions, which have no such type, are not supported.
 */
export class MssqlEntityStore extends SqlEntityStore<SqlMssql> {
  readonly dialect: SqlDialect = new MssqlDialect();

  /** The setup of a SQL Server entity store. */
  static create(name?: string): MssqlEntityStoreSetup {
    return new MssqlEntityStoreSetup(name, (o, n) => new MssqlEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<SqlEntityStoreOptions<SqlMssql>>>,
  ) {
    super('mssql', name, options, SqlMssql);
  }

  /** Runs the work in an mssql transaction, rolled back when it throws. */
  async inTransaction<T>(work: (session: SqlSession) => Promise<T>): Promise<T> {
    const database = this.native;
    const transaction = new mssql.Transaction(database.native);
    const session: SqlSession = {
      run: async (sql, params) => {
        try {
          const request = new mssql.Request(transaction);
          (params ?? []).forEach((value, i) => {
            request.input(`p${String(i)}`, value);
          });
          const result = await request.query(sql);
          const [rows] = result.recordsets as unknown as Record<string, unknown>[][];
          return rows === undefined
            ? { rows: [], affected: result.rowsAffected.reduce((a, b) => a + b, 0) }
            : { rows, affected: 0 };
        } catch (e) {
          throw database.mapError(e);
        }
      },
    };
    await transaction.begin();
    try {
      const result = await work(session);
      await transaction.commit();
      return result;
    } catch (e) {
      await transaction.rollback().catch(() => undefined);
      throw e;
    }
  }
}
