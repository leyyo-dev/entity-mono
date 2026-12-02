/**
 * The entity tags of records (RFC 9110 8.8.3): a strong tag of the record's revision,
 * `"rev-<n>"`, and the conditions that name them (`If-Match`, `If-None-Match`).
 * @see RFC 9110
 */
export interface EntityTag {
  /** The strong tag of a revision, `"rev-3"`; `undefined` when the record has none. */
  of(revision: unknown): string | undefined;
  /**
   * The revisions an `If-Match` names: `any` for `*`, else the revisions of its strong tags of
   * this form. A weak tag (`W/"rev-3"`) or another tag names none, as If-Match compares strongly.
   */
  revisionsOf(ifMatch: string): 'any' | readonly number[];
  /**
   * Whether an `If-None-Match` names `tag`, or is `*`, by the weak comparison of RFC 9110: a read
   * with it answers 304.
   */
  isFresh(ifNoneMatch: string | undefined, tag: string): boolean;
}

/** A strong tag of a revision, `"rev-3"`. */
const REVISION_TAG = /^"rev-(\d{1,15})"$/;

class EntityTagImpl implements EntityTag {
  of(revision: unknown): string | undefined {
    return typeof revision === 'number' && Number.isSafeInteger(revision)
      ? `"rev-${String(revision)}"`
      : undefined;
  }

  revisionsOf(ifMatch: string): 'any' | readonly number[] {
    if (ifMatch.trim() === '*') {
      return 'any';
    }
    const revisions = new Set<number>();
    for (const tag of this._tagsOf(ifMatch)) {
      const match = REVISION_TAG.exec(tag);
      if (match?.[1] !== undefined) {
        revisions.add(Number(match[1]));
      }
    }
    return [...revisions];
  }

  isFresh(ifNoneMatch: string | undefined, tag: string): boolean {
    if (ifNoneMatch === undefined) {
      return false;
    }
    if (ifNoneMatch.trim() === '*') {
      return true;
    }
    const opaque = (t: string): string => t.replace(/^W\//, '');
    return this._tagsOf(ifNoneMatch).some((t) => opaque(t) === opaque(tag));
  }

  /** The tags of a list (`"a", W/"b"`); a tag never holds a comma, so a split is enough. */
  private _tagsOf(list: string): string[] {
    return list
      .split(',')
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
  }
}

/** The entity tags of records and the conditions that name them. */
export const entityTag: EntityTag = new EntityTagImpl();
