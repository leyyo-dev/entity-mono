import type ts from 'typescript';
import type {
  EditorCompletion,
  EditorContext,
  EditorDiagnostic,
  EditorEntry,
  EditorFix,
  EditorSpan,
  TypeScript,
} from '@leyyo/cli-ts';
import { entityActions, RESERVED_ACTIONS } from './entity-actions.ts';
import {
  ALWAYS_LISTABLE,
  ENTITY_MODULE,
  entityModels,
  type EntityField,
  type EntityModel,
} from './entity-model.ts';
import { fieldRules } from './field-rules.ts';

/** The code of the diagnostics of the editor entries (`LEYYO_DIAGNOSTIC_CODE` of `@leyyo/cli-ts`). */
const LEYYO_DIAGNOSTIC_CODE = 97000;

/** The rules of the entity diagnostics. */
const RULES = {
  /** A name that is no field of the entity. */
  field: 'leyyo.entity.field',
  /** A list filter or a report group on a field without `@Filterable`. */
  filterable: 'leyyo.entity.filterable',
  /** A list sort on a field without `@Sortable`. */
  sortable: 'leyyo.entity.sortable',
  /** `findBy` / `getBy` on a field without `@Unique`. */
  unique: 'leyyo.entity.unique',
  /** `<entity FQN>:<action>` with an action the entity's texts do not name. */
  action: 'leyyo.entity.action',
} as const;

/**
 * How a name is used: a field of the entity (`@Unique({ with })`, `@Derived({ from })`,
 * `@Exchange({ at })`, a key written), a dotted path (`select`, `unset`, report columns), a filter,
 * a sort, a report group, or the unique field of `findBy`.
 */
type SiteUse = 'field' | 'path' | 'filter' | 'sort' | 'group' | 'unique';

/** A place where a field of an entity is named. */
interface FieldSite {
  /** The string, or the key of an object written to the repository. */
  readonly node: ts.StringLiteralLike | ts.Identifier;
  readonly use: SiteUse;
  readonly entity: EntityModel;
}

/** A finding with the name a fix would put in. */
interface Finding extends EditorDiagnostic {
  readonly suggestion?: string;
}

/** The repository methods and where their arguments name fields. */
const REPO_METHODS = new Set([
  'findBy',
  'getBy',
  'list',
  'report',
  'insert',
  'update',
  'replace',
  'upsert',
]);

/** `velo.catalog.Bike:reserve`: an entity FQN and an action. */
const PERMISSION = /^([a-z][\w-]*(?:\.[\w-]+)*\.[A-Z]\w*):([^:]*)$/;

/**
 * The editor features of `@leyyo/entity`, loaded by `@leyyo/cli-ts`:
 * - completions of the field names of an entity where they are named as strings: `@Unique({ with })`,
 *   `@Derived(…, { from })`, `@Exchange({ at })` in the entity, and the filters, sorts, `select`,
 *   report groups, columns and values, `unset` and `findBy` / `getBy` of its repository, through
 *   its relations after a dot (`brand.` → the fields of the brand);
 * - `leyyo.entity.field`: a name that is no field (with the fix "did you mean"), also a key of an
 *   object given to `insert`, `update`, `replace` or `upsert`;
 * - `leyyo.entity.filterable`, `.sortable`, `.unique`: a filter, a group, a sort or `findBy` on a
 *   field without `@Filterable`, `@Sortable` or `@Unique`, which fail at run time;
 * - completions and `leyyo.entity.action` of `<entity FQN>:<action>` permissions, the actions
 *   being those the entity's texts name (`src/assets/i18n`, group `actions`) and `set-immutable`,
 *   `set-marker`;
 * - `leyyo.entity.field-rule`: a validator on an entity field that refuses every value of its
 *   `@Field` type.
 */
class EntityEditorImpl implements EditorEntry {
  readonly name = ENTITY_MODULE;

  completions(context: EditorContext, position: number): readonly EditorCompletion[] {
    const { ts, sourceFile } = context;
    const literal = this._literalAt(ts, sourceFile, position);
    if (literal === undefined) {
      return [];
    }
    const start = literal.getStart(sourceFile) + 1;
    const replacement = { start, length: literal.text.length };
    const typed = literal.text.slice(0, Math.max(0, position - start));
    const site = this._sites(context).find((s) => s.node === literal);
    if (site !== undefined) {
      return this._fieldCompletions(context, site, typed, replacement);
    }
    return this._actionCompletions(context, typed, replacement);
  }

  diagnostics(context: EditorContext): readonly EditorDiagnostic[] {
    return this._findings(context).map((f) => ({
      rule: f.rule,
      message: f.message,
      severity: f.severity,
      start: f.start,
      length: f.length,
    }));
  }

  fixes(context: EditorContext, span: EditorSpan, codes: readonly number[]): readonly EditorFix[] {
    if (!codes.includes(LEYYO_DIAGNOSTIC_CODE)) {
      return [];
    }
    const { sourceFile } = context;
    return this._findings(context).flatMap((f) => {
      if (f.suggestion === undefined || !this._overlaps(f, span)) {
        return [];
      }
      const isQuoted = /^['"`]/.test(sourceFile.text.charAt(f.start));
      const edit = isQuoted
        ? { start: f.start + 1, length: f.length - 2, newText: f.suggestion }
        : { start: f.start, length: f.length, newText: f.suggestion };
      return [
        {
          name: 'leyyo-entity-name',
          description: `Change to '${f.suggestion}'`,
          changes: [{ file: sourceFile.fileName, edits: [edit] }],
        },
      ];
    });
  }

  /** Every finding of the file. */
  private _findings(context: EditorContext): Finding[] {
    const { ts, sourceFile, program, pkg } = context;
    if (sourceFile.isDeclarationFile) {
      return [];
    }
    const found: Finding[] = [];
    for (const site of this._sites(context)) {
      const finding = this._check(site, sourceFile);
      if (finding !== undefined) {
        found.push(finding);
      }
    }
    const checker = program.getTypeChecker();
    const visit = (node: ts.Node): void => {
      if (
        ts.isClassDeclaration(node) &&
        entityModels.of(ts, checker, node, pkg?.fqnPrefix) !== undefined
      ) {
        found.push(...fieldRules.check(ts, sourceFile, node));
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    if (pkg !== undefined) {
      found.push(...this._actions(context, entityActions.of(pkg.dir)));
    }
    return found;
  }

  /** The finding of a site, when its name does not fit. */
  private _check(site: FieldSite, sourceFile: ts.SourceFile): Finding | undefined {
    const text = site.node.text;
    if (text === '' || text.startsWith('_')) {
      return undefined;
    }
    const path = text.replaceAll('[]', '');
    const root = path.split('.')[0] ?? path;
    const span = { start: site.node.getStart(sourceFile), length: site.node.getWidth(sourceFile) };
    const { entity } = site;
    const field = entity.fields.get(root);
    if (field === undefined) {
      if (!entity.isClosed) {
        return undefined;
      }
      const suggestion = this._closest(root, [...entity.fields.keys()]);
      const rest = path.slice(root.length);
      return {
        ...span,
        rule: RULES.field,
        severity: 'warning',
        message: `${entity.label} has no field '${root}'${suggestion === undefined ? '' : `; did you mean '${suggestion}'?`}`,
        ...(suggestion === undefined || site.node.text !== path
          ? {}
          : { suggestion: `${suggestion}${rest}` }),
      };
    }
    switch (site.use) {
      case 'unique':
        return field.decorators.has('Unique')
          ? undefined
          : {
              ...span,
              rule: RULES.unique,
              severity: 'warning',
              message: `findBy needs a @Unique field; '${root}' of ${entity.label} is not (leyyo.entity.not-unique at run time)`,
            };
      case 'filter':
      case 'group':
      case 'sort': {
        const isSort = site.use === 'sort';
        if (this._isListable(entity, path, root, isSort ? 'Sortable' : 'Filterable')) {
          return undefined;
        }
        const verb = site.use === 'sort' ? 'sort' : site.use === 'group' ? 'group' : 'filter';
        return {
          ...span,
          rule: isSort ? RULES.sortable : RULES.filterable,
          severity: 'warning',
          message: `'${root}' of ${entity.label} has no @${isSort ? 'Sortable' : 'Filterable'}(), so a ${verb} by it fails with FilterFieldError`,
        };
      }
      case 'field':
      case 'path':
        return undefined;
    }
  }

  /** Whether a list may filter or sort by a path, as `_checkListField` of the repository says. */
  private _isListable(entity: EntityModel, path: string, root: string, flag: string): boolean {
    let own = root;
    const date = root.slice(0, -'Parts'.length);
    if (root.endsWith('Parts') && entity.dateParts.includes(date)) {
      own = date;
      if (ALWAYS_LISTABLE.includes(date)) {
        return true;
      }
    }
    return ALWAYS_LISTABLE.includes(path) || entity.fields.get(own)?.decorators.has(flag) === true;
  }

  /** The field names a site may take, after the relations of the typed path. */
  private _fieldCompletions(
    context: EditorContext,
    site: FieldSite,
    typed: string,
    replacement: EditorSpan,
  ): EditorCompletion[] {
    const { ts, program, pkg } = context;
    const segments = typed.split('.');
    segments.pop();
    let entity: EntityModel | undefined = site.entity;
    let prefix = '';
    for (const segment of segments) {
      const target: ts.ClassDeclaration | undefined = entity?.fields.get(
        segment.replaceAll('[]', ''),
      )?.target;
      entity =
        target === undefined
          ? undefined
          : entityModels.of(ts, program.getTypeChecker(), target, pkg?.fqnPrefix);
      prefix += `${segment}.`;
    }
    if (entity === undefined) {
      return [];
    }
    const isRoot = segments.length === 0;
    const fields = [...entity.fields.values()].filter(
      (f) => !isRoot || this._fits(site, entity, f),
    );
    return fields.map((f) => ({
      name: `${prefix}${f.name}`,
      detail: `${this._kindOf(f)} of ${entity.label}`,
      replacement,
    }));
  }

  /** Whether a root field fits the use of a site. */
  private _fits(site: FieldSite, entity: EntityModel, field: EntityField): boolean {
    switch (site.use) {
      case 'unique':
        return field.decorators.has('Unique');
      case 'filter':
      case 'group':
        return this._isListable(entity, field.name, field.name, 'Filterable');
      case 'sort':
        return this._isListable(entity, field.name, field.name, 'Sortable');
      case 'field':
      case 'path':
        return true;
    }
  }

  private _kindOf(field: EntityField): string {
    if (field.node === undefined) {
      return 'a field the repository writes';
    }
    return field.target !== undefined || field.decorators.has('Relation')
      ? 'a relation'
      : 'a field';
  }

  /** `<entity FQN>:<action>` completions in any string. */
  private _actionCompletions(
    context: EditorContext,
    typed: string,
    replacement: EditorSpan,
  ): EditorCompletion[] {
    if (context.pkg === undefined || !typed.includes('.')) {
      return [];
    }
    const all = entityActions.of(context.pkg.dir);
    const match = PERMISSION.exec(typed);
    const found: EditorCompletion[] = [];
    for (const [fqn, actions] of all) {
      if (match === null ? !fqn.startsWith(typed) : match[1] !== fqn) {
        continue;
      }
      for (const action of [...actions, ...RESERVED_ACTIONS]) {
        found.push({ name: `${fqn}:${action}`, detail: `an action of ${fqn}`, replacement });
      }
    }
    return found;
  }

  /** `<entity FQN>:<action>` strings whose action the entity's texts do not name. */
  private _actions(
    context: EditorContext,
    all: ReadonlyMap<string, ReadonlySet<string>>,
  ): Finding[] {
    const { ts, sourceFile } = context;
    if (all.size === 0) {
      return [];
    }
    const found: Finding[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteralLike(node)) {
        const match = PERMISSION.exec(node.text);
        const fqn = match?.[1];
        const action = match?.[2];
        const actions = fqn === undefined ? undefined : all.get(fqn);
        if (
          actions !== undefined &&
          action !== undefined &&
          !actions.has(action) &&
          !RESERVED_ACTIONS.includes(action)
        ) {
          const suggestion = this._closest(action, [...actions]);
          found.push({
            start: node.getStart(sourceFile),
            length: node.getWidth(sourceFile),
            rule: RULES.action,
            severity: 'warning',
            message: `${fqn ?? ''} has no action '${action}' in its texts (src/assets/i18n, actions)${suggestion === undefined ? '' : `; did you mean '${suggestion}'?`}`,
            ...(suggestion === undefined ? {} : { suggestion: `${fqn ?? ''}:${suggestion}` }),
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return found;
  }

  /** The places of the file that name fields of an entity. */
  private _sites(context: EditorContext): FieldSite[] {
    const { ts, sourceFile, program, pkg } = context;
    const checker = program.getTypeChecker();
    const prefix = pkg?.fqnPrefix;
    const sites: FieldSite[] = [];
    const add = (
      nodes: readonly (ts.StringLiteralLike | ts.Identifier)[],
      use: SiteUse,
      entity: EntityModel,
    ): void => {
      nodes.forEach((node) => sites.push({ node, use, entity }));
    };
    const visit = (node: ts.Node): void => {
      if (ts.isClassDeclaration(node)) {
        const entity = entityModels.of(ts, checker, node, prefix);
        if (entity !== undefined) {
          this._decoratorSites(ts, sourceFile, node, entity, add);
        }
      } else if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        REPO_METHODS.has(node.expression.name.text)
      ) {
        const entity = entityModels.ofRepository(ts, checker, node.expression.expression, prefix);
        if (entity !== undefined) {
          this._callSites(ts, node.expression.name.text, node.arguments, entity, add);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return sites;
  }

  /** `@Unique({ with })`, `@Derived(…, { from })` and `@Exchange({ at })` on an entity's fields. */
  private _decoratorSites(
    ts: TypeScript,
    sourceFile: ts.SourceFile,
    node: ts.ClassDeclaration,
    entity: EntityModel,
    add: (
      nodes: readonly (ts.StringLiteralLike | ts.Identifier)[],
      use: SiteUse,
      entity: EntityModel,
    ) => void,
  ): void {
    const names = entityModels.importsOf(ts, sourceFile, ENTITY_MODULE);
    for (const member of node.members) {
      for (const d of ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : []) {
        const call = d.expression;
        if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) {
          continue;
        }
        const [first, second] = call.arguments;
        const name = names.get(call.expression.text);
        /** Where each decorator names other fields: its options argument and their key. */
        const named: Readonly<Record<string, readonly [ts.Expression | undefined, string]>> = {
          Unique: [first, 'with'],
          Derived: [second, 'from'],
          Exchange: [first, 'at'],
        };
        const where = name === undefined ? undefined : named[name];
        if (where !== undefined) {
          add(this._strings(ts, this._option(ts, where[0], where[1])), 'field', entity);
        }
      }
    }
  }

  /** The names in the arguments of a repository method. */
  private _callSites(
    ts: TypeScript,
    method: string,
    args: readonly ts.Expression[],
    entity: EntityModel,
    add: (
      nodes: readonly (ts.StringLiteralLike | ts.Identifier)[],
      use: SiteUse,
      entity: EntityModel,
    ) => void,
  ): void {
    const [first, second, third] = args;
    const names = (list: ts.Expression | undefined, key: string): ts.StringLiteralLike[] =>
      this._items(ts, list).flatMap((item) => this._strings(ts, this._option(ts, item, key)));
    switch (method) {
      case 'findBy':
      case 'getBy':
        add(this._strings(ts, first), 'unique', entity);
        break;
      case 'list':
        add(names(this._option(ts, first, 'where'), 'name'), 'filter', entity);
        add(names(this._option(ts, first, 'orderBy'), 'name'), 'sort', entity);
        add(this._strings(ts, this._option(ts, second, 'select')), 'path', entity);
        break;
      case 'report':
        add(this._strings(ts, this._option(ts, first, 'groupBy')), 'group', entity);
        add(this._strings(ts, this._option(ts, first, 'columns')), 'path', entity);
        add(names(this._option(ts, first, 'values'), 'name'), 'path', entity);
        add(this._whereOfReport(ts, first), 'path', entity);
        break;
      case 'insert':
        add(this._keys(ts, first), 'field', entity);
        break;
      default:
        // update, replace, upsert: (id, input, { unset }).
        add(this._keys(ts, second), 'field', entity);
        add(this._strings(ts, this._option(ts, third, 'unset')), 'path', entity);
        break;
    }
  }

  /** The conditions of a report that name a field; one that names a value (`as`) is a HAVING. */
  private _whereOfReport(
    ts: TypeScript,
    request: ts.Expression | undefined,
  ): ts.StringLiteralLike[] {
    const values = new Set(
      this._items(ts, this._option(ts, request, 'values')).flatMap((v) =>
        this._strings(ts, this._option(ts, v, 'as')).map((s) => s.text),
      ),
    );
    return this._items(ts, this._option(ts, request, 'where'))
      .flatMap((c) => this._strings(ts, this._option(ts, c, 'name')))
      .filter((s) => !values.has(s.text));
  }

  /** The keys of an object literal without spreads or computed keys; none when it has one. */
  private _keys(
    ts: TypeScript,
    value: ts.Expression | undefined,
  ): (ts.Identifier | ts.StringLiteral)[] {
    if (value === undefined || !ts.isObjectLiteralExpression(value)) {
      return [];
    }
    const keys: (ts.Identifier | ts.StringLiteral)[] = [];
    for (const p of value.properties) {
      const name = p.name;
      if (
        !(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) ||
        name === undefined ||
        !(ts.isIdentifier(name) || ts.isStringLiteral(name))
      ) {
        return [];
      }
      keys.push(name);
    }
    return keys;
  }

  /** The value of a property of an object literal. */
  private _option(
    ts: TypeScript,
    value: ts.Expression | undefined,
    key: string,
  ): ts.Expression | undefined {
    if (value === undefined || !ts.isObjectLiteralExpression(value)) {
      return undefined;
    }
    for (const p of value.properties) {
      if (
        ts.isPropertyAssignment(p) &&
        (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
        p.name.text === key
      ) {
        return p.initializer;
      }
    }
    return undefined;
  }

  /** The elements of an array literal. */
  private _items(ts: TypeScript, value: ts.Expression | undefined): readonly ts.Expression[] {
    return value !== undefined && ts.isArrayLiteralExpression(value) ? value.elements : [];
  }

  /** A string, or the strings of an array literal. */
  private _strings(ts: TypeScript, value: ts.Expression | undefined): ts.StringLiteralLike[] {
    if (value === undefined) {
      return [];
    }
    if (ts.isStringLiteralLike(value)) {
      return [value];
    }
    return this._items(ts, value).filter((e) => ts.isStringLiteralLike(e));
  }

  /** The string literal the position is in. */
  private _literalAt(
    ts: TypeScript,
    sourceFile: ts.SourceFile,
    position: number,
  ): ts.StringLiteralLike | undefined {
    let found: ts.StringLiteralLike | undefined;
    const visit = (node: ts.Node): void => {
      if (position < node.getStart(sourceFile) || position > node.getEnd()) {
        return;
      }
      if (ts.isStringLiteralLike(node) && position > node.getStart(sourceFile)) {
        found = node;
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return found;
  }

  /** The candidate closest to a name, within two edits and less than half of it. */
  private _closest(name: string, candidates: readonly string[]): string | undefined {
    let best: string | undefined;
    let bestDistance = Math.min(2, Math.floor(name.length / 2));
    for (const c of candidates) {
      const distance = this._distance(name.toLowerCase(), c.toLowerCase());
      if (distance <= bestDistance && c !== name) {
        bestDistance = distance;
        best = c;
      }
    }
    return best;
  }

  /** The Levenshtein distance of two names. */
  private _distance(a: string, b: string): number {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        next.push(Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + cost));
      }
      row = next;
    }
    return row[b.length] ?? 0;
  }

  private _overlaps(a: EditorSpan, b: EditorSpan): boolean {
    return a.start <= b.start + b.length && b.start <= a.start + a.length;
  }
}

/** The editor features of `@leyyo/entity`. */
export const entityEditor: EditorEntry = new EntityEditorImpl();
