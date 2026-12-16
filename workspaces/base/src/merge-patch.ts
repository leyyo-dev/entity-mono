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
}

/** JSON Merge Patch (RFC 7396). */
export const mergePatch: MergePatch = new MergePatchImpl();
