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
  sqlText,
} from '@leyyo/entity-sql';
import { SqlMysql } from '@leyyo/sql-mysql';

/** The mysql2 pool of a MySQL database. */
type MysqlPool = SqlMysql['native'];

// The JSON types of numbers.
const NUMBER_TYPES = "('INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL')";
// The error number of an index name that exists already (ER_DUP_KEYNAME).
const DUP_KEYNAME = 1061;
// The longest text of a field in an index, in characters.
const INDEX_CHARS = 255;

/**
 * Conditions over a `JSON` column. Paths are `JSON_EXTRACT` paths, which never step into arrays;
 * strings compare by code point (`utf8mb4_bin`).
 */
class MysqlBuilder extends SqlBuilder {
  path(path: string): string {
    return `JSON_EXTRACT(${this.root}, '${sqlText.jsonPath(this.segments(path))}')`;
  }

  /** `JSON_MERGE_PRESERVE` of one `JSON_OBJECT` per present key, nested for an object. */
  protected project(nodes: readonly SqlSelectNode[]): string {
    const parts = nodes.map((n) => {
      const x = this.path(n.path);
      const whole = `JSON_OBJECT('${n.key}', ${x})`;
      const object =
        n.children.length === 0
          ? ''
          : `WHEN JSON_TYPE(${x}) = 'OBJECT' THEN JSON_OBJECT('${n.key}', ${this.project(n.children)}) `;
      return `CASE WHEN ${x} IS NULL THEN JSON_OBJECT() ${object}ELSE ${whole} END`;
    });
    return `JSON_MERGE_PRESERVE(JSON_OBJECT(), JSON_OBJECT()${parts.map((p) => `, ${p}`).join('')})`;
  }

  any(part: StoreAny): string {
    const list = this.path(part.any);
    const name = `v${String(this.variables++)}`;
    const outer = this.root;
    this.root = `${name}.e`;
    try {
      const inner = this.where(part.where);
      return this.when(
        `JSON_TYPE(${list}) = 'ARRAY'`,
        `EXISTS (SELECT 1 FROM JSON_TABLE(${list}, '$[*]' COLUMNS (e JSON PATH '$')) AS ${name} ` +
          `WHERE JSON_TYPE(${name}.e) = 'OBJECT' AND ${inner})`,
      );
    } finally {
      this.root = outer;
    }
  }

  aggregate(value: StoreGroupValue): string {
    if (value.path === undefined) {
      return 'COUNT(*)';
    }
    const x = this.path(value.path);
    if (value.fn === 'count') {
      return `COUNT(CASE WHEN ${x} IS NOT NULL AND JSON_TYPE(${x}) <> 'NULL' THEN 1 END)`;
    }
    return `${value.fn.toUpperCase()}(CASE WHEN JSON_TYPE(${x}) IN ${NUMBER_TYPES} THEN CAST(${x} AS DOUBLE) END)`;
  }

  groupKey(path: string): string {
    return this.path(path);
  }

  orderKey(path: string): string {
    return this.path(path);
  }

  compare(x: string, condition: Pick<StoreCondition, 'op' | 'values'>): string {
    const values = condition.values ?? [];
    const [first, second] = values as [StoreScalar, StoreScalar];
    const type = `JSON_TYPE(${x})`;
    const scalar = `JSON_UNQUOTE(${x}) COLLATE utf8mb4_bin`;
    const isNumber = `${type} IN ${NUMBER_TYPES}`;
    const isValued = `${x} IS NOT NULL AND ${type} <> 'NULL'`;
    const isString = `${type} = 'STRING'`;
    const isArray = `${type} = 'ARRAY'`;
    const text = (value: unknown): string => this.param(String(value));
    const json = (value: unknown): string =>
      this.param(JSON.stringify(value), (p) => `CAST(${p} AS JSON)`);
    // Numbers compare as numbers, strings by code point; a value of another type never matches.
    const ordered = (op: string): string =>
      typeof first === 'number'
        ? this.when(isNumber, `CAST(${x} AS DOUBLE) ${op} ${this.number(first)}`)
        : this.when(isString, `${scalar} ${op} ${text(first)}`);
    const between = (not: string): string =>
      typeof first === 'number'
        ? this.when(
            isNumber,
            `CAST(${x} AS DOUBLE) ${not}BETWEEN ${this.number(first)} AND ${this.number(second as number)}`,
          )
        : this.when(isString, `${scalar} ${not}BETWEEN ${text(first)} AND ${text(second)}`);
    const starts = (): string => `LEFT(${scalar}, CHAR_LENGTH(${text(first)})) = ${text(first)}`;
    const ends = (): string => `RIGHT(${scalar}, CHAR_LENGTH(${text(first)})) = ${text(first)}`;
    const contains = (): string => `LOCATE(${text(first)}, ${scalar}) > 0`;
    // A `/.../` value is a regular expression; a `*` `?` pattern is a LIKE, its wildcards escaped
    // with `!` (no backslash: its meaning in literals depends on the SQL mode).
    const regex = (): string =>
      this.isRegex(first)
        ? `REGEXP_LIKE(${scalar}, ${text(this.pattern(first))}, 'c')`
        : `${scalar} LIKE ${text(this.like(first, (v: string) => sqlText.likeEscaped(v, '!')))} ESCAPE '!'`;
    const oneOf = (): string => `(${values.map((v) => `${x} = ${json(v)}`).join(' OR ')})`;
    const all = (): string => `JSON_CONTAINS(${x}, ${json(values)})`;
    const some = (): string => `JSON_OVERLAPS(${x}, ${json(values)})`;
    const keys = (): string => {
      const paths = [...new Set(values.map(String))].map((k) =>
        text(`$."${k.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`),
      );
      return `JSON_CONTAINS_PATH(${x}, 'all', ${paths.join(', ')})`;
    };
    switch (condition.op) {
      case 'null':
        return `${type} = 'NULL'`;
      case 'not-null':
        return isValued;
      case 'undefined':
        return `${x} IS NULL`;
      case 'not-undefined':
        return `${x} IS NOT NULL`;
      case 'true':
        return `${x} = CAST('true' AS JSON)`;
      case 'false':
        return `${x} = CAST('false' AS JSON)`;
      case 'empty-array':
        return this.when(isArray, `JSON_LENGTH(${x}) = 0`);
      case 'not-empty-array':
        return this.when(isArray, `JSON_LENGTH(${x}) > 0`);
      case 'eq':
        return `${x} = ${json(first)}`;
      case 'not-eq':
        return this.when(isValued, `${x} <> ${json(first)}`);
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
        return this.when(isString, starts());
      case 'not-starts':
        return this.when(isString, `NOT (${starts()})`);
      case 'ends':
        return this.when(isString, ends());
      case 'not-ends':
        return this.when(isString, `NOT (${ends()})`);
      case 'contains':
        return this.when(isString, contains());
      case 'not-contains':
        return this.when(isString, `NOT (${contains()})`);
      case 'matches':
        return this.when(isString, regex());
      case 'not-matches':
        return this.when(isString, `NOT (${regex()})`);
      case 'in':
        return oneOf();
      case 'not-in':
        return this.when(isValued, `NOT ${oneOf()}`);
      case 'includes':
        return this.when(isArray, all());
      case 'not-includes':
        return this.when(isArray, `NOT (${all()})`);
      case 'intersects':
        return this.when(isArray, some());
      case 'not-intersects':
        return this.when(isArray, `NOT (${some()})`);
      case 'exists':
        return this.when(`${type} = 'OBJECT'`, keys());
      case 'not-exists':
        return this.when(`${type} = 'OBJECT'`, `NOT (${keys()})`);
    }
  }

  /** A field of an index: its type and its text, so `1` and `"1"` stay apart; NULL when missing. */
  indexKey(path: string): string {
    const x = this.path(path);
    return `CAST(CONCAT(JSON_TYPE(${x}), ':', JSON_UNQUOTE(${x})) AS CHAR(${String(INDEX_CHARS)})) COLLATE utf8mb4_bin`;
  }
}

/**
 * The SQL of MySQL 8.0.17 and later: a `JSON` column, `?` placeholders, `FOR UPDATE`, functional
 * indexes.
 */
class MysqlDialect extends SqlDialect {
  readonly hasUniqueIndexes = true;

  quote(name: string): string {
    return `\`${name}\``;
  }

  placeholder(): string {
    return '?';
  }

  jsonParam(placeholder: string): string {
    return `CAST(${placeholder} AS JSON)`;
  }

  value(raw: unknown): Record<string, unknown> {
    return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
  }

  /** mysql2 gives the JSON of a group key parsed already. */
  groupKey(raw: unknown): unknown {
    return raw ?? null;
  }

  builder(root: string, isInline = false): SqlBuilder {
    return new MysqlBuilder(this, root, isInline);
  }

  locked(columns: string, table: string, where: string): string {
    return `SELECT ${columns} FROM ${table} d WHERE ${where} FOR UPDATE`;
  }

  window(limit: number | undefined, offset: number | undefined): string {
    if (limit === undefined && offset === undefined) {
      return '';
    }
    // MySQL takes an OFFSET only after a LIMIT.
    const rows = limit === undefined ? '18446744073709551615' : String(limit);
    return `LIMIT ${rows}${offset === undefined ? '' : ` OFFSET ${String(offset)}`}`;
  }

  order(expression: string, direction: 'asc' | 'desc'): string {
    // MySQL sorts NULL first in ASC and last in DESC already.
    return `${expression} ${direction === 'asc' ? 'ASC' : 'DESC'}`;
  }

  createTable(table: string): readonly string[] {
    return [
      `CREATE TABLE IF NOT EXISTS ${table} (` +
        '`key` VARCHAR(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL, ' +
        '`value` JSON NOT NULL, `cas` CHAR(36) NOT NULL, PRIMARY KEY (`key`))',
    ];
  }

  /**
   * A functional index on the paths, unique when asked. MySQL has no partial indexes: the fields of
   * a record outside the conditions are NULL, and so is a missing one, which never conflicts.
   */
  createIndex(table: string, index: StoreIndex): readonly string[] {
    const sql = new MysqlBuilder(this, '`value`', true);
    if (index.isList === true) {
      // A multi-valued index over the elements (as text); JSON_OVERLAPS and JSON_CONTAINS use it.
      return [
        `CREATE INDEX \`${index.name}\` ON ${table} ((CAST(${sql.path(index.fields[0] ?? '')} AS CHAR(${String(INDEX_CHARS)}) ARRAY)))`,
      ];
    }
    const where = sql.where(index.where ?? []);
    const fields = index.fields
      .map((f) => {
        const key = sql.indexKey(f);
        return where === this.isTrue ? `(${key})` : `((CASE WHEN ${where} THEN ${key} END))`;
      })
      .join(', ');
    return [
      `CREATE ${index.unique === true ? 'UNIQUE ' : ''}INDEX \`${index.name}\` ON ${table} (${fields})`,
    ];
  }

  /** Whether the error, or one of its causes, is MySQL's ER_DUP_KEYNAME. */
  override isExistingIndex(e: unknown): boolean {
    const seen = new Set<unknown>();
    const queue: unknown[] = [e];
    while (queue.length > 0) {
      const error = queue.shift();
      if (typeof error !== 'object' || error === null || seen.has(error)) {
        continue;
      }
      seen.add(error);
      const { errno, cause, $causes } = error as {
        errno?: unknown;
        cause?: unknown;
        $causes?: unknown;
      };
      if (errno === DUP_KEYNAME) {
        return true;
      }
      queue.push(cause, ...(Array.isArray($causes) ? ($causes as unknown[]) : []));
    }
    return false;
  }

  isPrimaryKey(constraint: string): boolean {
    return constraint === 'PRIMARY';
  }
}

/** The setup of `MysqlEntityStore`: `.database(...)`, `.schema(...)`, `.attach()`. */
export class MysqlEntityStoreSetup extends SqlEntityStoreSetup<MysqlEntityStore, SqlMysql> {}

/**
 * An entity store on MySQL (8.0.17 and later), over a database of `@leyyo/sql-mysql`:
 * `MysqlEntityStore.create().database('main').attach()`. A collection is a table
 * `(key VARCHAR(250) PRIMARY KEY, value JSON, cas CHAR(36))` of the connection's database, or of
 * the database given as `.schema(...)`.
 */
export class MysqlEntityStore extends SqlEntityStore<SqlMysql> {
  readonly dialect: SqlDialect = new MysqlDialect();

  /** The setup of a MySQL entity store. */
  static create(name?: string): MysqlEntityStoreSetup {
    return new MysqlEntityStoreSetup(name, (o, n) => new MysqlEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<SqlEntityStoreOptions<SqlMysql>>>,
  ) {
    super('mysql', name, options, SqlMysql);
  }

  /** Runs the work on one connection of the pool in a transaction, rolled back when it throws. */
  async inTransaction<T>(work: (session: SqlSession) => Promise<T>): Promise<T> {
    const pool: MysqlPool = this.native.native;
    const connection = await pool.getConnection();
    return this.stepTransaction(
      {
        run: async (sql, params) => {
          const [result] = await connection.query(sql, [...params]);
          return Array.isArray(result)
            ? { rows: result as Record<string, unknown>[], affected: 0 }
            : { rows: [], affected: result.affectedRows };
        },
        begin: () => connection.beginTransaction(),
        commit: () => connection.commit(),
        rollback: () => connection.rollback(),
        // A connection that cannot roll back is closed, never given back to the pool.
        release: (isBroken) => {
          if (isBroken) {
            connection.destroy();
          } else {
            connection.release();
          }
        },
      },
      work,
    );
  }
}
