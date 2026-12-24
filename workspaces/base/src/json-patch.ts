import { isDeepStrictEqual } from 'node:util';
import { JsonPatchMalformedError } from './errors/json-patch-malformed.error.ts';
import { JsonPatchTargetMissingError } from './errors/json-patch-target-missing.error.ts';
import { JsonPatchTestFailedError } from './errors/json-patch-test-failed.error.ts';
import { JsonPatchTooLargeError } from './errors/json-patch-too-large.error.ts';
import { JsonPatchOpItems, type JsonPatchOp } from './json-patch-op.ts';

/**
 * One operation of a JSON Patch document (RFC 6902 section 4). `path` and `from` are JSON
 * Pointers (RFC 6901): `''` is the whole document, `/a/0/b` a member, `~1` stands for `/` and `~0`
 * for `~` in a segment, `-` after an array the place past its end (`add` only).
 * @see RFC 6902
 * @see RFC 6901
 */
export interface JsonPatchOperation {
  readonly op: JsonPatchOp;
  readonly path: string;
  /** The source of `move` and `copy`. */
  readonly from?: string;
  /** The value of `add`, `replace` and `test`; `null` is a value. */
  readonly value?: unknown;
}

/**
 * JSON Patch (RFC 6902) with JSON Pointers (RFC 6901): checks a patch document and applies it to
 * a value, all operations or none.
 * @see RFC 6902
 * @see RFC 6901
 */
export interface JsonPatch {
  /**
   * The operations of a JSON Patch document, checked: an array of objects, each with a known `op`,
   * a valid `path`, a valid `from` for `move` and `copy` and a `value` for `add`, `replace` and
   * `test` (members of another name are ignored, as RFC 6902 4 says). Pointers never name a
   * segment that could reach a prototype (`__proto__`, `constructor`, `prototype`).
   * @throws {JsonPatchMalformedError} With the place of the first problem (`$[2].path`).
   */
  parse(document: unknown): JsonPatchOperation[];
  /**
   * The segments of a JSON Pointer, unescaped (`/a~1b/c~0d` is `['a/b', 'c~d']`); `[]` for `''`.
   * @throws {JsonPatchMalformedError} For a pointer that is not one (`at` is `$`).
   */
  segmentsOf(pointer: string): string[];
  /**
   * The value the operations make of `target`, applied in order on a copy: `target` is never
   * changed, and when one operation fails none is applied.
   * @throws {JsonPatchTargetMissingError} For a location that does not exist (422);
   * {JsonPatchTestFailedError} for a `test` that finds another value (409);
   * {JsonPatchMalformedError} for a value at the root that is no object when `target` is one;
   * {JsonPatchTooLargeError} when its `copy` operations together copy more than 1 MiB (413).
   */
  apply(target: unknown, operations: readonly JsonPatchOperation[]): unknown;
}

/** Segments a pointer never names: they would reach `Object.prototype` (prototype pollution). */
const FORBIDDEN: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
/** An array index of RFC 6901 4: no sign, no leading zero. */
const INDEX = /^(?:0|[1-9][0-9]*)$/;
/** The operations that need a `value`. */
const WITH_VALUE: ReadonlySet<string> = new Set(['add', 'replace', 'test']);
/** The operations that need a `from`. */
const WITH_FROM: ReadonlySet<string> = new Set(['move', 'copy']);

/** The most the `copy` operations of one patch copy together, in bytes as `_sizeOf` counts them. */
const COPY_LIMIT_BYTES = 1024 * 1024;
/** What a value costs besides its text: a number, a flag, an object, a list. */
const VALUE_BYTES = 8;

/** A container and the key of a location in it. */
interface Slot {
  readonly parent: Record<string, unknown> | unknown[];
  readonly key: string;
}

class JsonPatchImpl implements JsonPatch {
  parse(document: unknown): JsonPatchOperation[] {
    if (!Array.isArray(document)) {
      throw new JsonPatchMalformedError({ at: '$' });
    }
    return document.map((item: unknown, index) => this._operation(item, `$[${String(index)}]`));
  }

  segmentsOf(pointer: string): string[] {
    const segments = this._segments(pointer);
    if (segments === undefined) {
      throw new JsonPatchMalformedError({ at: '$' });
    }
    return segments;
  }

  apply(target: unknown, operations: readonly JsonPatchOperation[]): unknown {
    let doc = structuredClone(target);
    let copyLeft = COPY_LIMIT_BYTES;
    operations.forEach((operation, index) => {
      if (operation.op === 'copy') {
        // Counted before it is copied: `copy` of the document into itself doubles it each time.
        copyLeft -= this._sizeOf(this._value(doc, operation.from ?? '', index), copyLeft);
        if (copyLeft < 0) {
          throw new JsonPatchTooLargeError({ index, maxBytes: COPY_LIMIT_BYTES });
        }
      }
      doc = this._one(doc, operation, index);
    });
    return doc;
  }

  /**
   * About how many bytes a value takes: its texts and names, and `VALUE_BYTES` for each value.
   * Stops counting once it is past `limit`, so a large value costs no full walk.
   */
  private _sizeOf(value: unknown, limit: number): number {
    let size = 0;
    const open: unknown[] = [value];
    while (open.length > 0 && size <= limit) {
      const item = open.pop();
      size += VALUE_BYTES;
      if (typeof item === 'string') {
        size += item.length;
      } else if (ArrayBuffer.isView(item)) {
        size += item.byteLength;
      } else if (Array.isArray(item)) {
        for (const child of item as unknown[]) {
          open.push(child);
        }
      } else if (typeof item === 'object' && item !== null) {
        for (const [name, child] of Object.entries(item)) {
          size += name.length;
          open.push(child);
        }
      }
    }
    return size;
  }

  /** One checked operation of the document. */
  private _operation(item: unknown, at: string): JsonPatchOperation {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new JsonPatchMalformedError({ at });
    }
    const op: unknown = Reflect.get(item, 'op');
    if (typeof op !== 'string' || !(JsonPatchOpItems as readonly string[]).includes(op)) {
      throw new JsonPatchMalformedError({ at: `${at}.op` });
    }
    const path = this._pointer(Reflect.get(item, 'path'), `${at}.path`);
    if (op === 'remove' && path === '') {
      // The document is a record: it cannot become nothing.
      throw new JsonPatchMalformedError({ at: `${at}.path` });
    }
    const out: { op: JsonPatchOp; path: string; from?: string; value?: unknown } = {
      op: op as JsonPatchOp,
      path,
    };
    if (WITH_FROM.has(op)) {
      const from = this._pointer(Reflect.get(item, 'from'), `${at}.from`);
      // A location cannot be moved into one of its own children (RFC 6902 4.4).
      if (op === 'move' && path.startsWith(`${from}/`)) {
        throw new JsonPatchMalformedError({ at: `${at}.from` });
      }
      out.from = from;
    }
    if (WITH_VALUE.has(op)) {
      if (!Object.hasOwn(item, 'value')) {
        throw new JsonPatchMalformedError({ at: `${at}.value` });
      }
      out.value = Reflect.get(item, 'value');
    }
    return out;
  }

  /** A checked JSON Pointer. */
  private _pointer(value: unknown, at: string): string {
    if (typeof value !== 'string') {
      throw new JsonPatchMalformedError({ at });
    }
    const segments = this._segments(value);
    if (segments === undefined || segments.some((s) => FORBIDDEN.has(s))) {
      throw new JsonPatchMalformedError({ at });
    }
    return value;
  }

  /** The unescaped segments of a pointer; `undefined` when it is none (RFC 6901 3). */
  private _segments(pointer: string): string[] | undefined {
    if (pointer === '') {
      return [];
    }
    if (!pointer.startsWith('/') || /~(?![01])/.test(pointer)) {
      return undefined;
    }
    // `~1` first, then `~0`, so `~01` is `~1` and never `/` (RFC 6901 4).
    return pointer
      .slice(1)
      .split('/')
      .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'));
  }

  /** The document after one operation. */
  private _one(doc: unknown, operation: JsonPatchOperation, index: number): unknown {
    const { op, path } = operation;
    switch (op) {
      case 'add':
        return this._add(doc, path, structuredClone(operation.value), index);
      case 'remove':
        this._remove(doc, path, index);
        return doc;
      case 'replace': {
        if (path === '') {
          return this._root(doc, structuredClone(operation.value), index);
        }
        const slot = this._existing(doc, path, index);
        this._set(slot, structuredClone(operation.value));
        return doc;
      }
      case 'move': {
        const from = operation.from ?? '';
        if (from === path) {
          this._value(doc, from, index);
          return doc;
        }
        const value = this._value(doc, from, index);
        this._remove(doc, from, index);
        return this._add(doc, path, value, index);
      }
      case 'copy': {
        const value = structuredClone(this._value(doc, operation.from ?? '', index));
        return this._add(doc, path, value, index);
      }
      case 'test': {
        const found = this._find(doc, path);
        if (found === undefined || !isDeepStrictEqual(found.value, operation.value)) {
          throw new JsonPatchTestFailedError({ index, path });
        }
        return doc;
      }
    }
  }

  /** `add`: a new member, an array item inserted (or appended with `-`), or the whole document. */
  private _add(doc: unknown, path: string, value: unknown, index: number): unknown {
    if (path === '') {
      return this._root(doc, value, index);
    }
    const slot = this._slot(doc, path, index);
    if (Array.isArray(slot.parent)) {
      const at = slot.key === '-' ? slot.parent.length : this._index(slot.key);
      if (at === undefined || at > slot.parent.length) {
        throw new JsonPatchTargetMissingError({ index, path });
      }
      slot.parent.splice(at, 0, value);
      return doc;
    }
    this._set(slot, value);
    return doc;
  }

  /** `remove`: the member or the array item at `path`, which must exist. */
  private _remove(doc: unknown, path: string, index: number): void {
    const slot = this._existing(doc, path, index);
    if (Array.isArray(slot.parent)) {
      slot.parent.splice(Number(slot.key), 1);
    } else {
      Reflect.deleteProperty(slot.parent, slot.key);
    }
  }

  /** A whole new document; an object stays an object (a record never becomes a scalar). */
  private _root(doc: unknown, value: unknown, index: number): unknown {
    if (this._isObject(doc) && !this._isObject(value)) {
      throw new JsonPatchMalformedError({ at: `$[${String(index)}].value` });
    }
    return value;
  }

  /** The value at `path`, which must exist. */
  private _value(doc: unknown, path: string, index: number): unknown {
    const found = this._find(doc, path);
    if (found === undefined) {
      throw new JsonPatchTargetMissingError({ index, path });
    }
    return found.value;
  }

  /** The value at `path`; `undefined` when the location does not exist. */
  private _find(doc: unknown, path: string): { readonly value: unknown } | undefined {
    let current = doc;
    for (const segment of this.segmentsOf(path)) {
      const next = this._child(current, segment);
      if (next === undefined) {
        return undefined;
      }
      current = next.value;
    }
    return { value: current };
  }

  /** The slot of an existing location. */
  private _existing(doc: unknown, path: string, index: number): Slot {
    const slot = this._slot(doc, path, index);
    if (this._child(slot.parent, slot.key) === undefined) {
      throw new JsonPatchTargetMissingError({ index, path });
    }
    return slot;
  }

  /** The container of `path` and its last segment; the container must exist. */
  private _slot(doc: unknown, path: string, index: number): Slot {
    const segments = this.segmentsOf(path);
    const key = segments.pop() ?? '';
    const parent = this._find(doc, segments.map((s) => `/${this._escape(s)}`).join(''));
    if (parent === undefined || typeof parent.value !== 'object' || parent.value === null) {
      throw new JsonPatchTargetMissingError({ index, path });
    }
    return { parent: parent.value as Record<string, unknown> | unknown[], key };
  }

  /** The member or item of a container by a segment; `undefined` when there is none. */
  private _child(container: unknown, segment: string): { readonly value: unknown } | undefined {
    if (Array.isArray(container)) {
      const at = this._index(segment);
      return at === undefined || at >= container.length ? undefined : { value: container[at] };
    }
    // Own members only: an inherited one (`toString`) is no member of a JSON object.
    if (this._isObject(container) && Object.hasOwn(container, segment)) {
      return { value: container[segment] };
    }
    return undefined;
  }

  /** Sets a member (an own property always) or replaces an array item. */
  private _set(slot: Slot, value: unknown): void {
    if (Array.isArray(slot.parent)) {
      slot.parent[Number(slot.key)] = value;
      return;
    }
    Object.defineProperty(slot.parent, slot.key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  /** An array index of a segment; `undefined` when it is none. */
  private _index(segment: string): number | undefined {
    return INDEX.test(segment) ? Number(segment) : undefined;
  }

  /** A segment escaped back into a pointer. */
  private _escape(segment: string): string {
    return segment.replaceAll('~', '~0').replaceAll('/', '~1');
  }

  private _isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}

/** JSON Patch (RFC 6902). */
export const jsonPatch: JsonPatch = new JsonPatchImpl();
