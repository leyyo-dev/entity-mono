import type { EntityDocument } from './decorators.ts';

/**
 * Reads and writes the values of a record by the name of a field: a top-level field (`name`) or
 * one of an entity part (`ext.door.widthCm`, `@EntityPart`), whose name is its dotted path.
 */
export interface FieldPath {
  /** The top-level field a name is in: `ext` of `ext.door.widthCm`. */
  rootOf(name: string): string;
  /** The value at the name; `undefined` where an object on the way is missing. */
  get(doc: EntityDocument | undefined, name: string): unknown;
  /**
   * Sets the value at the name. Only `doc` itself is changed: the objects on the way are copied,
   * so a record that shares them keeps its own values.
   */
  set(doc: EntityDocument, name: string, value: unknown): void;
  /** Removes the value at the name, as `set` does; nothing where an object on the way is missing. */
  delete(doc: EntityDocument, name: string): void;
}

const isObject = (value: unknown): value is EntityDocument =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

class FieldPathImpl implements FieldPath {
  rootOf(name: string): string {
    const at = name.indexOf('.');
    return at < 0 ? name : name.slice(0, at);
  }

  get(doc: EntityDocument | undefined, name: string): unknown {
    if (!name.includes('.')) {
      return doc?.[name];
    }
    let value: unknown = doc;
    for (const segment of name.split('.')) {
      if (!isObject(value)) {
        return undefined;
      }
      value = value[segment];
    }
    return value;
  }

  set(doc: EntityDocument, name: string, value: unknown): void {
    const [holder, last] = this._holder(doc, name);
    holder[last] = value;
  }

  delete(doc: EntityDocument, name: string): void {
    if (this.get(doc, name) === undefined) {
      return;
    }
    const [holder, last] = this._holder(doc, name);
    Reflect.deleteProperty(holder, last);
  }

  /** The object that holds the last segment, with every object below `doc` on the way copied. */
  private _holder(doc: EntityDocument, name: string): [EntityDocument, string] {
    const segments = name.split('.');
    const last = segments.pop() ?? name;
    let holder = doc;
    for (const segment of segments) {
      const inner = holder[segment];
      const copy: EntityDocument = isObject(inner) ? { ...inner } : {};
      holder[segment] = copy;
      holder = copy;
    }
    return [holder, last];
  }
}

/** The reader and writer of field values by name. */
export const fieldPath: FieldPath = new FieldPathImpl();
