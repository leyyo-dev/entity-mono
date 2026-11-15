import {
  FilterOpItems,
  ReportFnItems,
  type FilterCondition,
  type FilterOp,
  type FilterOrder,
  type FilterRequest,
  type ReportRequest,
} from '@leyyo/entity-types';
import { InvalidFilterError } from './errors/invalid-filter.error.ts';
import {
  FILTER_ARITY,
  FORBIDDEN_SEGMENTS,
  HAVING_OPS,
  ORDER_OPS,
  STRING_OPS,
  VALUE_NAME,
  storeCheck,
} from './store/query.ts';

/**
 * The most a filter or a report from a caller may hold; more is refused with
 * `InvalidFilterError`.
 */
const FILTER_LIMITS = Object.freeze({
  /** Conditions of `where` (and of `having`). */
  conditions: 50,
  /** Values of one condition (`in`, `includes`, ...). */
  values: 1000,
  /** Sort keys of `orderBy`. */
  orders: 10,
  /** Fields of `groupBy` and of `columns`, each. */
  fields: 20,
  /** Values of a report. */
  reportValues: 20,
  /** Characters of a field name. */
  name: 200,
  /** Characters of a `matches` value. */
  pattern: 100,
});

/** A dotted field name (its `[]` left out: the repository checks where they stand). */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

/** Whether `matches` may take a regular expression on the field (`@Filterable({ isRegex: true })`). */
type RegexPolicy = (name: string) => boolean;

/**
 * Checks a list filter or a report from a caller before the repository builds its query (the
 * leyyo rule `pag.2.8`): the shape of every part, the operators, the number and the types of the
 * values, the names, the directions and the sizes. Whether a field may be filtered, sorted or
 * grouped is the repository's own check (`FilterFieldError`).
 */
class FilterCheck {
  /**
   * Checks a `FilterRequest`.
   * @throws {InvalidFilterError}
   */
  request(
    entity: string,
    request: unknown,
    isRegex: RegexPolicy,
  ): asserts request is FilterRequest {
    const fail: (problem: string) => never = this._fail(entity);
    if (!this._isRecord(request)) {
      fail('the filter is an object');
    }
    const { query } = request;
    if (query !== undefined && typeof query !== 'string') {
      fail('query is a text');
    }
    this.conditions(entity, request['where'], 'where', isRegex);
    this.orders(entity, request['orderBy']);
  }

  /**
   * Checks the conditions of `where` (or `having`): an array of `{ name, op, values }`.
   * @throws {InvalidFilterError}
   */
  conditions(
    entity: string,
    list: unknown,
    part: string,
    isRegex: RegexPolicy,
    aliases: ReadonlySet<string> = new Set(),
  ): asserts list is FilterCondition[] | undefined {
    for (const item of this._list(entity, list, part, FILTER_LIMITS.conditions)) {
      this.condition(entity, item, isRegex, aliases);
    }
  }

  /**
   * Checks one condition. A name in `aliases` is a value of a report (HAVING): it takes the
   * operators of numbers and numbers only.
   * @throws {InvalidFilterError}
   */
  condition(
    entity: string,
    condition: unknown,
    isRegex: RegexPolicy,
    aliases: ReadonlySet<string> = new Set(),
  ): asserts condition is FilterCondition {
    const fail: (problem: string) => never = this._fail(entity);
    if (!this._isRecord(condition)) {
      fail('a condition is an object: { name, op, values }');
    }
    const { name, op, values } = condition;
    const isAlias = typeof name === 'string' && aliases.has(name);
    if (!isAlias) {
      this.name(entity, name);
    }
    if (typeof op !== 'string' || !(FilterOpItems as readonly string[]).includes(op)) {
      fail(`${String(op)} is not an operator`);
    }
    const filterOp = op as FilterOp;
    if (values !== undefined && !Array.isArray(values)) {
      fail(`the values of ${filterOp} are a list`);
    }
    const list: unknown[] = values ?? [];
    if (list.length > FILTER_LIMITS.values) {
      fail(`a condition has at most ${String(FILTER_LIMITS.values)} values`);
    }
    const arity = FILTER_ARITY[filterOp];
    if (arity === -1 ? list.length === 0 : list.length !== arity) {
      fail(
        arity === -1
          ? `${filterOp} takes one or more values`
          : `${filterOp} takes ${String(arity)} values`,
      );
    }
    const isScalar = (v: unknown): boolean =>
      typeof v === 'string' ||
      typeof v === 'boolean' ||
      (typeof v === 'number' && Number.isFinite(v));
    if (!list.every(isScalar)) {
      fail('values are texts, finite numbers or booleans');
    }
    if (isAlias) {
      if (!HAVING_OPS.has(filterOp) || !list.every((v) => typeof v === 'number')) {
        fail(`${name} is a value of the report: it is compared with numbers`);
      }
      return;
    }
    if (STRING_OPS.has(filterOp) && !list.every((v) => typeof v === 'string')) {
      fail(`${filterOp} takes texts`);
    }
    if (ORDER_OPS.has(filterOp)) {
      const type = typeof list[0];
      if ((type !== 'string' && type !== 'number') || !list.every((v) => typeof v === type)) {
        fail(`${filterOp} takes numbers or texts of one type`);
      }
    }
    if (filterOp.endsWith('matches')) {
      this._pattern(entity, name, list[0] as string, isRegex);
    }
  }

  /**
   * Checks the sort keys: an array of `{ name, direction }`, `direction` `asc` or `desc`.
   * @throws {InvalidFilterError}
   */
  orders(entity: string, list: unknown): asserts list is FilterOrder[] | undefined {
    const fail: (problem: string) => never = this._fail(entity);
    for (const item of this._list(entity, list, 'orderBy', FILTER_LIMITS.orders)) {
      if (!this._isRecord(item)) {
        fail('a sort key is an object: { name, direction }');
      }
      if (typeof item['name'] !== 'string' || item['name'] === '') {
        fail('a sort key has a name');
      }
      if (item['direction'] !== 'asc' && item['direction'] !== 'desc') {
        fail(`the direction of ${item['name']} is asc or desc`);
      }
    }
  }

  /**
   * Checks a `ReportRequest`: its fields, its values (a name of letters, digits and `_` each, once;
   * a known function; a field for every function but `count`), its conditions (a condition on a
   * value is a HAVING) and its sort keys.
   * @throws {InvalidFilterError}
   */
  report(entity: string, request: unknown, isRegex: RegexPolicy): asserts request is ReportRequest {
    const fail: (problem: string) => never = this._fail(entity);
    if (!this._isRecord(request)) {
      fail('the report is an object');
    }
    for (const part of ['groupBy', 'columns'] as const) {
      for (const name of this._list(entity, request[part], part, FILTER_LIMITS.fields)) {
        this.name(entity, name);
      }
    }
    const aliases = new Set<string>();
    for (const value of this._list(
      entity,
      request['values'],
      'values',
      FILTER_LIMITS.reportValues,
    )) {
      if (!this._isRecord(value)) {
        fail('a value is an object: { as, fn, name }');
      }
      const { as, fn, name } = value;
      if (typeof as !== 'string' || !VALUE_NAME.test(as) || aliases.has(as)) {
        fail('every value has a name of its own: letters, digits and _');
      }
      aliases.add(as);
      if (typeof fn !== 'string' || !(ReportFnItems as readonly string[]).includes(fn)) {
        fail(`${String(fn)} is not a function of a report`);
      }
      if (name === undefined) {
        if (fn !== 'count') {
          fail(`${fn} of ${as} needs a field`);
        }
      } else {
        this.name(entity, name);
      }
    }
    this.conditions(entity, request['where'], 'where', isRegex, aliases);
    this.conditions(entity, request['having'], 'having', isRegex, aliases);
    this.orders(entity, request['orderBy']);
  }

  /**
   * Checks a field name: a dotted name of letters, digits and `_` (and `[]`, whose places the
   * repository checks), at most `FILTER_LIMITS.name` characters, no segment `__proto__`,
   * `constructor` or `prototype`.
   * @throws {InvalidFilterError}
   */
  name(entity: string, name: unknown): asserts name is string {
    const fail: (problem: string) => never = this._fail(entity);
    if (typeof name !== 'string' || name === '') {
      fail('a field name is a text');
    }
    const plain = name.replaceAll('[]', '');
    if (
      name.length > FILTER_LIMITS.name ||
      !FIELD_NAME.test(plain) ||
      plain.split('.').some((s) => FORBIDDEN_SEGMENTS.includes(s))
    ) {
      fail(`${name.slice(0, FILTER_LIMITS.name)} is not a field name`);
    }
  }

  /** The value of `matches`: a short `*` `?` pattern, or an expression where the field allows it. */
  private _pattern(entity: string, name: string, value: string, isRegex: RegexPolicy): void {
    const fail: (problem: string) => never = this._fail(entity);
    if (value.length > FILTER_LIMITS.pattern) {
      fail(`a pattern of matches has at most ${String(FILTER_LIMITS.pattern)} characters`);
    }
    if (!storeCheck.isRegex(value)) {
      return;
    }
    if (!isRegex(name)) {
      fail(`${name} takes no regular expression; use * and ? instead`);
    }
    try {
      new RegExp(value.slice(1, -1));
    } catch {
      fail('the regular expression does not compile');
    }
    if (this._isNested(value.slice(1, -1))) {
      fail('the regular expression repeats a group that repeats or has alternatives');
    }
  }

  /**
   * Whether an expression repeats (`*`, `+`, `{n,}`) a group that holds a repeat or alternatives:
   * `(a+)+`, `(a*)*`, `(a|aa)+`, the shapes whose backtracking grows exponentially. A cheap
   * structural check, not a proof: the real bound of a regular expression on a server is the
   * statement timeout of the store (`statement_timeout`, `max_execution_time`, ...).
   */
  private _isNested(source: string): boolean {
    // Per open group: whether it holds a repeat or alternatives so far.
    const open: boolean[] = [];
    // The group that just closed: whether it holds one.
    let hasClosedRepeat: boolean | undefined;
    for (let i = 0; i < source.length; i++) {
      const c = source[i];
      if (c === '\\') {
        i++;
        hasClosedRepeat = undefined;
        continue;
      }
      if (c === '[') {
        // A class matches one character: skip to its end.
        for (i++; i < source.length && source[i] !== ']'; i++) {
          if (source[i] === '\\') {
            i++;
          }
        }
        hasClosedRepeat = undefined;
        continue;
      }
      if (c === '(') {
        open.push(false);
        hasClosedRepeat = undefined;
        continue;
      }
      if (c === ')') {
        hasClosedRepeat = open.pop() ?? false;
        if (hasClosedRepeat && open.length > 0) {
          open[open.length - 1] = true;
        }
        continue;
      }
      const isRepeat =
        c === '*' || c === '+' || (c === '{' && /^\{\d*,?\d*\}/.test(source.slice(i)));
      if (isRepeat || c === '|') {
        if (isRepeat && hasClosedRepeat === true) {
          return true;
        }
        if (open.length > 0) {
          open[open.length - 1] = true;
        }
      }
      hasClosedRepeat = undefined;
    }
    return false;
  }

  /** The items of an optional array part, at most `max` of them. */
  private _list(entity: string, list: unknown, part: string, max: number): readonly unknown[] {
    if (list === undefined) {
      return [];
    }
    const fail: (problem: string) => never = this._fail(entity);
    if (!Array.isArray(list)) {
      fail(`${part} is a list`);
    }
    if (list.length > max) {
      fail(`${part} has at most ${String(max)} items`);
    }
    return list as readonly unknown[];
  }

  private _isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private _fail(entity: string): (problem: string) => never {
    return (problem) => {
      throw new InvalidFilterError({ entity, problem });
    };
  }
}

/** Checks the filters and reports of callers. */
export const filterCheck: FilterCheck = new FilterCheck();
