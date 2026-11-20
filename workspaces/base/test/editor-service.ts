import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { vitestKit } from '@leyyo/test/vitest';
import type { EditorContext, EditorEntry } from '@leyyo/cli-ts';

/**
 * Declarations of the modules the test projects import: what the editor entry reads of them is
 * their names, never their code.
 */
const MODULES: Readonly<Record<string, string>> = {
  'node_modules/@leyyo/entity/package.json': '{ "name": "@leyyo/entity", "types": "index.d.ts" }',
  'node_modules/@leyyo/entity/index.d.ts': [
    'type D = (...args: any[]) => any;',
    'export declare function Entity(fqn: unknown, options?: object): D;',
    'export declare function Filterable(): D;',
    'export declare function Sortable(): D;',
    'export declare function Unique(options?: { with?: string[] }): D;',
    'export declare function Relation(target: () => unknown, options?: object): D;',
    'export declare function Derived(fn: (d: any) => unknown, options: { from: string[] }): D;',
    'export declare function Exchange(options?: { at?: string }): D;',
    'export declare function DateParts(): D;',
    'export declare abstract class Repo<T = Record<string, unknown>> {',
    '  protected constructor(cls: unknown, options: object);',
    '  findBy(field: string, value: unknown): Promise<T | undefined>;',
    '  list(request?: object, window?: object): Promise<unknown>;',
    '  report(request: object, window?: object): Promise<unknown>;',
    '  insert(input: Partial<T>): Promise<T>;',
    '  update(id: string, changes: Partial<T>, options?: object): Promise<T>;',
    '}',
    '',
  ].join('\n'),
  'node_modules/@leyyo/core/package.json': '{ "name": "@leyyo/core", "types": "index.d.ts" }',
  'node_modules/@leyyo/core/index.d.ts': [
    'type D = (...args: any[]) => any;',
    'export declare function Field(type?: unknown): D;',
    'export declare function Integer(): D;',
    'export declare function Email(): D;',
    'export declare function defineNamespace(prefix: string): { of(name: string): string };',
    '',
  ].join('\n'),
  'node_modules/@leyyo/rule-validator/package.json':
    '{ "name": "@leyyo/rule-validator", "types": "index.d.ts" }',
  'node_modules/@leyyo/rule-validator/index.d.ts': [
    'type D = (...args: any[]) => any;',
    'type R = ((...args: any[]) => D) & { items: (...args: any[]) => D };',
    'export declare const MinLength: R;',
    'export declare const Min: R;',
    'export declare const MinItems: R;',
    'export declare const Equals: R;',
    '',
  ].join('\n'),
};

/** A project in a temp folder with a language service over its TypeScript files. */
export interface EditorService {
  readonly root: string;
  /** The absolute path of a file of the project. */
  file(name: string): string;
  /** The offset of `text` in a file as written, plus `delta`. */
  at(name: string, text: string, delta?: number): number;
  /** What the entry gets for a file, as `@leyyo/cli-ts` builds it. */
  contextOf(name: string): EditorContext;
}

/**
 * A project of the package `@velo/catalog` (FQN prefix `velo.catalog`) with `files`, and the
 * context `@leyyo/cli-ts` hands an editor entry, made of a language service of the test.
 */
export function editorServiceOf(files: Readonly<Record<string, string>>): EditorService {
  const json = { name: '@velo/catalog', type: 'module' };
  const root = vitestKit.tempFolder({
    'package.json': JSON.stringify(json),
    ...MODULES,
    ...files,
  }).path;
  const names = Object.keys(files)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(root, f));
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => names,
    getScriptVersion: () => '1',
    getScriptSnapshot: (f) =>
      fs.existsSync(f) ? ts.ScriptSnapshot.fromString(fs.readFileSync(f, 'utf8')) : undefined,
    getCurrentDirectory: () => root,
    getCompilationSettings: () => ({
      module: ts.ModuleKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      allowImportingTsExtensions: true,
      noEmit: true,
      types: [],
    }),
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: (f) => fs.existsSync(f),
    readFile: (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined),
    readDirectory: (...args) => ts.sys.readDirectory(...args),
    directoryExists: (...args) => ts.sys.directoryExists(...args),
    getDirectories: (...args) => ts.sys.getDirectories(...args),
  };
  const service = ts.createLanguageService(host);
  const file = (name: string): string => path.join(root, name);
  return {
    root,
    file,
    at: (name, text, delta = 0) => (files[name] ?? '').indexOf(text) + delta,
    contextOf: (name) => {
      const program = service.getProgram();
      const sourceFile = program?.getSourceFile(file(name));
      if (program === undefined || sourceFile === undefined) {
        throw new TypeError(`${name} is not in the program`);
      }
      return {
        ts,
        program,
        sourceFile,
        pkg: { dir: root, name: json.name, fqnPrefix: 'velo.catalog', json },
        log: () => undefined,
      };
    },
  };
}

/** The diagnostics of an entry in a file: `rule: message`. */
export function findingsOf(entry: EditorEntry, service: EditorService, name: string): string[] {
  return (entry.diagnostics?.(service.contextOf(name)) ?? []).map((d) => `${d.rule}: ${d.message}`);
}
