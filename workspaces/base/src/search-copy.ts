import {
  fieldsOf,
  fieldsOfNode,
  isDto,
  type AnyClass,
  type FieldSpec,
  type TypeNode,
} from '@leyyo/core';

/** The FQNs of the pipes of `@Pii` and `@Secret` of `@leyyo/core`. */
const PRIVATE_PIPES: ReadonlySet<string> = new Set(['leyyo.core.Pii', 'leyyo.core.Secret']);
/** Collection types whose first type argument is the type of an item. */
const LISTS: ReadonlySet<string> = new Set(['Array', 'List', 'Set', 'ReadonlyArray']);
/** Collection types whose second type argument is the type of a value. */
const MAPS: ReadonlySet<string> = new Set(['Map', 'Record']);

/**
 * The copy of a value for the search engine: the `@Pii` and `@Secret` fields of every DTO inside
 * it left out, at any depth, found by the declared types of the fields (a stored record holds plain
 * objects, not instances of its classes). The engine is an exit like a log line; the mask is bound
 * to it, not to the fields one entity happens to list.
 * @internal
 */
export interface SearchCopy {
  /** Whether a field is `@Pii` or `@Secret`. */
  isPrivate(field: FieldSpec): boolean;
  /** The copy of `value`, a value of `node`; the value itself when nothing in it is private. */
  ofNode(value: unknown, node: TypeNode): unknown;
  /** The copy of an object of the class `cls`; the object itself when `cls` is no DTO. */
  ofClass(value: unknown, cls: AnyClass): unknown;
}

class SearchCopyImpl implements SearchCopy {
  isPrivate(field: FieldSpec): boolean {
    return [...field.pipes.values()].flat().some((p) => PRIVATE_PIPES.has(p.spec.fqn));
  }

  ofNode(value: unknown, node: TypeNode): unknown {
    return this._copy(value, node, new Set());
  }

  ofClass(value: unknown, cls: AnyClass): unknown {
    return isDto(cls) ? this._object(value, fieldsOf(cls), new Set()) : value;
  }

  private _copy(value: unknown, node: TypeNode, seen: Set<object>): unknown {
    if (typeof value !== 'object' || value === null) {
      return value;
    }
    switch (node.kind) {
      case 'union':
      case 'intersection':
        // Every DTO the union may hold: a field private in any of them is left out.
        return node.items.reduce<unknown>((out, item) => this._copy(out, item, seen), value);
      case 'array':
        return Array.isArray(value)
          ? value.map((i: unknown) => this._copy(i, node.item, seen))
          : value;
      case 'tuple':
        return Array.isArray(value)
          ? value.map((i: unknown, index) => {
              const item = node.items[index];
              return item === undefined ? i : this._copy(i, item, seen);
            })
          : value;
      case 'ref':
        return this._ref(value, node, seen);
      case 'literal':
        return value;
    }
  }

  private _ref(value: object, node: TypeNode & { kind: 'ref' }, seen: Set<object>): unknown {
    const [first, second] = node.args;
    if (LISTS.has(node.name) && first !== undefined) {
      return Array.isArray(value) ? value.map((i: unknown) => this._copy(i, first, seen)) : value;
    }
    if (MAPS.has(node.name) && second !== undefined) {
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, this._copy(v, second, seen)]),
      );
    }
    const fields = fieldsOfNode(node);
    return fields === undefined ? value : this._object(value, fields, seen);
  }

  private _object(value: unknown, fields: readonly FieldSpec[], seen: Set<object>): unknown {
    if (typeof value !== 'object' || value === null || Array.isArray(value) || seen.has(value)) {
      return value;
    }
    seen.add(value);
    const byName = new Map(fields.map((f) => [f.name, f]));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const field = byName.get(key);
      if (field === undefined) {
        out[key] = item;
      } else if (!this.isPrivate(field)) {
        out[key] = this._copy(item, field.node, seen);
      }
    }
    seen.delete(value);
    return out;
  }
}

/** The copy of values for the search engine; see `SearchCopy`. */
export const searchCopy: SearchCopy = new SearchCopyImpl();
