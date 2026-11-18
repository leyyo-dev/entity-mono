import type ts from 'typescript';
import type { TypeScript } from '@leyyo/cli-ts';

/** The module the decorators and the repository of an entity come from. */
export const ENTITY_MODULE = '@leyyo/entity';

/**
 * Fields the repository writes on every record (`SYSTEM_FIELDS` of `meta.ts`); an entity may
 * declare them, a path may name them either way.
 */
const SYSTEM_FIELDS = ['id', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];

/** The fields a list may filter and sort by without `@Filterable` or `@Sortable`. */
export const ALWAYS_LISTABLE = ['id', 'createdAt', 'updatedAt'];

/** How deep base classes and relations are followed. */
const MAX_DEPTH = 8;

/** A field of an entity class as its source declares it. */
export interface EntityField {
  readonly name: string;
  /** Its declaration, `undefined` for the fields the repository writes. */
  readonly node: ts.PropertyDeclaration | undefined;
  /** The decorators of `@leyyo/entity` on it, by their exported names (`Filterable`, `Unique`). */
  readonly decorators: ReadonlySet<string>;
  /** The target of `@Relation(() => Target)`, when it is a class of the program. */
  readonly target: ts.ClassDeclaration | undefined;
}

/** An `@Entity` class as its source declares it. */
export interface EntityModel {
  readonly node: ts.ClassDeclaration;
  /** Its FQN: the text of `@Entity('…')` or `FQN.of('…')` with the package's prefix. */
  readonly fqn: string | undefined;
  /** The name it is shown by: its FQN, else its class name. */
  readonly label: string;
  /** Every name a path may start with: its fields, the system fields, the isolation, the date parts. */
  readonly fields: ReadonlyMap<string, EntityField>;
  /**
   * Whether every field is known: `false` when a base class could not be read, so an unknown name
   * is never reported.
   */
  readonly isClosed: boolean;
  /** The fields whose date parts are stored next to them (`saleDate` → `saleDateParts`). */
  readonly dateParts: readonly string[];
}

/** Reads entity classes and the repositories of entities from the AST of the language service. */
export interface EntityModels {
  /** The entity of a class, when it carries `@Entity` of `@leyyo/entity`. */
  of(
    ts: TypeScript,
    checker: ts.TypeChecker,
    node: ts.ClassDeclaration,
    prefix: string | undefined,
  ): EntityModel | undefined;
  /**
   * The entity whose records the value of `expression` reads and writes: a `Repo<T>` of
   * `@leyyo/entity`, or a class extending it that names its entity in `super(Entity, …)` or as
   * its type argument.
   */
  ofRepository(
    ts: TypeScript,
    checker: ts.TypeChecker,
    expression: ts.Expression,
    prefix: string | undefined,
  ): EntityModel | undefined;
  /** The names a file imports from `module`: local name → exported name. */
  importsOf(ts: TypeScript, sourceFile: ts.SourceFile, module: string): ReadonlyMap<string, string>;
  /** The class an identifier stands for, through imports. */
  classOf(ts: TypeScript, checker: ts.TypeChecker, node: ts.Node): ts.ClassDeclaration | undefined;
}

/** The name and the arguments of a decorator written as a call: `@Unique({ … })`. */
interface DecoratorCall {
  readonly name: string;
  readonly args: readonly ts.Expression[];
}

class EntityModelsImpl implements EntityModels {
  private readonly _imports = new WeakMap<
    ts.SourceFile,
    Map<string, ReadonlyMap<string, string>>
  >();
  private readonly _models = new WeakMap<ts.ClassDeclaration, EntityModel | null>();

  of(
    ts: TypeScript,
    checker: ts.TypeChecker,
    node: ts.ClassDeclaration,
    prefix: string | undefined,
  ): EntityModel | undefined {
    const known = this._models.get(node);
    if (known !== undefined) {
      return known ?? undefined;
    }
    const model = this._read(ts, checker, node, prefix);
    this._models.set(node, model ?? null);
    return model;
  }

  ofRepository(
    ts: TypeScript,
    checker: ts.TypeChecker,
    expression: ts.Expression,
    prefix: string | undefined,
  ): EntityModel | undefined {
    const type = checker.getTypeAtLocation(expression);
    const cls = type.getSymbol()?.declarations?.find((d) => ts.isClassDeclaration(d));
    if (cls === undefined) {
      return undefined;
    }
    if (this._isRepo(cls)) {
      const [arg] = checker.getTypeArguments(type as ts.TypeReference);
      const target = arg?.getSymbol()?.declarations?.find((d) => ts.isClassDeclaration(d));
      return target === undefined ? undefined : this.of(ts, checker, target, prefix);
    }
    return this._entityOfRepoClass(ts, checker, cls, prefix, 0);
  }

  importsOf(
    ts: TypeScript,
    sourceFile: ts.SourceFile,
    module: string,
  ): ReadonlyMap<string, string> {
    let byModule = this._imports.get(sourceFile);
    if (byModule === undefined) {
      byModule = new Map();
      this._imports.set(sourceFile, byModule);
    }
    let names = byModule.get(module);
    if (names === undefined) {
      const found = new Map<string, string>();
      for (const s of sourceFile.statements) {
        if (!ts.isImportDeclaration(s)) {
          continue;
        }
        const bindings = s.importClause?.namedBindings;
        if (
          bindings !== undefined &&
          ts.isNamedImports(bindings) &&
          ts.isStringLiteral(s.moduleSpecifier) &&
          s.moduleSpecifier.text === module
        ) {
          for (const e of bindings.elements) {
            found.set(e.name.text, (e.propertyName ?? e.name).text);
          }
        }
      }
      names = found;
      byModule.set(module, names);
    }
    return names;
  }

  classOf(ts: TypeScript, checker: ts.TypeChecker, node: ts.Node): ts.ClassDeclaration | undefined {
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
      symbol = checker.getAliasedSymbol(symbol);
    }
    return symbol?.declarations?.find((d) => ts.isClassDeclaration(d));
  }

  /** The entity of a class that extends `Repo`: `super(Entity, …)`, else `extends Repo<Entity>`. */
  private _entityOfRepoClass(
    ts: TypeScript,
    checker: ts.TypeChecker,
    cls: ts.ClassDeclaration,
    prefix: string | undefined,
    depth: number,
  ): EntityModel | undefined {
    if (depth > MAX_DEPTH) {
      return undefined;
    }
    const heritage = cls.heritageClauses
      ?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)
      ?.types.at(0);
    if (heritage === undefined) {
      return undefined;
    }
    const base = this.classOf(ts, checker, heritage.expression);
    if (base === undefined) {
      return undefined;
    }
    const ctor = cls.members.find((m) => ts.isConstructorDeclaration(m));
    const first = ctor?.body === undefined ? undefined : this._superArgument(ts, ctor.body);
    const given = first === undefined ? undefined : this.classOf(ts, checker, first);
    if (given !== undefined) {
      return this.of(ts, checker, given, prefix);
    }
    const [typeArg] = heritage.typeArguments ?? [];
    if (this._isRepo(base)) {
      const target =
        typeArg !== undefined && ts.isTypeReferenceNode(typeArg)
          ? this.classOf(ts, checker, typeArg.typeName)
          : undefined;
      return target === undefined ? undefined : this.of(ts, checker, target, prefix);
    }
    return this._entityOfRepoClass(ts, checker, base, prefix, depth + 1);
  }

  /** The first argument of the `super(…)` call of a constructor. */
  private _superArgument(ts: TypeScript, body: ts.Block): ts.Expression | undefined {
    for (const s of body.statements) {
      if (
        ts.isExpressionStatement(s) &&
        ts.isCallExpression(s.expression) &&
        s.expression.expression.kind === ts.SyntaxKind.SuperKeyword
      ) {
        return s.expression.arguments[0];
      }
    }
    return undefined;
  }

  /** Whether a class is `Repo` of `@leyyo/entity` (its declaration file, or its source here). */
  private _isRepo(cls: ts.ClassDeclaration): boolean {
    const file = cls.getSourceFile().fileName.replaceAll('\\', '/');
    return (
      cls.name?.text === 'Repo' &&
      (file.includes(`/${ENTITY_MODULE}/`) || file.includes('/entity-mono/workspaces/base/src/'))
    );
  }

  private _read(
    ts: TypeScript,
    checker: ts.TypeChecker,
    node: ts.ClassDeclaration,
    prefix: string | undefined,
  ): EntityModel | undefined {
    const names = this.importsOf(ts, node.getSourceFile(), ENTITY_MODULE);
    const entity = this._decoratorsOf(ts, node, names).find((d) => d.name === 'Entity');
    if (entity === undefined) {
      return undefined;
    }
    const fqn = this._fqnOf(ts, entity.args[0], prefix);
    const options = entity.args[1];
    const fields = new Map<string, EntityField>();
    const add = (name: string): void => {
      if (!fields.has(name)) {
        fields.set(name, { name, node: undefined, decorators: new Set(), target: undefined });
      }
    };
    SYSTEM_FIELDS.forEach(add);
    this._strings(ts, this._option(ts, options, 'isolation')).forEach((s) => {
      add(s.text);
    });
    const dateParts = this._strings(ts, this._option(ts, options, 'dateParts')).map((s) => s.text);
    let isClosed = true;
    let cls: ts.ClassDeclaration | undefined = node;
    for (let depth = 0; cls !== undefined && depth <= MAX_DEPTH; depth++) {
      const own = this.importsOf(ts, cls.getSourceFile(), ENTITY_MODULE);
      for (const member of cls.members) {
        const name = member.name;
        if (
          !ts.isPropertyDeclaration(member) ||
          name === undefined ||
          !(ts.isIdentifier(name) || ts.isStringLiteral(name)) ||
          fields.get(name.text)?.node !== undefined
        ) {
          continue;
        }
        const decorators = this._decoratorsOf(ts, member, own);
        const relation = decorators.find((d) => d.name === 'Relation')?.args[0];
        const target =
          relation !== undefined && ts.isArrowFunction(relation) && !ts.isBlock(relation.body)
            ? this.classOf(ts, checker, relation.body)
            : undefined;
        fields.set(name.text, {
          name: name.text,
          node: member,
          decorators: new Set(decorators.map((d) => d.name)),
          target,
        });
        if (decorators.some((d) => d.name === 'DateParts')) {
          dateParts.push(name.text);
        }
      }
      const heritage: ts.ExpressionWithTypeArguments | undefined = cls.heritageClauses
        ?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)
        ?.types.at(0);
      const base: ts.ClassDeclaration | undefined =
        heritage === undefined ? undefined : this.classOf(ts, checker, heritage.expression);
      if (heritage !== undefined && base === undefined) {
        isClosed = false;
      }
      cls = base;
    }
    for (const date of dateParts) {
      add(`${date}Parts`);
    }
    return {
      node,
      fqn,
      label: fqn ?? node.name?.text ?? 'the entity',
      fields,
      isClosed,
      dateParts,
    };
  }

  /** The FQN an argument gives: a string, or `FQN.of('Name')` under the package's prefix. */
  private _fqnOf(
    ts: TypeScript,
    arg: ts.Expression | undefined,
    prefix: string | undefined,
  ): string | undefined {
    if (arg === undefined) {
      return undefined;
    }
    if (ts.isStringLiteralLike(arg)) {
      return arg.text;
    }
    const [name] = ts.isCallExpression(arg) ? arg.arguments : [];
    return prefix !== undefined &&
      ts.isCallExpression(arg) &&
      ts.isPropertyAccessExpression(arg.expression) &&
      arg.expression.name.text === 'of' &&
      name !== undefined &&
      ts.isStringLiteralLike(name)
      ? `${prefix}.${name.text}`
      : undefined;
  }

  /** The value of a property of an object literal argument. */
  private _option(
    ts: TypeScript,
    options: ts.Expression | undefined,
    key: string,
  ): ts.Expression | undefined {
    if (options === undefined || !ts.isObjectLiteralExpression(options)) {
      return undefined;
    }
    for (const p of options.properties) {
      if (ts.isPropertyAssignment(p) && this._keyOf(ts, p.name) === key) {
        return p.initializer;
      }
    }
    return undefined;
  }

  /** The string literals of an array literal. */
  private _strings(ts: TypeScript, list: ts.Expression | undefined): ts.StringLiteralLike[] {
    return list !== undefined && ts.isArrayLiteralExpression(list)
      ? list.elements.filter((e) => ts.isStringLiteralLike(e))
      : [];
  }

  private _keyOf(ts: TypeScript, name: ts.PropertyName): string | undefined {
    return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
  }

  /** The decorators of `@leyyo/entity` written as calls on a node, by their exported names. */
  private _decoratorsOf(
    ts: TypeScript,
    node: ts.Node,
    names: ReadonlyMap<string, string>,
  ): DecoratorCall[] {
    const found: DecoratorCall[] = [];
    for (const d of ts.canHaveDecorators(node) ? (ts.getDecorators(node) ?? []) : []) {
      const call = d.expression;
      const name =
        ts.isCallExpression(call) && ts.isIdentifier(call.expression)
          ? names.get(call.expression.text)
          : undefined;
      if (name !== undefined && ts.isCallExpression(call)) {
        found.push({ name, args: call.arguments });
      }
    }
    return found;
  }
}

/** Reads entity classes and the repositories of entities from the AST of the language service. */
export const entityModels: EntityModels = new EntityModelsImpl();
