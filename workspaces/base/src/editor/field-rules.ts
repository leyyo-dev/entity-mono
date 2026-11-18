import type ts from 'typescript';
import type { EditorDiagnostic, TypeScript } from '@leyyo/cli-ts';
import { entityModels } from './entity-model.ts';

/** What a value of a field is, as far as a validator cares; `undefined` when it cannot be told. */
type ValueKind = 'text' | 'number' | 'boolean' | 'date' | 'list' | 'object';

/** The module of the format validators of the core (`@Email`, `@Integer`, ...). */
const CORE_MODULE = '@leyyo/core';
/** The module of the validators of leyyo/rule-mono. */
const RULE_MODULE = '@leyyo/rule-validator';

/**
 * The value each validator checks in its own scope (`@MinLength(3)`, not `.items(3)`), by its
 * exported name and module: any other value fails it. Only validators that refuse every other
 * kind are listed; the comparisons (`@Equals`, `@IsIn`, `@Between`) take several kinds and are
 * left out.
 */
const VALIDATORS: Readonly<Record<string, Readonly<Record<string, ValueKind>>>> = {
  [CORE_MODULE]: {
    Email: 'text',
    Url: 'text',
    Host: 'text',
    PlainText: 'text',
    Integer: 'number',
    Port: 'number',
  },
  [RULE_MODULE]: {
    ...Object.fromEntries(
      [
        'MinLength',
        'MaxLength',
        'BetweenLength',
        'Matches',
        'NotMatch',
        'StartsWith',
        'NotStartWith',
        'EndsWith',
        'NotEndWith',
        'Contains',
        'NotContain',
        'CharAt',
        'NotCharAt',
        'IsTrimmed',
        'SingleLine',
        'Multiline',
        'NoTabs',
        'NoWhitespace',
        'NoEmptyLines',
        'MinLines',
        'MaxLines',
        'MinWords',
        'MaxWords',
        'IsUuid',
        'IsIp',
        'IsPhoneNumber',
        'IsIsoDate',
        'IsIsoTime',
        'IsIsoDateTime',
        'IsIban',
        'IsCardNumber',
      ].map((n) => [n, 'text']),
    ),
    ...Object.fromEntries(
      [
        'Min',
        'Max',
        'IsPositive',
        'IsNegative',
        'NotPositive',
        'NotNegative',
        'IsDivisibleBy',
        'NotDivisibleBy',
        'IsEven',
        'IsOdd',
      ].map((n) => [n, 'number']),
    ),
    ...Object.fromEntries(
      ['MinDate', 'MaxDate', 'After', 'Before', 'InRange', 'NotInRange'].map((n) => [n, 'date']),
    ),
    ...Object.fromEntries(
      [
        'MinItems',
        'MaxItems',
        'NotDuplicated',
        'ContainsAny',
        'ContainsEvery',
        'NotContainAny',
        'NotContainEvery',
      ].map((n) => [n, 'list']),
    ),
  },
};

/** The kinds of the type names of `@Field('…')` that say it alone. */
const TYPE_NAMES: Readonly<Record<string, ValueKind>> = {
  string: 'text',
  'leyyo.core.PlainText': 'text',
  'leyyo.core.Email': 'text',
  'leyyo.core.Url': 'text',
  'leyyo.core.Host': 'text',
  'leyyo.rule.IsUuid': 'text',
  'leyyo.rule.IsIp': 'text',
  'leyyo.rule.IsPhoneNumber': 'text',
  'leyyo.rule.IsIsoDate': 'text',
  'leyyo.rule.IsIsoTime': 'text',
  'leyyo.rule.IsIsoDateTime': 'text',
  'leyyo.rule.IsIban': 'text',
  'leyyo.rule.IsCardNumber': 'text',
  number: 'number',
  bigint: 'number',
  'leyyo.core.Integer': 'number',
  'leyyo.core.Port': 'number',
  boolean: 'boolean',
  date: 'date',
  Date: 'date',
  object: 'object',
};

/** How a kind is named in a message. */
const KIND_TEXT: Readonly<Record<ValueKind, string>> = {
  text: 'a text',
  number: 'a number',
  boolean: 'a boolean',
  date: 'a date',
  list: 'a list',
  object: 'an object',
};

/**
 * The validators of a field against its type (`leyyo.entity.field-rule`): a validator that refuses
 * every value of the type `@Field` gives (`@MinLength(3)` on `@Field('leyyo.core.Integer')`), so
 * every write of the field would fail. Only clear cases: a type it cannot tell (a DTO, a literal,
 * a union of kinds, `unknown`) and a validator of a scope (`.items`, `.keys`, `.values`) are not
 * checked.
 */
export interface FieldRules {
  /** The findings on the properties of a class. */
  check(ts: TypeScript, sourceFile: ts.SourceFile, node: ts.ClassDeclaration): EditorDiagnostic[];
}

class FieldRulesImpl implements FieldRules {
  check(ts: TypeScript, sourceFile: ts.SourceFile, node: ts.ClassDeclaration): EditorDiagnostic[] {
    const core = entityModels.importsOf(ts, sourceFile, CORE_MODULE);
    const rules = entityModels.importsOf(ts, sourceFile, RULE_MODULE);
    const found: EditorDiagnostic[] = [];
    for (const member of node.members) {
      if (!ts.isPropertyDeclaration(member)) {
        continue;
      }
      const decorators = ts.getDecorators(member) ?? [];
      const field = decorators.find((d) => this._calls(ts, d, core) === 'Field');
      if (field === undefined || !ts.isCallExpression(field.expression)) {
        continue;
      }
      const [type] = field.expression.arguments;
      const kind =
        type === undefined
          ? this._kindOfNode(ts, member.type)
          : ts.isStringLiteralLike(type)
            ? this._kindOfText(type.text)
            : undefined;
      if (kind === undefined) {
        continue;
      }
      for (const d of decorators) {
        const fromCore = this._calls(ts, d, core);
        const fromRules = this._calls(ts, d, rules);
        const name = fromCore ?? fromRules;
        const wants =
          name === undefined
            ? undefined
            : VALIDATORS[fromCore === undefined ? RULE_MODULE : CORE_MODULE]?.[name];
        if (name === undefined || wants === undefined || wants === kind) {
          continue;
        }
        const typeText =
          type === undefined ? member.type?.getText(sourceFile) : type.getText(sourceFile);
        found.push({
          rule: 'leyyo.entity.field-rule',
          severity: 'warning',
          start: d.getStart(sourceFile),
          length: d.getWidth(sourceFile),
          message: `@${name} checks ${KIND_TEXT[wants]}, but ${member.name.getText(sourceFile)} is ${KIND_TEXT[kind]} (${type === undefined ? 'its type' : '@Field'} ${typeText ?? ''}): every value would fail it`,
        });
      }
    }
    return found;
  }

  /** The exported name of a decorator called directly (`@Min(1)`, not `@Min.items(1)`). */
  private _calls(
    ts: TypeScript,
    decorator: ts.Decorator,
    names: ReadonlyMap<string, string>,
  ): string | undefined {
    const call = decorator.expression;
    return ts.isCallExpression(call) && ts.isIdentifier(call.expression)
      ? names.get(call.expression.text)
      : undefined;
  }

  /** The kind of a type expression of `@Field('…')`. */
  private _kindOfText(text: string): ValueKind | undefined {
    const parts = text
      .split('|')
      .map((p) => p.trim())
      .filter((p) => p !== 'undefined' && p !== 'null');
    const [only] = parts;
    if (parts.length !== 1 || only === undefined) {
      return undefined;
    }
    if (only.endsWith('[]') || /^(List|Array|Set)</.test(only)) {
      return 'list';
    }
    return TYPE_NAMES[only.replace(/<.*>$/, '')];
  }

  /** The kind of the TypeScript type of a field without a type in `@Field()`. */
  private _kindOfNode(ts: TypeScript, node: ts.TypeNode | undefined): ValueKind | undefined {
    if (node === undefined) {
      return undefined;
    }
    if (ts.isUnionTypeNode(node)) {
      const items = node.types.filter(
        (t) =>
          t.kind !== ts.SyntaxKind.UndefinedKeyword &&
          !(ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword),
      );
      return items.length === 1 ? this._kindOfNode(ts, items[0]) : undefined;
    }
    const keywords: Partial<Record<ts.SyntaxKind, ValueKind>> = {
      [ts.SyntaxKind.StringKeyword]: 'text',
      [ts.SyntaxKind.NumberKeyword]: 'number',
      [ts.SyntaxKind.BigIntKeyword]: 'number',
      [ts.SyntaxKind.BooleanKeyword]: 'boolean',
    };
    const keyword = keywords[node.kind];
    if (keyword !== undefined) {
      return keyword;
    }
    if (ts.isArrayTypeNode(node)) {
      return 'list';
    }
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
      const name = node.typeName.text;
      return name === 'Date'
        ? 'date'
        : ['Array', 'ReadonlyArray', 'Set'].includes(name)
          ? 'list'
          : undefined;
    }
    return undefined;
  }
}

/** The validators of a field against its type. */
export const fieldRules: FieldRules = new FieldRulesImpl();
