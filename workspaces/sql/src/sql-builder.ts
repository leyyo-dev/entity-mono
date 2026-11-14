import {
  storeCheck,
  type StoreAny,
  type StoreCondition,
  type StoreGroupValue,
  type StoreHaving,
  type StoreScalar,
  type StoreWhere,
} from '@leyyo/entity';
import type { SqlDialect } from './sql-dialect.ts';

/**
 * A key of a projected object (`StoreQuery.select`): the path of its value, and the keys below it.
 * Without keys below, the whole value; with them, the object of those keys when the value is an
 * object, else the whole value.
 */
export interface SqlSelectNode {
  /** The key, the last segment of the path. */
  readonly key: string;
  /** The checked, dotted path of the value. */
  readonly path: string;
  /** The keys below it; empty for the whole value. */
  readonly children: readonly SqlSelectNode[];
}

// The comparison of each operator a HAVING takes, over a number of a group.
const HAVING: Readonly<Record<string, string>> = {
  eq: '=',
  'not-eq': '<>',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
};

/**
 * Builds the SQL of checked conditions, orders and groups over the JSON column of a table, with the
 * semantics of `StoreCondition`: paths never step into arrays, a value of another type never
 * matches, strings compare by code point. Values become parameters of the dialect, or literals for
 * index definitions, which take none. Each database writes the JSON expressions; the joining is
 * shared.
 */
export abstract class SqlBuilder {
  /** The parameters collected so far, in order. */
  readonly parameters: unknown[] = [];
  /** The dialect whose placeholders it writes. */
  protected readonly dialect: SqlDialect;
  /** The JSON the paths start at (`d.value`, or the element of an `any`). */
  protected root: string;
  /** Values as literals instead of parameters (index definitions). */
  protected readonly isInline: boolean;
  /** The element aliases of `any` made so far, so nested ones get their own names. */
  protected variables = 0;

  /**
   * @param dialect - the dialect of the placeholders.
   * @param root - the JSON column the paths start at.
   * @param isInline - values as literals instead of parameters.
   */
  constructor(dialect: SqlDialect, root: string, isInline = false) {
    this.dialect = dialect;
    this.root = root;
    this.isInline = isInline;
  }

  /** The conditions joined with AND, or the dialect's true for none. */
  where(conditions: readonly StoreWhere[]): string {
    return conditions.length === 0
      ? this.dialect.isTrue
      : conditions.map((c) => `(${this.part(c)})`).join(' AND ');
  }

  /**
   * The expression of the record cut to the paths of `select`, with the semantics of
   * `storeMatcher.project`: a missing path is left out, a list or a scalar on the way is taken
   * whole, a shorter path takes the whole value of a longer one. Read back with
   * `SqlDialect.value`. Built before the conditions, so `?` placeholders keep the text's order.
   */
  select(paths: readonly string[]): string {
    return this.project(this._selectTree(paths, []));
  }

  /** A part of the conditions: a condition, an `any`, or an `or` of AND lists. */
  part(part: StoreWhere): string {
    if ('or' in part) {
      return part.or.map((branch) => `(${this.where(branch)})`).join(' OR ');
    }
    return 'any' in part ? this.any(part) : this.condition(part);
  }

  /** One condition, with the semantics of `StoreCondition`. */
  condition(condition: StoreCondition): string {
    return this.compare(this.path(condition.path), condition);
  }

  /** A HAVING condition on the number of a group value. */
  having(x: string, having: StoreHaving): string {
    const [first = 0, second = 0] = (having.values ?? []) as number[];
    if (having.op === 'null') {
      return `${x} IS NULL`;
    }
    if (having.op === 'not-null') {
      return `${x} IS NOT NULL`;
    }
    if (having.op === 'between' || having.op === 'not-between') {
      const not = having.op === 'between' ? '' : 'NOT ';
      return `${x} ${not}BETWEEN ${this.number(first)} AND ${this.number(second)}`;
    }
    const op = HAVING[having.op];
    // The checks of the base let no other operator into a HAVING.
    return op === undefined ? this.dialect.isFalse : `${x} ${op} ${this.number(first)}`;
  }

  /**
   * What the paths need in the FROM clause after the table `d` (joins of the database's JSON
   * functions), with a leading space; none by default. Read after the conditions are built.
   */
  from(): string {
    return '';
  }

  /** The segments of a checked path. */
  protected segments(path: string): string[] {
    return storeCheck.path(path);
  }

  /**
   * The regular expression of a `matches` value, as its source; only for a value written as
   * `/.../` (`isRegex`): a `*` `?` pattern is matched with `LIKE` (`like`), never as an expression.
   */
  protected pattern(value: StoreScalar | undefined): string {
    return storeCheck.pattern(String(value)).source;
  }

  /** Whether a `matches` value is a regular expression (`/.../`). */
  protected isRegex(value: StoreScalar | undefined): boolean {
    return storeCheck.isRegex(String(value));
  }

  /**
   * A `*` `?` pattern of `matches` as a `LIKE` pattern: `%` and `_` for the wildcards, every other
   * character through the dialect's `escape`, so `%`, `_` (and what else the dialect's `LIKE`
   * reads) in the text match only themselves.
   */
  protected like(value: StoreScalar | undefined, escape: (literal: string) => string): string {
    return storeCheck.like(String(value), escape);
  }

  /**
   * A value as a parameter, or as a literal for index definitions; `cast` wraps either (`$1::text`,
   * `'a'::text`).
   */
  protected param(value: unknown, cast?: (placeholder: string) => string): string {
    if (this.isInline) {
      const literal = this.literal(value);
      return cast === undefined ? literal : cast(literal);
    }
    this.parameters.push(value);
    const placeholder = this.dialect.placeholder(this.parameters.length);
    return cast === undefined ? placeholder : cast(placeholder);
  }

  /** A number as a parameter. */
  protected number(value: number): string {
    return this.param(value, (p) => this.dialect.numberParam(p));
  }

  /** A value as a SQL literal, for index definitions. */
  protected literal(value: unknown): string {
    return typeof value === 'number'
      ? `(${String(value)})`
      : `'${String(value).replaceAll("'", "''")}'`;
  }

  /** A `CASE WHEN test THEN then ELSE false END` in the dialect. */
  protected when(test: string, then: string): string {
    return `CASE WHEN ${test} THEN ${then} ELSE ${this.dialect.isFalse} END`;
  }

  /** The keys of a projection, below the path `parent` (its segments). */
  private _selectTree(paths: readonly string[], parent: readonly string[]): SqlSelectNode[] {
    const below = new Map<string, string[][]>();
    for (const path of paths) {
      const segments = this.segments(path);
      const [key, ...rest] = segments;
      if (key === undefined) {
        continue;
      }
      const found = below.get(key);
      if (found === undefined) {
        below.set(key, [rest]);
      } else {
        found.push(rest);
      }
    }
    return [...below].map(([key, rests]) => {
      const at = [...parent, key];
      // A path that ends here takes the whole value.
      const isWhole = rests.some((r) => r.length === 0);
      return {
        key,
        path: at.join('.'),
        children: isWhole
          ? []
          : this._selectTree(
              rests.map((r) => r.join('.')),
              at,
            ),
      };
    });
  }

  /** The object of the keys of a projection at the root, each read with `path`. */
  protected abstract project(nodes: readonly SqlSelectNode[]): string;

  /** The JSON at a path: SQL NULL when it is missing. */
  abstract path(path: string): string;

  /** A condition on the JSON expression `x`, the semantics of `StoreCondition`. */
  abstract compare(x: string, condition: Pick<StoreCondition, 'op' | 'values'>): string;

  /** One element of the list matches every condition; elements that are not objects never do. */
  abstract any(part: StoreAny): string;

  /** A value of a group, as a number: `fn` over numbers only (`count` over values, or rows). */
  abstract aggregate(value: StoreGroupValue): string;

  /** The expression a group key is selected and grouped by; read back with `SqlDialect.groupKey`. */
  abstract groupKey(path: string): string;

  /** The expression a path is sorted by. */
  abstract orderKey(path: string): string;
}
