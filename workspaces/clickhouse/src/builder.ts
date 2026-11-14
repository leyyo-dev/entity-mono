import {
  storeCheck,
  type StoreAny,
  type StoreCondition,
  type StoreGroupValue,
  type StoreHaving,
  type StoreScalar,
  type StoreWhere,
} from '@leyyo/entity';

// The JSONType values of numbers.
const NUMBER_TYPES = "('Int64', 'UInt64', 'Double')";

// The comparison of each operator a HAVING takes, over a number of a group.
const HAVING: Readonly<Record<string, string>> = {
  eq: '=',
  'not-eq': '!=',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
};

/**
 * Builds ClickHouse SQL of checked conditions, orders and groups over the JSON text of a record
 * (the `value` column), with the semantics of `StoreCondition`: the `JSON*` functions read a path
 * with its keys as separate arguments, so a path never steps into an array; a value of another type
 * never matches; strings compare by bytes. Values become typed named parameters
 * (`{p1:String}`), collected in `parameters`.
 */
export class ClickhouseBuilder {
  /** The parameters collected so far, by name. */
  readonly parameters: Record<string, unknown> = {};
  /** The JSON text the paths start at: the `value` column, or the element of an `any`. */
  private _root: string;
  private _count = 0;
  private _variables = 0;

  /** @param root - the JSON text the paths start at. */
  constructor(root = 'value') {
    this._root = root;
  }

  /** The conditions joined with AND, or `1` for none. */
  where(conditions: readonly StoreWhere[]): string {
    return conditions.length === 0
      ? '1'
      : conditions.map((c) => `(${this._part(c)})`).join(' AND ');
  }

  /** A HAVING condition on the number of a group value `x`. */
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
      return `${x} ${not}BETWEEN ${this._param(first, 'Float64')} AND ${this._param(second, 'Float64')}`;
    }
    const op = HAVING[having.op];
    // The checks of the base let no other operator into a HAVING.
    return op === undefined ? '0' : `${x} ${op} ${this._param(first, 'Float64')}`;
  }

  /** A value of a group as a `Nullable(Float64)`: `fn` over numbers only, `count` over values or rows. */
  aggregate(value: StoreGroupValue): string {
    if (value.path === undefined) {
      return 'toNullable(toFloat64(count()))';
    }
    const args = this._args(value.path);
    if (value.fn === 'count') {
      return `toNullable(toFloat64(countIf(${this._isValued(args)})))`;
    }
    const isNumber = this._isNumber(args);
    return (
      `if(countIf(${isNumber}) = 0, NULL, ` +
      `toNullable(toFloat64(${value.fn}If(JSONExtractFloat(${args}), ${isNumber}))))`
    );
  }

  /** The JSON text a group key is grouped by: `null` for a missing value too. */
  groupKey(path: string): string {
    const args = this._args(path);
    return `if(JSONHas(${args}), JSONExtractRaw(${args}), 'null')`;
  }

  /**
   * The sort keys of a path in the collation of the base (missing, null, false, true, numbers,
   * strings, arrays, objects): the rank, then the number, then the string.
   */
  orderKeys(path: string, direction: 'asc' | 'desc'): string[] {
    return this._orderKeys(this._args(path), direction);
  }

  /** The sort keys of a group key (`groupKey`'s JSON text), in the same collation. */
  orderKeysOfJson(json: string, direction: 'asc' | 'desc'): string[] {
    const args = this._argsAt(`concat('{"v":', ${json}, '}')`, ['v']);
    return this._orderKeys(args, direction);
  }

  private _orderKeys(args: string, direction: 'asc' | 'desc'): string[] {
    const dir = direction === 'asc' ? 'ASC' : 'DESC';
    const type = `JSONType(${args})`;
    const rank =
      `multiIf(NOT JSONHas(${args}), 0, ${type} = 'Null', 1, ` +
      `${type} = 'Bool', 2 + JSONExtractBool(${args}), ${type} IN ${NUMBER_TYPES}, 4, ` +
      `${type} = 'String', 5, ${type} = 'Array', 6, 7)`;
    return [
      `${rank} ${dir}`,
      `if(${type} IN ${NUMBER_TYPES}, JSONExtractFloat(${args}), 0) ${dir}`,
      `if(${type} = 'String', JSONExtractString(${args}), '') ${dir}`,
    ];
  }

  /** A part of the conditions: a condition, an `any`, or an `or` of AND lists. */
  private _part(part: StoreWhere): string {
    if ('or' in part) {
      return part.or.map((branch) => `(${this.where(branch)})`).join(' OR ');
    }
    return 'any' in part ? this._any(part) : this._condition(part);
  }

  /** One element of the list is an object that matches every condition. */
  private _any(part: StoreAny): string {
    const args = this._args(part.any);
    const name = `e${String(this._variables++)}`;
    const outer = this._root;
    this._root = name;
    try {
      const inner = this.where(part.where);
      return (
        `JSONType(${args}) = 'Array' AND arrayExists(${name} -> ` +
        `JSONType(${name}) = 'Object' AND (${inner}), JSONExtractArrayRaw(${args}))`
      );
    } finally {
      this._root = outer;
    }
  }

  /** One condition, with the semantics of `StoreCondition`. */
  private _condition(condition: StoreCondition): string {
    const args = this._args(condition.path);
    const values = condition.values ?? [];
    const [first, second] = values as [StoreScalar, StoreScalar];
    const type = `JSONType(${args})`;
    const isString = `${type} = 'String'`;
    const isArray = `${type} = 'Array'`;
    const text = `JSONExtractString(${args})`;
    const valued = this._isValued(args);
    const raws = (): string =>
      this._param(
        values.map((v) => JSON.stringify(v)),
        'Array(String)',
      );
    const keys = (): string =>
      `hasAll(JSONExtractKeys(${args}), ${this._param([...new Set(values.map(String))], 'Array(String)')})`;
    switch (condition.op) {
      case 'null':
        return `JSONHas(${args}) AND ${type} = 'Null'`;
      case 'not-null':
        return valued;
      case 'undefined':
        return `NOT JSONHas(${args})`;
      case 'not-undefined':
        return `JSONHas(${args})`;
      case 'true':
        return `${type} = 'Bool' AND JSONExtractBool(${args}) = 1`;
      case 'false':
        return `${type} = 'Bool' AND JSONExtractBool(${args}) = 0`;
      case 'empty-array':
        return `${isArray} AND JSONLength(${args}) = 0`;
      case 'not-empty-array':
        return `${isArray} AND JSONLength(${args}) > 0`;
      case 'eq':
        return this._equal(args, first);
      case 'not-eq':
        return `${valued} AND NOT (${this._equal(args, first)})`;
      case 'gt':
        return this._ordered(args, '>', first);
      case 'gte':
        return this._ordered(args, '>=', first);
      case 'lt':
        return this._ordered(args, '<', first);
      case 'lte':
        return this._ordered(args, '<=', first);
      case 'between':
        return this._between(args, first, second, '');
      case 'not-between':
        return this._between(args, first, second, 'NOT ');
      case 'starts':
        return `${isString} AND startsWith(${text}, ${this._param(String(first), 'String')})`;
      case 'not-starts':
        return `${isString} AND NOT startsWith(${text}, ${this._param(String(first), 'String')})`;
      case 'ends':
        return `${isString} AND endsWith(${text}, ${this._param(String(first), 'String')})`;
      case 'not-ends':
        return `${isString} AND NOT endsWith(${text}, ${this._param(String(first), 'String')})`;
      case 'contains':
        return `${isString} AND position(${text}, ${this._param(String(first), 'String')}) > 0`;
      case 'not-contains':
        return `${isString} AND position(${text}, ${this._param(String(first), 'String')}) = 0`;
      case 'matches':
        return `${isString} AND ${this._matches(text, first)}`;
      case 'not-matches':
        return `${isString} AND NOT ${this._matches(text, first)}`;
      case 'in':
        return values.map((v) => `(${this._equal(args, v)})`).join(' OR ');
      case 'not-in':
        return `${valued} AND NOT (${values.map((v) => `(${this._equal(args, v)})`).join(' OR ')})`;
      case 'includes':
        return `${isArray} AND hasAll(JSONExtractArrayRaw(${args}), ${raws()})`;
      case 'not-includes':
        return `${isArray} AND NOT hasAll(JSONExtractArrayRaw(${args}), ${raws()})`;
      case 'intersects':
        return `${isArray} AND hasAny(JSONExtractArrayRaw(${args}), ${raws()})`;
      case 'not-intersects':
        return `${isArray} AND NOT hasAny(JSONExtractArrayRaw(${args}), ${raws()})`;
      case 'exists':
        return `${type} = 'Object' AND ${keys()}`;
      case 'not-exists':
        return `${type} = 'Object' AND NOT ${keys()}`;
    }
  }

  /** The value at the path equals `value`, a value of its own type. */
  private _equal(args: string, value: StoreScalar | undefined): string {
    if (typeof value === 'number') {
      return `${this._isNumber(args)} AND JSONExtractFloat(${args}) = ${this._param(value, 'Float64')}`;
    }
    if (typeof value === 'boolean') {
      return `JSONType(${args}) = 'Bool' AND JSONExtractBool(${args}) = ${value ? '1' : '0'}`;
    }
    return `JSONType(${args}) = 'String' AND JSONExtractString(${args}) = ${this._param(String(value), 'String')}`;
  }

  /** A comparison with a value of its own type: numbers as numbers, strings by bytes. */
  private _ordered(args: string, op: string, value: StoreScalar | undefined): string {
    return typeof value === 'number'
      ? `${this._isNumber(args)} AND JSONExtractFloat(${args}) ${op} ${this._param(value, 'Float64')}`
      : `JSONType(${args}) = 'String' AND JSONExtractString(${args}) ${op} ${this._param(String(value), 'String')}`;
  }

  private _between(
    args: string,
    low: StoreScalar | undefined,
    high: StoreScalar | undefined,
    not: string,
  ): string {
    return typeof low === 'number'
      ? `${this._isNumber(args)} AND JSONExtractFloat(${args}) ${not}BETWEEN ` +
          `${this._param(low, 'Float64')} AND ${this._param(Number(high), 'Float64')}`
      : `JSONType(${args}) = 'String' AND JSONExtractString(${args}) ${not}BETWEEN ` +
          `${this._param(String(low), 'String')} AND ${this._param(String(high), 'String')}`;
  }

  private _isNumber(args: string): string {
    return `JSONType(${args}) IN ${NUMBER_TYPES}`;
  }

  /** The path holds a value: present and not `null`. */
  private _isValued(args: string): string {
    return `(JSONHas(${args}) AND JSONType(${args}) != 'Null')`;
  }

  /**
   * A `matches` value: a `/.../` value is a regular expression (`match`, RE2); a `*` `?` pattern
   * is a `LIKE`, its wildcards and the backslash escaped with a backslash.
   */
  private _matches(text: string, value: StoreScalar | undefined): string {
    const given = String(value);
    if (storeCheck.isRegex(given)) {
      return `match(${text}, ${this._param(storeCheck.pattern(given).source, 'String')})`;
    }
    const pattern = storeCheck.like(given, (c) => (/[\\%_]/.test(c) ? `\\${c}` : c));
    return `like(${text}, ${this._param(pattern, 'String')})`;
  }

  private _args(path: string): string {
    return this._argsAt(this._root, storeCheck.path(path));
  }

  /** The JSON text and the keys, as arguments; segments are checked identifiers, quoted anyway. */
  private _argsAt(root: string, segments: readonly string[]): string {
    return [root, ...segments.map((s) => `'${s.replaceAll("'", "\\'")}'`)].join(', ');
  }

  /** A value as a typed named parameter. */
  private _param(value: unknown, type: string): string {
    const name = `p${String(++this._count)}`;
    this.parameters[name] = value;
    return `{${name}:${type}}`;
  }
}
