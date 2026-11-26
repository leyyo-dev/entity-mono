import type { BaseError } from '@leyyo/core';
import { DeveloperError, ValidationError, type ErrorParams } from '@leyyo/core';

/**
 * The field errors of one write, given to `beforeInsert` and `beforeUpdate` of a repository: a
 * hook adds an error per wrong field instead of throwing one, and the repository throws them
 * all as one `ValidationError` (422), together with the errors of the input pipeline, before
 * the store is touched. The body is the one of the input pipeline's 422: one item per error,
 * each with its `path` in its params.
 *
 * ```ts
 * protected override async beforeInsert(doc: Order, issues: FieldIssues): Promise<void> {
 *   if (doc.couponCode !== undefined && !(await this.coupons.isValid(doc.couponCode))) {
 *     issues.add('$.couponCode', new InvalidCouponError({ code: doc.couponCode }));
 *   }
 * }
 * ```
 */
export interface FieldIssues {
  /**
   * Adds the error of a field. One error class per kind of problem, with the values it needs in
   * its params (`InvalidCouponError({ code })`); the repository puts `path` into them, so the
   * same class serves every field.
   * @param path The field: a JSON path from the record (`$.couponCode`, `$.lines[0].sku`), or a
   * field name (`couponCode`, taken as `$.couponCode`).
   * @param error The error of the field.
   * @throws {DeveloperError} `leyyo.entity.issues.invalid-path` when `path` is empty or starts
   * with `$` but not with `$.` or `$[`.
   */
  add(path: string, error: BaseError): void;
  /**
   * Whether a field, or a path below it, already has an error: of the input pipeline (a wrong
   * type, a broken validator) or added by the hook. A hook skips the checks of a wrong field.
   * @param path As in `add`.
   */
  has(path: string): boolean;
  /** Whether no field has an error yet. */
  readonly isEmpty: boolean;
}

/** The field errors of one write; the repository makes one per insert or update. */
export class FieldIssueList implements FieldIssues {
  private readonly _items: BaseError[] = [];
  private _params: ErrorParams | undefined;

  add(path: string, error: BaseError): void {
    const full = this._path(path);
    error.params = { ...error.params, path: full };
    this._items.push(error);
  }

  has(path: string): boolean {
    const full = this._path(path);
    return this._items.some((i) => {
      const at = i.params['path'];
      return (
        typeof at === 'string' &&
        (at === full || at.startsWith(`${full}.`) || at.startsWith(`${full}[`))
      );
    });
  }

  get isEmpty(): boolean {
    return this._items.length === 0;
  }

  /**
   * Takes the items of the input pipeline's `ValidationError` as they are (they carry their
   * paths) and keeps its params (`type`) for the error thrown at the end.
   * @returns The top-level fields that have an error (`$.address.city` -> `address`).
   */
  addPipeline(error: ValidationError): string[] {
    this._params = error.params;
    const fields = new Set<string>();
    for (const item of error.leaves) {
      this._items.push(item);
      const at = item.params['path'];
      const field = typeof at === 'string' ? TOP_FIELD.exec(at)?.[1] : undefined;
      if (field !== undefined) {
        fields.add(field);
      }
    }
    return [...fields];
  }

  /**
   * Throws every error as one `ValidationError`, when there is one.
   * @param params The params of the error when the input pipeline gave none (`type`).
   * @throws {ValidationError}.
   */
  throwIfAny(params: () => ErrorParams): void {
    if (this._items.length > 0) {
      throw ValidationError.of(this._items, this._params ?? params());
    }
  }

  private _path(path: string): string {
    if (path === '' || (path.startsWith('$') && !PATH_START.test(path))) {
      throw new DeveloperError('leyyo.entity.issues.invalid-path', `${path} is not a field path`, {
        path,
        hint: 'A field error names its field by a JSON path from the record, as the input pipeline does.',
        fix: "issues.add('$.couponCode', error), or issues.add('couponCode', error).",
      });
    }
    return path.startsWith('$') ? path : `$.${path}`;
  }
}

/** The start of a JSON path below the record: `$.` or `$[`. */
const PATH_START = /^\$[.[]/;
/** The top-level field of a path: `$.address.city` and `$.tags[0]` -> `address`, `tags`. */
const TOP_FIELD = /^\$\.([^.[]+)/;
