import { DeveloperError, testResets } from '@leyyo/core';
import type { DisplayLookup } from '@leyyo/entity-types';
import type { EntityDocument } from './decorators.ts';
import { InvalidRefError } from './errors/invalid-ref.error.ts';
import type { EntityDefinition, EntityField, FileField } from './meta.ts';
import type { FileChange, FileOwnerRef, FilesEventData } from './outbox.ts';

/**
 * The key under which `@leyyo/file` keeps its `fileHooks` on `globalThis` (`FILE_HOOKS_KEY`); read
 * here so `@leyyo/entity` never imports it: an application without files installs nothing more.
 */
const FILE_HOOKS_KEY = '@leyyo/file/hooks';

/**
 * What the repository calls of a file hook of `@leyyo/file` (`FileHook`), by its shape: the lookups
 * of files, and the claims and releases of the records that keep them.
 */
export interface EntityFileHook {
  readonly name: string;
  /**
   * The lookups of the files of the ids. Still named `pairs` in `@leyyo/file`: it becomes `lookups`
   * when file-mono takes the lookup names (common-mono todo).
   */
  pairs(ids: readonly string[]): Promise<readonly DisplayLookup[]>;
  claim(input: { readonly owner: FileOwnerRef; readonly files: readonly string[] }): Promise<void>;
  release(input: {
    readonly owner: FileOwnerRef;
    readonly files?: readonly string[];
  }): Promise<void>;
}

/** The pool of the file hooks (`fileHooks` of `@leyyo/file`), by its shape. */
export interface EntityFileHooks {
  find(name?: string): EntityFileHook | undefined;
}

/** A file of a record: the field it is in, its hook and its id. */
export interface EntityFileItem {
  readonly field: string;
  readonly hook: string;
  readonly id: string;
}

/**
 * The file fields of the entities (`@FileRelation`): their stored form, the files a write gains
 * and loses, and the calls of the file hooks.
 * @internal
 */
export interface EntityFiles {
  /** The file fields of an entity; empty for most. */
  fieldsOf(def: EntityDefinition): readonly EntityField[];
  /** The hook of the name, when `@leyyo/file` is loaded and the application attached it. */
  hookOf(name: string): EntityFileHook | undefined;
  /**
   * Every file hook the entity's file fields name is attached.
   * @throws {DeveloperError} `leyyo.entity.file-hook-missing`.
   */
  assertHooks(def: EntityDefinition): void;
  /**
   * A file field's value as it is stored: `{ id }` (or `{ lookup: { id }, custom }` when wrapped), a
   * list without repeated ids for a many field; `null` is removed (`[]` for a many field). A file
   * sent as the lookup a read or an upload gave keeps only its id.
   * @throws {InvalidRefError} for a value of another shape.
   */
  normalize(def: EntityDefinition, field: EntityField, value: unknown): unknown;
  /** The files of a record, each with its field and hook, in field order without repeats. */
  itemsOf(def: EntityDefinition, doc: EntityDocument): EntityFileItem[];
  /**
   * The changes of a write by hook: what `after` keeps and `before` did not (claim), and the
   * reverse (release); `[]` when nothing changed.
   */
  changesOf(
    def: EntityDefinition,
    before: EntityDocument | undefined,
    after: EntityDocument,
  ): FileChange[];
  /** The changes of a removed record: a release of everything it keeps, for every hook it names. */
  releaseAllOf(def: EntityDefinition): FileChange[];
  /**
   * Calls the hooks with the changes of an `entity.files-changed`: one `release`, then one
   * `claim` per hook; a rejection is thrown, so the event is tried again (the calls are
   * idempotent).
   * @throws {DeveloperError} `leyyo.entity.file-hook-missing`.
   */
  apply(data: FilesEventData): Promise<void>;
  /** Only for tests: the pool of file hooks to use instead of `@leyyo/file`'s; `undefined` stops it. */
  $testUse(hooks: EntityFileHooks | undefined): void;
}

/** What a field that is no file field counts as; `fieldsOf` gives file fields only. */
const NOT_FILE: FileField = { hook: 'main', isMany: false, isWrapped: false };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

class EntityFilesImpl implements EntityFiles {
  private _testHooks: EntityFileHooks | undefined;

  fieldsOf(def: EntityDefinition): readonly EntityField[] {
    return [...def.fields.values()].filter((f) => f.file !== undefined);
  }

  hookOf(name: string): EntityFileHook | undefined {
    const pool =
      this._testHooks ??
      ((globalThis as Record<symbol, unknown>)[Symbol.for(FILE_HOOKS_KEY)] as
        EntityFileHooks | undefined);
    return pool?.find(name);
  }

  assertHooks(def: EntityDefinition): void {
    for (const field of this.fieldsOf(def)) {
      const hook = field.file?.hook ?? 'main';
      if (this.hookOf(hook) === undefined) {
        throw new DeveloperError(
          'leyyo.entity.file-hook-missing',
          `${def.fqn}.${field.name} keeps files of the file hook "${hook}", which is not attached`,
          {
            entity: def.fqn,
            field: field.name,
            hook,
            hint: 'A file field reads its lookups and claims its files through a file hook of @leyyo/file; without it no file could be read or kept.',
            fix: `Install @leyyo/file and attach the hook of the file service under "${hook}" (AcmeFileHook.create(${hook === 'main' ? '' : `'${hook}'`}).attach()) before the application starts.`,
          },
        );
      }
    }
  }

  normalize(def: EntityDefinition, field: EntityField, value: unknown): unknown {
    const file: FileField = field.file ?? NOT_FILE;
    if (value === null) {
      return file.isMany ? [] : undefined;
    }
    const bad = (): never => {
      throw new InvalidRefError({ entity: def.fqn, field: field.name });
    };
    if (file.isMany ? !Array.isArray(value) : !isObject(value)) {
      return bad();
    }
    const out: EntityDocument[] = [];
    const seen = new Set<string>();
    for (const item of (file.isMany ? value : [value]) as unknown[]) {
      const ref = file.isWrapped ? (isObject(item) ? item['lookup'] : undefined) : item;
      const id = isObject(ref) ? ref['id'] : undefined;
      if (typeof id !== 'string' || id === '') {
        return bad();
      }
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      const custom = isObject(item) ? item['custom'] : undefined;
      out.push(
        file.isWrapped
          ? { lookup: { id }, ...(custom === undefined ? {} : { custom: structuredClone(custom) }) }
          : { id },
      );
    }
    return file.isMany ? out : out[0];
  }

  itemsOf(def: EntityDefinition, doc: EntityDocument): EntityFileItem[] {
    const out: EntityFileItem[] = [];
    for (const field of this.fieldsOf(def)) {
      const file: FileField = field.file ?? NOT_FILE;
      const value = doc[field.name];
      for (const item of Array.isArray(value) ? (value as unknown[]) : [value]) {
        const ref = file.isWrapped ? (isObject(item) ? item['lookup'] : undefined) : item;
        const id = isObject(ref) ? ref['id'] : undefined;
        if (typeof id === 'string' && !out.some((o) => o.hook === file.hook && o.id === id)) {
          out.push({ field: field.name, hook: file.hook, id });
        }
      }
    }
    return out;
  }

  changesOf(
    def: EntityDefinition,
    before: EntityDocument | undefined,
    after: EntityDocument,
  ): FileChange[] {
    const was = before === undefined ? [] : this.itemsOf(def, before);
    const now = this.itemsOf(def, after);
    const has = (list: readonly EntityFileItem[], i: EntityFileItem): boolean =>
      list.some((o) => o.hook === i.hook && o.id === i.id);
    const out: FileChange[] = [];
    for (const hook of new Set([...was, ...now].map((i) => i.hook))) {
      const claim = now.filter((i) => i.hook === hook && !has(was, i)).map((i) => i.id);
      const release = was.filter((i) => i.hook === hook && !has(now, i)).map((i) => i.id);
      if (claim.length > 0 || release.length > 0) {
        out.push({ hook, claim, release });
      }
    }
    return out;
  }

  releaseAllOf(def: EntityDefinition): FileChange[] {
    const hooks = new Set(this.fieldsOf(def).map((f) => (f.file ?? NOT_FILE).hook));
    return [...hooks].map((hook) => ({ hook, claim: [], release: [], isReleaseAll: true }));
  }

  async apply(data: FilesEventData): Promise<void> {
    for (const change of data.changes) {
      const hook = this.hookOf(change.hook);
      if (hook === undefined) {
        throw new DeveloperError(
          'leyyo.entity.file-hook-missing',
          `${data.entity} keeps files of the file hook "${change.hook}", which is not attached`,
          {
            entity: data.entity,
            hook: change.hook,
            hint: 'The claims and releases of a record go to the file hook its fields name; the event waits in the outbox until it is attached.',
            fix: `Attach the hook of the file service under "${change.hook}" in the service of ${data.entity}.`,
          },
        );
      }
      if (change.isReleaseAll === true) {
        await hook.release({ owner: data.owner });
        continue;
      }
      // Released first: a file the record lost in one field and kept in another is in neither.
      if (change.release.length > 0) {
        await hook.release({ owner: data.owner, files: change.release });
      }
      if (change.claim.length > 0) {
        await hook.claim({ owner: data.owner, files: change.claim });
      }
    }
  }

  $testUse(hooks: EntityFileHooks | undefined): void {
    this._testHooks = hooks;
  }
}

/**
 * The file fields of the entities.
 * @internal
 */
export const entityFiles: EntityFiles = new EntityFilesImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.files', () => {
  entityFiles.$testUse(undefined);
});
