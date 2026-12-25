import { createHash } from 'node:crypto';
import type { StoreAfter, StoreOrder, StoreScalar, StoreWhere } from '@leyyo/record';
import type { FilterRequest } from '@leyyo/entity-types';
import { InvalidPageTokenError } from './errors/invalid-page-token.error.ts';

/** How a token writes a sort key the record does not have. */
const MISSING: readonly never[] = [];

/** The longest page token taken, in characters. */
const MAX_LENGTH = 4096;

/** The type of a sort field, as `filterCheck.typeOf` gives it; `undefined` when not known. */
type SortFieldType = 'text' | 'number' | 'boolean' | 'array' | 'object' | undefined;

/**
 * The page token of a list (`ListWindow.pageToken`, `pagination.nextPageToken`; Google AIP-158, the
 * leyyo rule `pag.7`): base64url of `{ o, f, k }` JSON, `o` the sort it was made for (`name`,
 * `-price`, `id`: a `-` for a descending key; the id is always the last key), `f` the shape of the
 * filters and the search it was made for (`shapeOf`), `k` the stored values of the sort keys in
 * the last record of its page (`[]` for a missing one, which has another place than `null`) and `r`
 * its key. The next page is read by keyset after that place (`StoreQuery.after`). Opaque to
 * callers. Not signed: it holds only values of fields the caller may sort by, which it may see
 * (`FilterFieldError` refuses the others), and the id and the isolation of that record, so a token written by hand finds nothing paging would
 * not; it is checked against the sort, the filters and the search of the call instead.
 * @see Google AIP-158
 */
class ListPageToken {
  /**
   * The sort of a page: the asked sort with the id last, as the tie-breaker, unless the sort names
   * it already; so a token always points to one place. `more` are further tie-breakers, added
   * after it when the sort does not name them: the isolation ids of a list across isolations whose
   * ids repeat in each isolation, where the id alone names no single record.
   */
  orderOf(orderBy: readonly StoreOrder[], more: readonly string[] = []): StoreOrder[] {
    const order = [...orderBy];
    for (const path of ['id', ...more]) {
      if (!order.some((o) => o.path === path)) {
        order.push({ path, direction: 'asc' });
      }
    }
    return order;
  }

  /**
   * The condition of the records after `record` (a stored record) in the sort `order`, for a loop
   * that reads every record by keyset: a record that leaves or joins the pages read so far moves
   * no later record, so none is skipped or read twice. `order` must be total (end with the keys
   * that name one record). `undefined` when a key of the record holds no text or finite number.
   */
  after(
    order: readonly StoreOrder[],
    record: Readonly<Record<string, unknown>>,
  ): StoreWhere | undefined {
    const pairs: [StoreOrder, StoreScalar][] = [];
    for (const o of order) {
      const value = this._valueAt(record, o.path);
      if (!this._isKey(value)) {
        return undefined;
      }
      pairs.push([o, value]);
    }
    return pairs.length === 0 ? undefined : this._where(pairs);
  }

  /**
   * The shape of the filters and the search of a request, as a token keeps it: a short hash of
   * the conditions (in their order) and the search text, so a token is refused with other ones.
   */
  shapeOf(request: FilterRequest): string {
    const where = (request.where ?? []).map((c) =>
      'or' in c
        ? { or: c.or.map((i) => [i.name, i.op, i.values ?? null]) }
        : [c.name, c.op, c.values ?? null],
    );
    const json = JSON.stringify([(request.query ?? '').trim(), where]);
    return createHash('sha256').update(json, 'utf8').digest('base64url').slice(0, 22);
  }

  /**
   * The token after `record` (a stored record) in the sort `order`, for the filters and the search
   * of `shape`; `undefined` when a sort key of it holds a list or an object.
   */
  encode(
    order: readonly StoreOrder[],
    shape: string,
    record: { readonly key: string; readonly value: Readonly<Record<string, unknown>> },
  ): string | undefined {
    const keys: unknown[] = [];
    for (const o of order) {
      const value = this._valueAt(record.value, o.path);
      if (
        value !== undefined &&
        value !== null &&
        typeof value !== 'boolean' &&
        !this._isKey(value)
      ) {
        return undefined;
      }
      keys.push(value ?? (value === undefined ? MISSING : null));
    }
    const json = JSON.stringify({ o: this._spec(order), f: shape, k: keys, r: record.key });
    return Buffer.from(json, 'utf8').toString('base64url');
  }

  /**
   * The place of a token given for the sort `order` and the filters and search of `shape`, its
   * values checked against the types of their fields (`typeOf`).
   * @throws {InvalidPageTokenError} For a text that is not a page token, or one of another sort or
   * of other filters or another search.
   */
  decode(
    entity: string,
    token: string,
    order: readonly StoreOrder[],
    shape: string,
    typeOf: (path: string) => SortFieldType,
  ): StoreAfter {
    const fail = (problem: string): never => {
      throw new InvalidPageTokenError({ entity, problem });
    };
    const notOne = 'it is not a page token of a list';
    if (token === '' || token.length > MAX_LENGTH || !/^[A-Za-z0-9_-]+$/.test(token)) {
      return fail(notOne);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    } catch {
      return fail(notOne);
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !Array.isArray((parsed as { o?: unknown }).o) ||
      typeof (parsed as { f?: unknown }).f !== 'string' ||
      !Array.isArray((parsed as { k?: unknown }).k) ||
      typeof (parsed as { r?: unknown }).r !== 'string' ||
      (parsed as { r: string }).r === ''
    ) {
      return fail(notOne);
    }
    const { o, f, k, r } = parsed as { o: unknown[]; f: string; k: unknown[]; r: string };
    const spec = this._spec(order);
    if (o.length !== spec.length || o.some((s, i) => s !== spec[i])) {
      return fail('it was made for another sort');
    }
    if (f !== shape) {
      return fail('it was made for other filters or another search');
    }
    if (k.length !== order.length) {
      return fail(notOne);
    }
    const values = order.map((by, i): unknown => {
      const value = k[i];
      if (value === null) {
        return null;
      }
      if (Array.isArray(value)) {
        return value.length === 0 ? undefined : fail(notOne);
      }
      const type = typeOf(by.path);
      if (
        (!this._isKey(value) && typeof value !== 'boolean') ||
        (type === 'text' && typeof value !== 'string') ||
        (type === 'number' && typeof value !== 'number') ||
        (type === 'boolean' && typeof value !== 'boolean')
      ) {
        return fail(notOne);
      }
      return value;
    });
    return { values, key: r };
  }

  /**
   * The condition of the records after a place: for the keys `a asc, b desc, id asc` and the
   * values `x, y, z`, `a > x OR (a = x AND b < y) OR (a = x AND b = y AND id > z)`.
   */
  private _where(pairs: readonly (readonly [StoreOrder, StoreScalar])[]): StoreWhere {
    const branches = pairs.map(([by, key], index): StoreWhere[] => [
      ...pairs
        .slice(0, index)
        .map(([before, value]): StoreWhere => ({ path: before.path, op: 'eq', values: [value] })),
      { path: by.path, op: by.direction === 'asc' ? 'gt' : 'lt', values: [key] },
    ]);
    const [first] = branches;
    return branches.length === 1 && first?.[0] !== undefined ? first[0] : { or: branches };
  }

  /** The sort as the token writes it: `name`, `-price`. */
  private _spec(order: readonly StoreOrder[]): string[] {
    return order.map((o) => (o.direction === 'desc' ? `-${o.path}` : o.path));
  }

  /** Whether a value may be a key of a token: a text or a finite number. */
  private _isKey(value: unknown): value is string | number {
    return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
  }

  /** The value at a dotted path, `undefined` when a step is missing. */
  private _valueAt(record: Readonly<Record<string, unknown>>, path: string): unknown {
    let current: unknown = record;
    for (const segment of path.split('.')) {
      if (typeof current !== 'object' || current === null || !Object.hasOwn(current, segment)) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[segment];
    }
    return current;
  }
}

/** Builds and reads the page tokens of the lists (AIP-158), paged by keyset. */
export const listPageToken: ListPageToken = new ListPageToken();
