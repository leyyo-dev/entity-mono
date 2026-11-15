import { describe, expect, it } from 'vitest';
import type { StoreAny, StoreCondition, StoreGroupValue, StoreScalar } from '@leyyo/entity';
import { SqlBuilder, SqlDialect, type SqlSelectNode } from '@leyyo/entity-sql';

/** A dialect of `$n` placeholders; nothing else is used by the builder below. */
class TestDialect extends SqlDialect {
  readonly hasUniqueIndexes = false;
  quote(name: string): string {
    return `"${name}"`;
  }
  placeholder(position: number): string {
    return `$${String(position)}`;
  }
  jsonParam(placeholder: string): string {
    return placeholder;
  }
  value(raw: unknown): Record<string, unknown> {
    return raw as Record<string, unknown>;
  }
  groupKey(raw: unknown): unknown {
    return raw;
  }
  builder(root: string, isInline = false): SqlBuilder {
    return new TestBuilder(this, root, isInline);
  }
  locked(): string {
    return '';
  }
  window(): string {
    return '';
  }
  order(expression: string): string {
    return expression;
  }
  createTable(): readonly string[] {
    return [];
  }
  createIndex(): readonly string[] {
    return [];
  }
  isPrimaryKey(): boolean {
    return false;
  }
}

/** Hooks that write what they were asked, so the shared switch shows in the text. */
class HookBuilder extends SqlBuilder {
  path(path: string): string {
    return path;
  }
  any(part: StoreAny): string {
    return part.any;
  }
  aggregate(value: StoreGroupValue): string {
    return value.fn;
  }
  groupKey(path: string): string {
    return path;
  }
  orderKey(path: string): string {
    return path;
  }
  protected project(nodes: readonly SqlSelectNode[]): string {
    return nodes.map((n) => n.key).join();
  }
  protected isType(x: string, type: string): string {
    return `${type}(${x})`;
  }
  protected isValued(x: string): string {
    return `valued(${x})`;
  }
  protected isNull(x: string): string {
    return `null(${x})`;
  }
  protected isBoolean(x: string, isTrue: boolean): string {
    return `${String(isTrue)}(${x})`;
  }
  protected presence(x: string): string {
    return `t(${x})`;
  }
  protected hasElements(x: string): string {
    return `elements(${x})`;
  }
  protected equals(x: string, value: StoreScalar | undefined): string {
    return `${x} = ${this.param(value)}`;
  }
  protected numberOf(x: string): string {
    return `n(${x})`;
  }
  protected textOf(x: string): string {
    return `s(${x})`;
  }
  protected textValue(value: unknown): string {
    return this.param(String(value));
  }
  protected starts(x: string, value: StoreScalar | undefined): string {
    return `starts(${x}, ${this.textValue(value)})`;
  }
  protected ends(x: string, value: StoreScalar | undefined): string {
    return `ends(${x}, ${this.textValue(value)})`;
  }
  protected contains(x: string, value: StoreScalar | undefined): string {
    return `contains(${x}, ${this.textValue(value)})`;
  }
  protected matches(x: string, value: StoreScalar | undefined): string {
    return `matches(${x}, ${this.textValue(value)})`;
  }
  protected containsAll(x: string, values: readonly StoreScalar[]): string {
    return `all(${x}, ${this.param(values)})`;
  }
  protected containsAny(x: string, values: readonly StoreScalar[]): string {
    return `some(${x}, ${this.param(values)})`;
  }
  protected hasKeys(x: string, keys: readonly string[]): string {
    return `keys(${x}, ${keys.join('|')})`;
  }
}

/** The hooks with a guard that shows its test and its condition. */
class TestBuilder extends HookBuilder {
  protected override guard(test: string, then: string): string {
    return `[${test}: ${then}]`;
  }
}

/** The text of one condition on `x`. */
function textOf(op: StoreCondition['op'], values?: readonly StoreScalar[]): string {
  const builder = new TestBuilder(new TestDialect(), 'v');
  return builder.compare('x', values === undefined ? { op } : { op, values });
}

describe('[3.1] the operator switch of SqlBuilder', () => {
  it('[3.1.1] every operator has a text from the hooks', () => {
    // A key per operator: the compiler refuses the object when an operator is missing.
    const ops: Record<StoreCondition['op'], readonly StoreScalar[]> = {
      null: [],
      'not-null': [],
      undefined: [],
      'not-undefined': [],
      true: [],
      false: [],
      'empty-array': [],
      'not-empty-array': [],
      eq: [1],
      'not-eq': [1],
      gt: [1],
      gte: [1],
      lt: [1],
      lte: [1],
      between: [1, 2],
      'not-between': [1, 2],
      starts: ['a'],
      'not-starts': ['a'],
      ends: ['a'],
      'not-ends': ['a'],
      contains: ['a'],
      'not-contains': ['a'],
      matches: ['a*'],
      'not-matches': ['a*'],
      in: [1, 2],
      'not-in': [1, 2],
      includes: [1],
      'not-includes': [1],
      intersects: [1],
      'not-intersects': [1],
      exists: ['a'],
      'not-exists': ['a'],
    };
    for (const [op, values] of Object.entries(ops)) {
      const text = textOf(op as StoreCondition['op'], values);
      expect(typeof text, op).toBe('string');
      expect(text.length, op).toBeGreaterThan(0);
    }
  });

  it('[3.1.2] a negated operator is the NOT of its operator under the same type guard', () => {
    expect(textOf('starts', ['a'])).toBe('[string(x): starts(x, $1)]');
    expect(textOf('not-starts', ['a'])).toBe('[string(x): NOT (starts(x, $1))]');
    expect(textOf('not-matches', ['a*'])).toBe('[string(x): NOT (matches(x, $1))]');
    expect(textOf('not-includes', [1])).toBe('[array(x): NOT (all(x, $1))]');
    expect(textOf('not-intersects', [1])).toBe('[array(x): NOT (some(x, $1))]');
    expect(textOf('empty-array')).toBe('[array(x): NOT (elements(x))]');
    expect(textOf('not-empty-array')).toBe('[array(x): elements(x)]');
    // eq and in match by equality alone; their negations need a value that is there.
    expect(textOf('eq', [1])).toBe('x = $1');
    expect(textOf('not-eq', [1])).toBe('[valued(x): NOT (x = $1)]');
    expect(textOf('in', [1, 2])).toBe('(x = $1 OR x = $2)');
    expect(textOf('not-in', [1, 2])).toBe('[valued(x): NOT ((x = $1 OR x = $2))]');
    expect(textOf('undefined')).toBe('t(x) IS NULL');
    expect(textOf('not-undefined')).toBe('t(x) IS NOT NULL');
    expect(textOf('not-null')).toBe('(valued(x))');
  });

  it('[3.1.3] ordered operators compare numbers as numbers and strings as text', () => {
    expect(textOf('gt', [5])).toBe('[number(x): n(x) > $1]');
    expect(textOf('lte', ['m'])).toBe('[string(x): s(x) <= $1]');
    expect(textOf('not-between', [1, 9])).toBe('[number(x): n(x) NOT BETWEEN $1 AND $2]');
    expect(textOf('between', ['a', 'f'])).toBe('[string(x): s(x) BETWEEN $1 AND $2]');
  });

  it('[3.1.4] exists asks every key once, in order', () => {
    expect(textOf('exists', ['a', 'b', 'a'])).toBe('[object(x): keys(x, a|b)]');
    expect(textOf('not-exists', ['a'])).toBe('[object(x): NOT (keys(x, a))]');
  });

  it('[3.1.5] without an own guard, a condition is a CASE that is false for another type', () => {
    const builder = new HookBuilder(new TestDialect(), 'v');
    expect(builder.compare('x', { op: 'contains', values: ['a'] })).toBe(
      'CASE WHEN string(x) THEN contains(x, $1) ELSE FALSE END',
    );
  });
});
