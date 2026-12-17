/**
 * JSON Merge Patch (RFC 7396): applies a patch document to a value. An object patch merges member
 * by member into the value (an object, or `{}` when the value is none), `null` removes a member,
 * and anything else (a scalar, an array) replaces the value whole; arrays are never merged.
 * @see RFC 7396
 */
export interface MergePatch {
  /**
   * The value `patch` makes of `target`, as RFC 7396 section 2 writes it. Neither argument is
   * changed: the answer is a new object wherever the patch merges, the target's own values
   * elsewhere.
   * @param target The value as it is; `undefined` when there is none.
   * @param patch The patch document, or one of its members.
   */
  apply(target: unknown, patch: unknown): unknown;
  /** Whether a value is merged member by member: a plain object, not `null` and no array. */
  isObject(value: unknown): value is Record<string, unknown>;
  /**
   * The checked input of a merge patch with the `null`s of the raw input put back: the input
   * pipeline of `@leyyo/core` reads a `null` on a type without `| null` as left out and drops it,
   * while in a merge patch it clears the field. A `null` is put back only where the checked input
   * still has the object around it, and at the top only for a field of the entity (`fields`), so a
   * member the input type dropped as unknown stays dropped. The HTTP `PATCH` passes the body, the
   * GraphQL `patch` mutation its arguments.
   * @param input The checked input, without its id and revision.
   * @param raw The input as the transport received it; anything but an object changes nothing.
   * @param fields The fields of the entity a patch may name.
   */
  keepNulls(
    input: Readonly<Record<string, unknown>>,
    raw: unknown,
    fields: ReadonlySet<string>,
  ): Record<string, unknown>;
}

class MergePatchImpl implements MergePatch {
  apply(target: unknown, patch: unknown): unknown {
    if (!this.isObject(patch)) {
      return patch;
    }
    const result: Record<string, unknown> = this.isObject(target) ? { ...target } : {};
    for (const [name, value] of Object.entries(patch)) {
      if (value === null) {
        Reflect.deleteProperty(result, name);
      } else if (value !== undefined) {
        // An own property always, so `__proto__` in a patch never reaches the prototype.
        Object.defineProperty(result, name, {
          value: this.apply(result[name], value),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    return result;
  }

  isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  keepNulls(
    input: Readonly<Record<string, unknown>>,
    raw: unknown,
    fields: ReadonlySet<string>,
  ): Record<string, unknown> {
    if (!this.isObject(raw)) {
      return { ...input };
    }
    const out: Record<string, unknown> = { ...input };
    for (const [name, value] of Object.entries(raw)) {
      if (!fields.has(name)) {
        continue;
      }
      if (value === null) {
        out[name] ??= null;
      } else if (Object.hasOwn(out, name)) {
        out[name] = this._nested(out[name], value);
      }
    }
    return out;
  }

  /** A checked nested value with the `null`s of its raw value put back, where it is an object. */
  private _nested(cast: unknown, raw: unknown): unknown {
    if (!this.isObject(cast) || !this.isObject(raw)) {
      return cast;
    }
    const out: Record<string, unknown> = { ...cast };
    for (const [name, value] of Object.entries(raw)) {
      if (value === null) {
        out[name] ??= null;
      } else if (Object.hasOwn(out, name)) {
        out[name] = this._nested(out[name], value);
      }
    }
    return out;
  }
}

/** JSON Merge Patch (RFC 7396). */
export const mergePatch: MergePatch = new MergePatchImpl();
