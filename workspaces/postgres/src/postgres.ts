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
import { SqlDatabaseError } from '@leyyo/sql';
import { SqlPostgres } from '@leyyo/sql-postgres';

/** The pg pool of a PostgreSQL database. */
type PgPool = SqlPostgres['native'];

/** A pg client taken from the pool: the promise form of `Pool.connect`. */
type PgClient = PgPool['connect'] extends { (): Promise<infer C>; (callback: never): void }
  ? C
  : never;

/**
 * Conditions over a `jsonb` column. Paths are `#>` paths, which never step into arrays; strings
 * compare by code point (`COLLATE "C"`).
 */
class PostgresBuilder extends SqlBuilder {
  path(path: string): string {
    return `(${this.root} #> '{${this.segments(path).join(',')}}')`;
  }

  /** `'{}'::jsonb || ...`: one `jsonb_build_object` per present key, nested for an object. */
  protected project(nodes: readonly SqlSelectNode[]): string {
    const parts = nodes.map((n) => {
      const x = this.path(n.path);
      const whole = `jsonb_build_object('${n.key}', ${x})`;
      const object =
        n.children.length === 0
          ? ''
          : `WHEN jsonb_typeof(${x}) = 'object' THEN jsonb_build_object('${n.key}', ${this.project(n.children)}) `;
      return `CASE WHEN ${x} IS NULL THEN '{}'::jsonb ${object}ELSE ${whole} END`;
    });
    return `('{}'::jsonb${parts.map((p) => ` || ${p}`).join('')})`;
  }

  any(part: StoreAny): string {
    const list = this.path(part.any);
    const name = `v${String(this.variables++)}`;
    const outer = this.root;
    this.root = `${name}.e`;
    try {
      const inner = this.where(part.where);
      return (
        `CASE WHEN jsonb_typeof(${list}) = 'array' THEN EXISTS (SELECT 1 FROM ` +
        `jsonb_array_elements(${list}) AS ${name}(e) WHERE jsonb_typeof(${name}.e) = 'object' ` +
        `AND ${inner}) ELSE false END`
      );
    } finally {
      this.root = outer;
    }
  }

  aggregate(value: StoreGroupValue): string {
    if (value.path === undefined) {
      return 'count(*)::float8';
    }
    const x = this.path(value.path);
    if (value.fn === 'count') {
      return `count(CASE WHEN ${x} IS NOT NULL AND jsonb_typeof(${x}) <> 'null' THEN 1 END)::float8`;
    }
    return `${value.fn}(CASE WHEN jsonb_typeof(${x}) = 'number' THEN (${x})::numeric END)::float8`;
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
    const type = `jsonb_typeof(${x})`;
    const scalar = `(${x} #>> '{}')`;
    const isValued = `${x} IS NOT NULL AND ${type} <> 'null'`;
    const isString = `${type} = 'string'`;
    const isArray = `${type} = 'array'`;
    const text = (value: unknown): string => this.param(String(value), (p) => `${p}::text`);
    const json = (value: unknown): string =>
      this.param(JSON.stringify(value), (p) => `${p}::jsonb`);
    const jsons = (list: readonly unknown[]): string =>
      this.isInline
        ? `ARRAY[${list.map((v) => json(v)).join(', ')}]::jsonb[]`
        : this.param(
            list.map((v) => JSON.stringify(v)),
            (p) => `${p}::jsonb[]`,
          );
    // Numbers compare as numbers, strings by code point; a value of another type never matches.
    const ordered = (op: string): string =>
      typeof first === 'number'
        ? this.when(`${type} = 'number'`, `(${x})::numeric ${op} ${this.number(first)}`)
        : this.when(isString, `${scalar} COLLATE "C" ${op} ${text(first)}`);
    const between = (not: string): string =>
      typeof first === 'number'
        ? this.when(
            `${type} = 'number'`,
            `(${x})::numeric ${not}BETWEEN ${this.number(first)} AND ${this.number(second as number)}`,
          )
        : this.when(
            isString,
            `${scalar} COLLATE "C" ${not}BETWEEN ${text(first)} AND ${text(second)}`,
          );
    const starts = (): string => `starts_with(${scalar}, ${text(first)})`;
    const ends = (): string => {
      const value = text(first);
      return `right(${scalar}, char_length(${value})) = ${value}`;
    };
    const contains = (): string => `strpos(${scalar}, ${text(first)}) > 0`;
    // A `/.../` value is a regular expression; a `*` `?` pattern is a LIKE, its wildcards escaped.
    const regex = (): string =>
      this.isRegex(first)
        ? `${scalar} ~ ${text(this.pattern(first))}`
        : `${scalar} COLLATE "C" LIKE ${text(this.like(first, (v: string) => sqlText.likeEscaped(v)))} ESCAPE '\\'`;
    const all = (): string => `${x} @> ${json(values)}`;
    // One containment per value, joined with OR, so a GIN index of the list serves each.
    const some = (): string =>
      values.length === 0 ? 'false' : `(${values.map((v) => `${x} @> ${json([v])}`).join(' OR ')})`;
    const keys = (): string => {
      const names = [...new Set(values.map(String))];
      return this.isInline
        ? `${x} ?& ARRAY[${names.map((n) => text(n)).join(', ')}]::text[]`
        : `${x} ?& ${this.param(names, (p) => `${p}::text[]`)}`;
    };
    switch (condition.op) {
      case 'null':
        return `${x} = 'null'::jsonb`;
      case 'not-null':
        return isValued;
      case 'undefined':
        return `${x} IS NULL`;
      case 'not-undefined':
        return `${x} IS NOT NULL`;
      case 'true':
        return `${x} = 'true'::jsonb`;
      case 'false':
        return `${x} = 'false'::jsonb`;
      case 'empty-array':
        return this.when(isArray, `jsonb_array_length(${x}) = 0`);
      case 'not-empty-array':
        return this.when(isArray, `jsonb_array_length(${x}) > 0`);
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
        return this.when(isString, `NOT ${starts()}`);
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
        return `${x} = ANY(${jsons(values)})`;
      case 'not-in':
        return this.when(isValued, `NOT (${x} = ANY(${jsons(values)}))`);
      case 'includes':
        // Containing an element holds only for an array, so no CASE hides it from a GIN index.
        return values.length === 0 ? this.when(isArray, all()) : all();
      case 'not-includes':
        return this.when(isArray, `NOT (${all()})`);
      case 'intersects':
        return some();
      case 'not-intersects':
        return this.when(isArray, `NOT (${some()})`);
      case 'exists':
        return this.when(`${type} = 'object'`, keys());
      case 'not-exists':
        return this.when(`${type} = 'object'`, `NOT (${keys()})`);
    }
  }

  protected override literal(value: unknown): string {
    return `'${String(value).replaceAll("'", "''")}'`;
  }
}

/** The SQL of PostgreSQL: a `jsonb` column, `$n` placeholders, `FOR UPDATE`, partial indexes. */
class PostgresDialect extends SqlDialect {
  readonly hasUniqueIndexes = true;

  quote(name: string): string {
    return `"${name}"`;
  }

  placeholder(position: number): string {
    return `$${String(position)}`;
  }

  jsonParam(placeholder: string): string {
    return `${placeholder}::jsonb`;
  }

  override numberParam(placeholder: string): string {
    return `${placeholder}::numeric`;
  }

  value(raw: unknown): Record<string, unknown> {
    return raw as Record<string, unknown>;
  }

  groupKey(raw: unknown): unknown {
    return raw ?? null;
  }

  builder(root: string, isInline = false): SqlBuilder {
    return new PostgresBuilder(this, root, isInline);
  }

  locked(columns: string, table: string, where: string): string {
    return `SELECT ${columns} FROM ${table} d WHERE ${where} FOR UPDATE`;
  }

  window(limit: number | undefined, offset: number | undefined): string {
    return [
      limit === undefined ? '' : `LIMIT ${String(limit)}`,
      offset === undefined ? '' : `OFFSET ${String(offset)}`,
    ]
      .filter((p) => p !== '')
      .join(' ');
  }

  order(expression: string, direction: 'asc' | 'desc'): string {
    return direction === 'asc' ? `${expression} ASC NULLS FIRST` : `${expression} DESC NULLS LAST`;
  }

  createTable(table: string, name: string): readonly string[] {
    return [
      `CREATE TABLE IF NOT EXISTS ${table} (key text NOT NULL, value jsonb NOT NULL, ` +
        `cas text NOT NULL, CONSTRAINT "${name}_pkey" PRIMARY KEY (key))`,
    ];
  }

  /**
   * An expression index on the paths, unique when asked; the conditions of a partial index are
   * written as literals. A record missing a field of a unique index has NULL there, which never
   * conflicts.
   */
  createIndex(table: string, index: StoreIndex): readonly string[] {
    const sql = new PostgresBuilder(this, 'value', true);
    if (index.isList === true) {
      // GIN over the elements; `@>` (what intersects and includes run) uses it.
      return [
        `CREATE INDEX IF NOT EXISTS "${index.name}" ON ${table} USING GIN ((${sql.path(index.fields[0] ?? '')}) jsonb_path_ops)`,
      ];
    }
    const fields = index.fields.map((f) => `(${sql.path(f)})`).join(', ');
    const where = sql.where(index.where ?? []);
    return [
      `CREATE ${index.unique === true ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS "${index.name}" ON ${table} (${fields})` +
        (where === this.isTrue ? '' : ` WHERE ${where}`),
    ];
  }

  isPrimaryKey(constraint: string): boolean {
    return constraint.endsWith('_pkey');
  }
}

/** The setup of `PostgresEntityStore`: `.database(...)`, `.schema(...)`, `.attach()`. */
export class PostgresEntityStoreSetup extends SqlEntityStoreSetup<
  PostgresEntityStore,
  SqlPostgres
> {}

/**
 * An entity store on PostgreSQL, over a database of `@leyyo/sql-postgres`:
 * `PostgresEntityStore.create().database('main').schema('sales').attach()`. A collection is a
 * table `(key text PRIMARY KEY, value jsonb, cas text)` of the schema (`public` when left out).
 */
export class PostgresEntityStore extends SqlEntityStore<SqlPostgres> {
  readonly dialect: SqlDialect = new PostgresDialect();

  /** The setup of a PostgreSQL entity store. */
  static create(name?: string): PostgresEntityStoreSetup {
    return new PostgresEntityStoreSetup(name, (o, n) => new PostgresEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<SqlEntityStoreOptions<SqlPostgres>>>,
  ) {
    super('postgres', name, options, SqlPostgres);
  }

  /**
   * Runs the work on one pg client between BEGIN and COMMIT, or ROLLBACK when it throws. A
   * transaction that failed on the server answers COMMIT with ROLLBACK: that is an error
   * (`SqlDatabaseError`), never a silent success.
   */
  async inTransaction<T>(work: (session: SqlSession) => Promise<T>): Promise<T> {
    const client: PgClient = await this.native.native.connect();
    return this.stepTransaction(
      {
        run: async (sql, params) => {
          const result = await client.query(sql, [...params]);
          return {
            rows: result.rows as Record<string, unknown>[],
            affected: result.command === 'SELECT' ? 0 : (result.rowCount ?? 0),
          };
        },
        begin: async () => {
          await client.query('BEGIN');
        },
        commit: async () => {
          const commit = await client.query('COMMIT');
          if (commit.command !== 'COMMIT') {
            // The server rolled back (an error of the transaction was caught and the work went on).
            throw new SqlDatabaseError({ op: 'commit', command: commit.command });
          }
        },
        rollback: async () => {
          await client.query('ROLLBACK');
        },
        // A client that cannot roll back is not given back to the pool.
        release: (isBroken) => {
          client.release(isBroken);
        },
      },
      work,
    );
  }
}
