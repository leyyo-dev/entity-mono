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
import { SqlOracle, oracledb } from '@leyyo/sql-oracle';

// The `type()` of numbers: parsed JSON numbers, and the binary ones of OSON.
const NUMBER_TYPES = `('number', 'double', 'float')`;
// Splits the sort keys of one path, so each gets the direction.
const ORDER_SEPARATOR = '\u0000';
// Before every string, so Oracle's empty string (NULL) still compares and sorts as one.
const MARK = `'"'`;
// The longest text of a key of an index, per field.
const INDEX_TEXT = 'VARCHAR2(1000)';
// ORA-00955 (the name is taken), ORA-01408 (the columns are indexed already).
const EXISTING = [-955, -1408];

/** A JSON path of checked segments: `$."a"."b"`. */
function jsonPath(segments: readonly string[]): string {
  return `$${segments.map((s) => `."${s}"`).join('')}`;
}

/** A string as a literal of a JSON path: `"a\"b"`, inside a SQL literal. */
function pathString(value: string): string {
  return JSON.stringify(value).replaceAll("'", "''");
}

/** A value of a `LIKE` pattern, its wildcards escaped with `\`. */
function likeEscaped(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** A statement run in PL/SQL, ignoring the errors of `codes` (21c has no `IF NOT EXISTS`). */
function unlessExists(statement: string, codes: readonly number[]): string {
  const delimiter = ['~', '!', '#', '^', '|'].find((c) => !statement.includes(`${c}'`)) ?? '~';
  const ignored = codes.map((c) => `SQLCODE <> ${String(c)}`).join(' AND ');
  return (
    `BEGIN EXECUTE IMMEDIATE q'${delimiter}${statement}${delimiter}'; ` +
    `EXCEPTION WHEN OTHERS THEN IF ${ignored} THEN RAISE; END IF; END;`
  );
}

/** A path at a root: the JSON it starts at and the path from there. */
interface At {
  readonly root: string;
  readonly segments: readonly string[];
}

/**
 * Conditions over a `JSON` column with the SQL/JSON functions of Oracle. A path is read with
 * `JSON_VALUE`: its type with the `type()` item method (missing: NULL), its value as text or as a
 * number. Lax paths would step into arrays, so a path counts only when each parent is an object.
 */
class OracleBuilder extends SqlBuilder {
  // The paths handed out by `path`, by their alias.
  private readonly _paths = new Map<string, At>();
  // The roots that are elements of an `any` (columns of a JSON_TABLE).
  private readonly _elements = new Set<string>();

  /** An alias of the path at the current root, read back by the other methods. */
  path(path: string): string {
    const alias = `\u0001${String(this._paths.size)}`;
    this._paths.set(alias, { root: this.root, segments: this.segments(path) });
    return alias;
  }

  any(part: StoreAny): string {
    const list = this._at(this.path(part.any));
    const name = `v${String(this.variables++)}`;
    const root = this.root;
    // Oracle chains no JSON_TABLE on a column of another (ORA-40556): an element goes in as text.
    const source = this._elements.has(list.root)
      ? `JSON_SERIALIZE(${list.root} RETURNING CLOB)`
      : list.root;
    this.root = `${name}.e`;
    this._elements.add(this.root);
    try {
      const inner = this.where(part.where);
      return (
        `(${this._type(list)} = 'array' AND EXISTS (SELECT 1 FROM JSON_TABLE(${source}, ` +
        `'${jsonPath(list.segments)}[*]' COLUMNS (e JSON PATH '$')) ${name} ` +
        `WHERE JSON_VALUE(${name}.e, '$.type()') = 'object' AND ${inner}))`
      );
    } finally {
      this.root = root;
    }
  }

  aggregate(value: StoreGroupValue): string {
    if (value.path === undefined) {
      return 'COUNT(*)';
    }
    const at = this._at(this.path(value.path));
    const t = this._type(at);
    if (value.fn === 'count') {
      return `COUNT(CASE WHEN ${t} <> 'null' THEN 1 END)`;
    }
    return `${value.fn.toUpperCase()}(CASE WHEN ${t} IN ${NUMBER_TYPES} THEN ${this._number(at)} END)`;
  }

  /**
   * `JSON_OBJECT` of the present keys (`ABSENT ON NULL`), each value its JSON text (the array
   * wrapper of `_json` cut off), an object nested; returned as `JSON`, which the driver parses.
   */
  protected project(nodes: readonly SqlSelectNode[], isNested = false): string {
    const entries = nodes.map((n) => {
      const at = this._at(this.path(n.path));
      const t = this._type(at);
      const wrapped = this._json(at, 'CLOB');
      const whole = `SUBSTR(${wrapped}, 2, LENGTH(${wrapped}) - 2)`;
      const object =
        n.children.length === 0
          ? ''
          : `WHEN ${t} = 'object' THEN ${this.project(n.children, true)} `;
      return `KEY '${n.key}' VALUE CASE WHEN ${t} IS NULL THEN NULL ${object}ELSE ${whole} END FORMAT JSON`;
    });
    const returning = `RETURNING ${isNested ? 'CLOB' : 'JSON'}`;
    return entries.length === 0
      ? `JSON_OBJECT(${returning})`
      : `JSON_OBJECT(${entries.join(', ')} ABSENT ON NULL ${returning})`;
  }

  /** The value as JSON text in an array, `["x"]`, read back with `JSON.parse`; NULL when missing. */
  groupKey(path: string): string {
    const at = this._at(this.path(path));
    return `CASE WHEN ${this._type(at)} IS NOT NULL THEN ${this._json(at, 'VARCHAR2(4000)')} END`;
  }

  /** Missing, null, false, true, numbers, strings, arrays, objects; then the value. */
  orderKey(path: string): string {
    const at = this._at(this.path(path));
    const t = this._type(at);
    const v = this._text(at);
    const rank =
      `CASE WHEN ${t} IS NULL THEN 0 WHEN ${t} = 'null' THEN 1 ` +
      `WHEN ${t} = 'boolean' AND ${v} = 'false' THEN 2 WHEN ${t} = 'boolean' THEN 3 ` +
      `WHEN ${t} IN ${NUMBER_TYPES} THEN 4 WHEN ${t} = 'string' THEN 5 WHEN ${t} = 'array' THEN 6 ` +
      'ELSE 7 END';
    const number = `CASE WHEN ${t} IN ${NUMBER_TYPES} THEN ${this._number(at)} END`;
    const text = `CASE WHEN ${t} = 'string' THEN ${MARK} || ${v} END`;
    return [rank, number, text].join(ORDER_SEPARATOR);
  }

  compare(x: string, condition: Pick<StoreCondition, 'op' | 'values'>): string {
    const at = this._at(x);
    const values = condition.values ?? [];
    const [first, second] = values as [StoreScalar, StoreScalar];
    const t = this._type(at);
    const v = this._text(at);
    const n = this._number(at);
    const text = `(${MARK} || ${v})`;
    const isValued = `${t} <> 'null'`;
    const isString = `${t} = 'string'`;
    const isNumber = `${t} IN ${NUMBER_TYPES}`;
    const isArray = `${t} = 'array'`;
    const isObject = `${t} = 'object'`;
    const str = (value: unknown): string => `(${MARK} || ${this.param(String(value))})`;
    const num = (value: number): string => this.param(value);
    const equals = (scalar: StoreScalar): string => {
      if (typeof scalar === 'number') {
        return `(${isNumber} AND ${n} = ${num(scalar)})`;
      }
      if (typeof scalar === 'boolean') {
        return `(${t} = 'boolean' AND ${v} = '${String(scalar)}')`;
      }
      return `(${isString} AND ${text} = ${str(scalar)})`;
    };
    const oneOf = (): string => `(${values.map((s) => equals(s)).join(' OR ')})`;
    // An element of the array equals the scalar, of the same type.
    const element = (scalar: StoreScalar): string => {
      const path = jsonPath(at.segments);
      if (typeof scalar === 'boolean' || scalar === '') {
        const literal = typeof scalar === 'boolean' ? String(scalar) : '""';
        return `JSON_EXISTS(${at.root}, '${path}[*]?(@ == ${literal})')`;
      }
      return `JSON_EXISTS(${at.root}, '${path}[*]?(@ == $v)' PASSING ${this.param(scalar)} AS "v")`;
    };
    const all = (): string => `(${values.map((s) => element(s)).join(' AND ')})`;
    const some = (): string => `(${values.map((s) => element(s)).join(' OR ')})`;
    const keys = (): string =>
      `(${[...new Set(values.map(String))]
        .map((k) => `JSON_EXISTS(${at.root}, '${jsonPath(at.segments)}.${pathString(k)}')`)
        .join(' AND ')})`;
    const like = (pattern: string): string => `${text} LIKE ${str(pattern)} ESCAPE '\\'`;
    const ordered = (op: string): string =>
      typeof first === 'number'
        ? `(${isNumber} AND ${n} ${op} ${num(first)})`
        : `(${isString} AND ${text} ${op} ${str(first)})`;
    const between = (not: string): string =>
      typeof first === 'number'
        ? `(${isNumber} AND ${n} ${not}BETWEEN ${num(first)} AND ${num(second as number)})`
        : `(${isString} AND ${text} ${not}BETWEEN ${str(first)} AND ${str(second)})`;
    const starts = (): string => like(`${likeEscaped(String(first))}%`);
    const ends = (): string => like(`%${likeEscaped(String(first))}`);
    const contains = (): string => like(`%${likeEscaped(String(first))}%`);
    const regex = (): string => `REGEXP_LIKE(${v}, ${this.param(this.pattern(first))}, 'c')`;
    switch (condition.op) {
      case 'null':
        return `${t} = 'null'`;
      case 'not-null':
        return `(${isValued})`;
      case 'undefined':
        return `${t} IS NULL`;
      case 'not-undefined':
        return `${t} IS NOT NULL`;
      case 'true':
        return `(${t} = 'boolean' AND ${v} = 'true')`;
      case 'false':
        return `(${t} = 'boolean' AND ${v} = 'false')`;
      case 'empty-array':
        return `(${isArray} AND NOT JSON_EXISTS(${at.root}, '${jsonPath(at.segments)}[0]'))`;
      case 'not-empty-array':
        return `(${isArray} AND JSON_EXISTS(${at.root}, '${jsonPath(at.segments)}[0]'))`;
      case 'eq':
        return equals(first);
      case 'not-eq':
        return `(${isValued} AND NOT ${equals(first)})`;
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

  /**
   * The key of a field in an index: its type and its JSON text (so `1` and `"1"` differ), NULL
   * when it is missing.
   */
  indexKey(path: string): { readonly key: string; readonly isPresent: string } {
    const at = this._at(this.path(path));
    const t = this._type(at);
    return { key: `${t} || ':' || ${this._json(at, INDEX_TEXT)}`, isPresent: `${t} IS NOT NULL` };
  }

  protected override when(test: string, then: string): string {
    return `(${test} AND ${then})`;
  }

  /** The path of an alias. */
  private _at(alias: string): At {
    return this._paths.get(alias) ?? { root: this.root, segments: [] };
  }

  /** The type of the value at a path, or NULL when it is missing or a parent is not an object. */
  private _type(at: At): string {
    const type = `JSON_VALUE(${at.root}, '${jsonPath(at.segments)}.type()')`;
    const parents = at.segments
      .slice(0, -1)
      .map(
        (_s, i) =>
          `JSON_VALUE(${at.root}, '${jsonPath(at.segments.slice(0, i + 1))}.type()') = 'object'`,
      );
    return parents.length === 0 ? type : `CASE WHEN ${parents.join(' AND ')} THEN ${type} END`;
  }

  /** The scalar at a path as text: `true`, `false`, numbers and strings. */
  private _text(at: At): string {
    return `JSON_VALUE(${at.root}, '${jsonPath(at.segments)}' RETURNING VARCHAR2(4000))`;
  }

  /** The number at a path. */
  private _number(at: At): string {
    return `JSON_VALUE(${at.root}, '${jsonPath(at.segments)}' RETURNING BINARY_DOUBLE)`;
  }

  /** The value at a path as JSON text in an array (`[1]`, `["x"]`, `[[1,2]]`). */
  private _json(at: At, type: string): string {
    return `JSON_QUERY(${at.root}, '${jsonPath(at.segments)}' RETURNING ${type} WITH ARRAY WRAPPER)`;
  }
}

/**
 * The SQL of Oracle Database 21c and later: the native `JSON` column, `:1` placeholders,
 * `FOR UPDATE` row locks, `OFFSET ... FETCH` windows. A unique index is a function-based index
 * whose key is NULL outside its conditions and when a field is missing; Oracle leaves such keys out.
 */
class OracleDialect extends SqlDialect {
  override readonly isTrue = '1 = 1';
  override readonly isFalse = '1 = 0';
  readonly hasUniqueIndexes = true;

  quote(name: string): string {
    return `"${name}"`;
  }

  placeholder(position: number): string {
    return `:${String(position)}`;
  }

  jsonParam(placeholder: string): string {
    return `JSON(${placeholder})`;
  }

  /** oracledb gives the `JSON` column parsed already. */
  value(raw: unknown): Record<string, unknown> {
    return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
  }

  /** The value of `["x"]`. */
  groupKey(raw: unknown): unknown {
    return typeof raw === 'string' ? ((JSON.parse(raw) as unknown[])[0] ?? null) : null;
  }

  builder(root: string, isInline = false): SqlBuilder {
    return new OracleBuilder(this, root, isInline);
  }

  locked(columns: string, table: string, where: string): string {
    return `SELECT ${columns} FROM ${table} d WHERE ${where} FOR UPDATE`;
  }

  window(limit: number | undefined, offset: number | undefined): string {
    if (limit === undefined && offset === undefined) {
      return '';
    }
    return [
      `OFFSET ${String(offset ?? 0)} ROWS`,
      limit === undefined ? '' : `FETCH NEXT ${String(limit)} ROWS ONLY`,
    ]
      .filter((p) => p !== '')
      .join(' ');
  }

  /** Oracle sorts NULL last in ASC and first in DESC; turned around here. */
  order(expression: string, direction: 'asc' | 'desc'): string {
    const suffix = direction === 'asc' ? ' ASC NULLS FIRST' : ' DESC NULLS LAST';
    return expression
      .split(ORDER_SEPARATOR)
      .map((e) => `${e}${suffix}`)
      .join(', ');
  }

  createTable(table: string, name: string): readonly string[] {
    return [
      unlessExists(
        `CREATE TABLE ${table} ("key" VARCHAR2(250 CHAR) NOT NULL ` +
          `CONSTRAINT "PK_${name}" PRIMARY KEY, "value" JSON NOT NULL, "cas" CHAR(36) NOT NULL)`,
        [-955],
      ),
    ];
  }

  /**
   * A function-based index on the paths, unique when asked. The key of a record is NULL outside
   * the conditions and when one of the fields is missing, so such records never conflict.
   */
  createIndex(table: string, index: StoreIndex): readonly string[] {
    const sql = new OracleBuilder(this, '"value"', true);
    if (index.isList === true) {
      // A multivalue index over the string elements; JSON_EXISTS with a filter on them uses it.
      // The path is checked by `ensureIndex`.
      const path = (index.fields[0] ?? '')
        .split('.')
        .map((s) => `."${s}"`)
        .join('');
      return [
        unlessExists(
          `CREATE MULTIVALUE INDEX "${index.name}" ON ${table} t (t."value"${path}.string())`,
          EXISTING,
        ),
      ];
    }
    const keys = index.fields.map((f) => sql.indexKey(f));
    const tests = [
      ...(index.where === undefined || index.where.length === 0 ? [] : [sql.where(index.where)]),
      ...keys.map((k) => k.isPresent),
    ];
    const fields = keys
      .map((k) => `(CASE WHEN ${tests.map((t) => `(${t})`).join(' AND ')} THEN ${k.key} END)`)
      .join(', ');
    return [
      unlessExists(
        `CREATE ${index.unique === true ? 'UNIQUE ' : ''}INDEX "${index.name}" ON ${table} (${fields})`,
        EXISTING,
      ),
    ];
  }

  isPrimaryKey(constraint: string): boolean {
    return constraint.startsWith('PK_');
  }
}

/** The setup of `OracleEntityStore`: `.database(...)`, `.schema(...)`, `.attach()`. */
export class OracleEntityStoreSetup extends SqlEntityStoreSetup<OracleEntityStore, SqlOracle> {}

/**
 * An entity store on Oracle Database 21c and later, over a database of `@leyyo/sql-oracle`:
 * `OracleEntityStore.create().database('main').schema('SALES').attach()`. A collection is a table
 * `("key" VARCHAR2(250 CHAR) PRIMARY KEY, "value" JSON, "cas" CHAR(36))` on the native `JSON`
 * type; older versions, which have no such type, are not supported.
 */
export class OracleEntityStore extends SqlEntityStore<SqlOracle> {
  readonly dialect: SqlDialect = new OracleDialect();

  /** The setup of an Oracle entity store. */
  static create(name?: string): OracleEntityStoreSetup {
    return new OracleEntityStoreSetup(name, (o, n) => new OracleEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<SqlEntityStoreOptions<SqlOracle>>>,
  ) {
    super('oracle', name, options, SqlOracle);
  }

  /** Runs the work on one connection of the pool in a transaction, rolled back when it throws. */
  async inTransaction<T>(work: (session: SqlSession) => Promise<T>): Promise<T> {
    const database = this.native;
    const connection = await database.native.getConnection().catch((e: unknown) => {
      throw database.mapError(e);
    });
    const session: SqlSession = {
      run: async (sql, params) => {
        try {
          const result = await connection.execute<Record<string, unknown>>(
            sql,
            [...(params ?? [])],
            {
              outFormat: oracledb.OUT_FORMAT_OBJECT,
              autoCommit: false,
            },
          );
          return result.rows === undefined
            ? { rows: [], affected: result.rowsAffected ?? 0 }
            : { rows: result.rows, affected: 0 };
        } catch (e) {
          throw database.mapError(e);
        }
      },
    };
    try {
      const result = await work(session);
      await connection.commit();
      return result;
    } catch (e) {
      await connection.rollback().catch(() => undefined);
      throw e;
    } finally {
      await connection.close().catch(() => undefined);
    }
  }
}
