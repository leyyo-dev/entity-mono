import { parse } from 'yaml';
import {
  FilterOpItems,
  ReportFnItems,
  type FilterCondition,
  type FilterOp,
  type FilterOrder,
  type ReportFn,
  type ReportRequest,
  type ReportValue,
} from '@leyyo/entity-types';
import { ReportSyntaxError } from './errors/report-syntax.error.ts';

/** A report read from YAML: the request, the entity it names and the window. */
export interface ReportQuery {
  /** The FQN of `from`, when the YAML names its entity. */
  readonly from?: string;
  readonly request: ReportRequest;
  readonly limit?: number;
  readonly offset?: number;
}

/**
 * Reads reports written in YAML, a text form of `ReportRequest`:
 *
 * ```yaml
 * from: velo.shop.OrderLine
 * select:
 *   - product.supplier         # a group: its field
 *   - total: sum(quantity)     # a value: its name, the function and the field
 *   - lines: count()
 * where:
 *   - product.status: { eq: active }
 *   - total: { gt: 100 }       # names a value: a condition on the groups
 * orderBy: [-total]            # `-` sorts down
 * limit: 20
 * ```
 *
 * `groupBy` defaults to the fields of `select`; there a field below a grouped relation that its
 * ref does not hold is a column, read from the related records (`product.title`). With an
 * explicit `groupBy`, the other fields of `select` are columns. An operator without values takes `true`
 * (`{ not-null: true }`), one with several takes a list (`{ in: [a, b] }`).
 */
export interface ReportYaml {
  /**
   * The report of a YAML text.
   * @throws {ReportSyntaxError} For text that is not YAML or not a report.
   */
  parse(text: string): ReportQuery;
}

const KEYS = ['from', 'select', 'groupBy', 'where', 'having', 'orderBy', 'limit', 'offset'];
// No `\s*` next to `[^()]*`: both take spaces, and a long run of them would take cubic time.
const VALUE = /^([a-z]+)\(([^()]*)\)$/;
// Operators that take no values.
const NO_VALUES = new Set([
  'null',
  'not-null',
  'undefined',
  'not-undefined',
  'true',
  'false',
  'empty-array',
  'not-empty-array',
]);

const isMap = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isScalar = (v: unknown): v is string | number | boolean =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

class ReportYamlImpl implements ReportYaml {
  parse(text: string): ReportQuery {
    let doc: unknown;
    try {
      // Keys stay text, so the operators null, true and false need no quotes.
      doc = parse(text, { stringKeys: true });
    } catch (e) {
      throw new ReportSyntaxError({ problem: e instanceof Error ? e.message : 'not YAML' });
    }
    if (!isMap(doc)) {
      return this._fail('a report is a map of from, select, where, ...');
    }
    const unknown = Object.keys(doc).find((k) => !KEYS.includes(k));
    if (unknown !== undefined) {
      this._fail(`unknown key ${unknown}`);
    }
    const groups: string[] = [];
    const values: ReportValue[] = [];
    for (const item of this._list(doc['select'], 'select')) {
      if (typeof item === 'string') {
        groups.push(item);
      } else if (isMap(item)) {
        for (const [as, spec] of Object.entries(item)) {
          values.push(this._value(as, spec));
        }
      } else {
        this._fail('an item of select is a field or a value');
      }
    }
    const groupBy =
      doc['groupBy'] === undefined
        ? groups
        : this._list(doc['groupBy'], 'groupBy').map((g) => this._text(g, 'groupBy'));
    // With an explicit groupBy, the other fields of select are columns.
    const columns = groups.filter((g) => !groupBy.includes(g));
    const request: ReportRequest = {
      groupBy,
      ...(columns.length > 0 ? { columns } : {}),
      values,
      where: this._conditions(doc['where'], 'where'),
      having: this._conditions(doc['having'], 'having'),
      orderBy: this._list(doc['orderBy'], 'orderBy').map((o): FilterOrder => {
        const name = this._text(o, 'orderBy');
        return name.startsWith('-')
          ? { name: name.slice(1), direction: 'desc' }
          : { name, direction: 'asc' };
      }),
    };
    return {
      request,
      ...(doc['from'] === undefined ? {} : { from: this._text(doc['from'], 'from') }),
      ...this._window(doc, 'limit'),
      ...this._window(doc, 'offset'),
    };
  }

  /** `sum(quantity)`, `count()`. */
  private _value(as: string, spec: unknown): ReportValue {
    const match = typeof spec === 'string' ? VALUE.exec(spec.trim()) : null;
    const fn = match?.[1];
    if (match === null || fn === undefined || !(ReportFnItems as readonly string[]).includes(fn)) {
      return this._fail(`${as} is not a value such as sum(field) or count()`);
    }
    const name = (match[2] ?? '').trim();
    return { as, fn: fn as ReportFn, ...(name === '' ? {} : { name }) };
  }

  /** A list of maps `field: { op: value }`. */
  private _conditions(value: unknown, key: string): FilterCondition[] {
    const out: FilterCondition[] = [];
    for (const item of this._list(value, key)) {
      if (!isMap(item)) {
        this._fail(`an item of ${key} is a map of a field and its condition`);
      }
      for (const [name, spec] of Object.entries(item)) {
        if (!isMap(spec)) {
          this._fail(`${name} takes an operator: { eq: value }`);
        }
        for (const [op, arg] of Object.entries(spec)) {
          if (!(FilterOpItems as readonly string[]).includes(op)) {
            this._fail(`${op} of ${name} is not an operator`);
          }
          if (NO_VALUES.has(op)) {
            if (arg !== true) {
              this._fail(`${op} of ${name} takes no value: write true`);
            }
            out.push({ name, op: op as FilterOp });
            continue;
          }
          const values = Array.isArray(arg) ? (arg as unknown[]) : [arg];
          if (values.length === 0 || !values.every(isScalar)) {
            this._fail(`${op} of ${name} takes texts, numbers or booleans`);
          }
          out.push({ name, op: op as FilterOp, values: values });
        }
      }
    }
    return out;
  }

  private _list(value: unknown, key: string): unknown[] {
    if (value === undefined || value === null) {
      return [];
    }
    if (!Array.isArray(value)) {
      return this._fail(`${key} is a list`);
    }
    return value as unknown[];
  }

  private _text(value: unknown, key: string): string {
    if (typeof value !== 'string' || value === '') {
      return this._fail(`${key} takes field names`);
    }
    return value;
  }

  private _window(doc: Record<string, unknown>, key: 'limit' | 'offset'): Partial<ReportQuery> {
    const value = doc[key];
    if (value === undefined) {
      return {};
    }
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      this._fail(`${key} is a whole number`);
    }
    return { [key]: value };
  }

  private _fail(problem: string): never {
    throw new ReportSyntaxError({ problem });
  }
}

/** Reads reports written in YAML. */
export const reportYaml: ReportYaml = new ReportYamlImpl();
