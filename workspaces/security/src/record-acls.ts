import { backgroundWork, config, DeveloperError, logger, MultipleError, tasks } from '@leyyo/core';
import {
  queryFilters,
  repositories,
  RevisionConflictError,
  type InternalCondition,
  type Repo,
} from '@leyyo/entity';
import { RecordAclCycleError } from './errors/record-acl-cycle.error.ts';
import { RecordAclMoveError } from './errors/record-acl-move.error.ts';
import { RecordAclConfig } from './config/record-acl.config.ts';
import { recordParents } from './record-parents.ts';
import { recordRefs } from './record-refs.ts';
import { recordTree } from './record-tree.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('RecordAcls'));

/**
 * The ACL of a record, at `_auth` (`RECORD_ACL_FIELD`); `isInheriting`, `isMoving` and
 * `movingSince` may be missing in an ACL written before them, and every write sets them: what the record rules of
 * `@leyyo/security` read (`allowTokens`, `denyTokens`, `inheritLineage`, `lineage`) and what the
 * moves keep, with the application's own fields beside them (`fields` of `RecordAclInput`).
 */
export interface RecordAcl {
  /** The user who is never denied; kept for the application. */
  readonly owner: string | null;
  /** The tokens that may act on the record; empty is open to everyone the snapshot allows. */
  readonly allowTokens: readonly string[];
  /** The tokens that may never act on it. */
  readonly denyTokens: readonly string[];
  /** The parent record (`recordRefs`), or `null` at the top. */
  readonly parent: string | null;
  /** Every parent above it, top first, whose deny it always inherits. */
  readonly lineage: readonly string[];
  /** The parents whose allow comes down to it: the lineage up to the first that does not inherit. */
  readonly inheritLineage: readonly string[];
  /** Whether its parent's allows come down. */
  readonly isInheriting?: boolean;
  /** Whether the records below it are being rewritten after a move. */
  readonly isMoving?: boolean;
  /** When its unfinished move began (ISO 8601), or `null`. */
  readonly movingSince?: string | null;
  /** Raised by every write of the ACL. */
  readonly rev: number;
  /** The application's own fields. */
  readonly [field: string]: unknown;
}

/** The parent record of an ACL: its repository, its id, and whether its allows come down. */
export interface RecordAclParent {
  readonly repo: Repo;
  readonly id: string;
  readonly inherit?: boolean;
}

/** What the application gives for the ACL of a record; the lineage is made from it. */
export interface RecordAclInput {
  /** The user who is never denied; left out, the current owner stays; `null` removes it. */
  readonly owner?: string | null;
  /**
   * The tokens that may act on the record (the application's form, `<role>~<actor>`); left out,
   * the current ones stay; `[]` removes them all (open).
   */
  readonly allowTokens?: readonly string[];
  /** The tokens that may never act on it; left out, the current ones stay; `[]` removes them. */
  readonly denyTokens?: readonly string[];
  /**
   * The parent record, of an entity that may contain this one (`@ContainsRecord`): its lineage goes on;
   * its allows come down unless `inherit` is `false` (a deny always does). Left out, the current
   * parent stays; another parent or `inherit` is a move: the records below are rewritten.
   */
  readonly parent?: RecordAclParent;
  /**
   * The application's own fields kept with the ACL (what its tokens are made of); never a field of
   * `RecordAcl` itself. Given, they replace the current fields as a whole (`{}` removes them all);
   * left out, the current fields stay.
   */
  readonly fields?: Readonly<Record<string, unknown>>;
}

/** The field of a record that holds its ACL. */
export const RECORD_ACL_FIELD = '_auth';

/** The fields of `RecordAcl` this package writes; `fields` of the input never sets them. */
const OWN_FIELDS = new Set([
  'owner',
  'allowTokens',
  'denyTokens',
  'parent',
  'lineage',
  'inheritLineage',
  'isInheriting',
  'isMoving',
  'movingSince',
  'rev',
]);

/** How often a write of an ACL is tried when another writer changed the record in between. */
const MAX_TRIES = 3;

/** How many times the records below a moved record are gone over until none changes. */
const MAX_PASSES = 3;

/** The page of a read of the records below a moved record. */
const PAGE = 500;

/** The task that finishes the moves whose process stopped: `leyyo run security.record-acl-moves`. */
const TASK = 'security.record-acl-moves';

/** A record below a moved one, with what it was read at. */
interface Below {
  readonly repo: Repo;
  readonly id: string;
  readonly acl: RecordAcl;
  readonly revision: number | undefined;
}

/** A record's ACL with the revision it was read at. */
interface ReadAcl {
  readonly acl: RecordAcl | undefined;
  readonly revision: number | undefined;
}

/**
 * Writes and reads the record ACLs (`_auth`) that the record rules of `@leyyo/security` read (they
 * only narrow what the caller's roles allow). Only this writes them; the application decides who
 * may call it (an owner, a `share` verb) and how its tokens are made.
 */
export interface RecordAcls {
  /**
   * Sets the ACL of a record: its tokens, the parent and the lineage, and the application's
   * fields. What the input leaves out stays as it was (a move keeps the owner, the tokens and the
   * fields); `owner: null`, `[]` and `fields: {}` remove them. Returns what is stored. A parent without an ACL gets an empty one (open, as before),
   * so its own parent can never change under its children later. Each write names the revision it
   * read, so a concurrent writer is never overwritten: the ACL is made again from the record as it
   * is then, up to three times.
   *
   * Another parent or `inherit` moves the record: it is marked `isMoving`, the records below it get
   * the new lineage (made from their parents' ACLs, top down, gone over until none changes), then
   * the mark goes. Up to `SECURITY_RECORD_ACL_MOVE_SYNC_MAX` records below in the call; a larger
   * subtree in the background, and `resume` (the task `security.record-acl-moves`) finishes what a
   * stopped process left. Until then the records below keep their old lineage.
   * @throws {RecordAclCycleError} for a parent below the record.
   * @throws {RecordAclMoveError} for a move while the record or its new parent is moving.
   * @throws {DeveloperError} `leyyo.security.entity.acl.own-field` for a field of `RecordAcl` in
   * `fields`.
   * @throws {RecordNotFoundError} of the repository for a missing record or parent.
   * @throws {RevisionConflictError} of the repository when the record kept changing for three tries.
   */
  set(repo: Repo, id: string, input: RecordAclInput): Promise<RecordAcl>;
  /** The ACL of a record; `undefined` without one (open to everyone the snapshot allows). */
  of(repo: Repo, id: string): Promise<RecordAcl | undefined>;
  /**
   * Finishes every move left `isMoving` in the repositories of the application (a stopped process,
   * a subtree larger than the call rewrites); answers how many it finished. Safe to run at any
   * time and on several pods: the records below are made again from their parents. A move that
   * cannot be finished (a record of it cannot be read) keeps no other from it: it stays
   * `isMoving`, is logged, and its error is thrown once every other move is finished.
   * @throws {MultipleError} for several moves that could not be finished; one throws its own error.
   */
  resume(): Promise<number>;
}

class RecordAclsImpl implements RecordAcls {
  async set(repo: Repo, id: string, input: RecordAclInput): Promise<RecordAcl> {
    const fields = input.fields;
    const taken = Object.keys(fields ?? {}).filter((k) => OWN_FIELDS.has(k));
    if (taken.length > 0) {
      throw new DeveloperError(
        'leyyo.security.entity.acl.own-field',
        'The fields of an ACL never set its own',
        {
          fields: taken,
          hint: 'The tokens, the owner and the lineage are written by recordAcls itself; fields are only the application’s own.',
          fix: `Give ${taken.join(', ')} through owner, allowTokens, denyTokens or parent of the input, and keep fields for your own keys.`,
        },
      );
    }
    for (let attempt = 1; ; attempt++) {
      try {
        return await this._set(repo, id, input, fields);
      } catch (e) {
        if (!(e instanceof RevisionConflictError) || attempt >= MAX_TRIES) {
          throw e;
        }
      }
    }
  }

  async of(repo: Repo, id: string): Promise<RecordAcl | undefined> {
    const record = (await repo.find(id)) as Record<string, unknown> | undefined;
    return record?.[RECORD_ACL_FIELD] as RecordAcl | undefined;
  }

  async resume(): Promise<number> {
    let count = 0;
    const errors: unknown[] = [];
    // A moving record that cannot be read is left out of its page, logged by the repository.
    const onUnreadable = (e: unknown): void => {
      errors.push(e);
    };
    for (const repo of repositories.list()) {
      if (recordTree.descendantsOf(repo.cls).length === 0) {
        continue;
      }
      // Every unfinished move, page after page (`_page`), not the first page alone.
      const where: InternalCondition[] = [
        { path: `${RECORD_ACL_FIELD}.isMoving`, op: 'eq', values: [true] },
      ];
      let pageToken: string | undefined;
      do {
        const token = pageToken;
        const moving = await queryFilters.without('record ACL: unfinished moves', () =>
          this._page(repo, where, token, onUnreadable),
        );
        for (const record of moving.items) {
          const id = String(record['id']);
          try {
            await this._finish(repo, id);
            count++;
          } catch (e) {
            log.error('a move could not be finished; the next resume tries it again', e, {
              record: recordRefs.of(repo, id),
            });
            errors.push(e);
          }
        }
        pageToken = moving.next;
      } while (pageToken !== undefined);
    }
    if (errors.length > 0) {
      log.warn('some moves of record ACLs are not finished', { count, failed: errors.length });
      throw errors.length === 1 ? errors[0] : MultipleError.of(errors);
    }
    return count;
  }

  /** One try of `set`: reads the record and its parent, writes at the revision it read. */
  private async _set(
    repo: Repo,
    id: string,
    input: RecordAclInput,
    fields: Readonly<Record<string, unknown>> | undefined,
  ): Promise<RecordAcl> {
    const { acl: current, revision } = await this._read(repo, id);
    const record = recordRefs.of(repo, id);
    let parent = current?.parent ?? null;
    let lineage = [...(current?.lineage ?? [])];
    let inheritLineage = [...(current?.inheritLineage ?? [])];
    let inherit = current === undefined ? true : this._inherits(current);
    let isMove = false;
    if (input.parent !== undefined) {
      parent = recordRefs.of(input.parent.repo, input.parent.id);
      inherit = input.parent.inherit !== false;
      const above = await this._aclOrOpen(input.parent.repo, input.parent.id);
      if (parent === record || above.lineage.includes(record)) {
        throw new RecordAclCycleError({ record, parent });
      }
      lineage = [...above.lineage, parent];
      inheritLineage = inherit ? [...above.inheritLineage, parent] : [];
      isMove =
        current !== undefined &&
        (current.parent !== parent ||
          this._inherits(current) !== inherit ||
          !this._same(current.lineage, lineage) ||
          !this._same(current.inheritLineage, inheritLineage));
      if (isMove && (current?.isMoving === true || above.isMoving)) {
        throw new RecordAclMoveError({ record, from: current?.parent ?? 'none', to: parent });
      }
    }
    // What the input leaves out stays as it is: a move (`parent` alone) never drops the owner,
    // the grants or the application's fields.
    const acl: RecordAcl = {
      ...(fields ?? this._ownFields(current)),
      owner: input.owner === undefined ? (current?.owner ?? null) : input.owner,
      allowTokens: this._tokens(input.allowTokens ?? current?.allowTokens),
      denyTokens: this._tokens(input.denyTokens ?? current?.denyTokens),
      parent,
      lineage,
      inheritLineage,
      isInheriting: inherit,
      isMoving: isMove || current?.isMoving === true,
      movingSince: isMove ? new Date().toISOString() : (current?.movingSince ?? null),
      rev: (current?.rev ?? 0) + 1,
    };
    await repo.setInternal(id, RECORD_ACL_FIELD, acl, this._at(revision));
    recordParents.forget();
    if (isMove) {
      await this._move(repo, id);
    }
    return acl;
  }

  /**
   * Rewrites the records below a moved record: in the call up to `SECURITY_RECORD_ACL_MOVE_SYNC_MAX`,
   * otherwise in the background (a failure is logged; `resume` finishes it). The background move is
   * deferred work of `@leyyo/core` (`backgroundWork.defer`): an edge call hands it to its
   * `waitUntil`, and the application's stop waits for it (at most a hook's time; what is left is
   * logged, and `resume` finishes it).
   */
  private async _move(repo: Repo, id: string): Promise<void> {
    const max = config.get(RecordAclConfig).moveSyncMax;
    const record = recordRefs.of(repo, id);
    const below = await queryFilters.without('record ACL: records below a moved record', () =>
      // One that cannot be read is logged and fails the move below, after the others.
      this._below(repo, record, max + 1, () => undefined),
    );
    if (below.length <= max) {
      await this._finish(repo, id);
      return;
    }
    log.info('a large subtree moves in the background', { record, max });
    backgroundWork.defer(
      this._finish(repo, id).catch((e: unknown) => {
        log.error('a move stopped; recordAcls.resume finishes it', e, { record });
      }),
    );
  }

  /**
   * Makes the records below a record again from their parents' ACLs, top down, until a pass
   * changes none, then clears its `isMoving`. Idempotent; runs past the query filter (a record
   * below may be one the caller cannot see).
   */
  private async _finish(repo: Repo, id: string): Promise<void> {
    const record = recordRefs.of(repo, id);
    await queryFilters.without('record ACL: records below a moved record', async () => {
      for (let pass = 1; pass <= MAX_PASSES; pass++) {
        if (!(await this._pass(repo, id))) {
          await this._settle(repo, id);
          return;
        }
      }
      log.warn('the records below a moved record kept changing; resume tries again', { record });
    });
  }

  /**
   * One pass over the records below; whether it wrote or met a newer revision. One that cannot be
   * read keeps no other from its new lineage; once nothing else changes, its error is thrown, so
   * the move stays unfinished.
   */
  private async _pass(repo: Repo, id: string): Promise<boolean> {
    const top = (await this._read(repo, id)).acl;
    if (top === undefined) {
      return false;
    }
    const record = recordRefs.of(repo, id);
    const acls = new Map<string, RecordAcl>([[record, top]]);
    const unreadable: unknown[] = [];
    const found = await this._below(repo, record, Number.POSITIVE_INFINITY, (e) => {
      unreadable.push(e);
    });
    const below = found.sort((a, b) => a.acl.lineage.length - b.acl.lineage.length);
    let isChanged = false;
    for (const item of below) {
      const ref = recordRefs.of(item.repo, item.id);
      const parentAcl = item.acl.parent === null ? undefined : acls.get(item.acl.parent);
      if (parentAcl === undefined || item.acl.parent === null) {
        acls.set(ref, item.acl);
        continue;
      }
      const lineage = [...parentAcl.lineage, item.acl.parent];
      const inheritLineage = this._inherits(item.acl)
        ? [...parentAcl.inheritLineage, item.acl.parent]
        : [];
      if (
        this._same(item.acl.lineage, lineage) &&
        this._same(item.acl.inheritLineage, inheritLineage)
      ) {
        acls.set(ref, item.acl);
        continue;
      }
      const acl: RecordAcl = {
        ...item.acl,
        lineage,
        inheritLineage,
        isInheriting: this._inherits(item.acl),
        rev: item.acl.rev + 1,
      };
      isChanged = true;
      try {
        await item.repo.setInternal(item.id, RECORD_ACL_FIELD, acl, this._at(item.revision));
        acls.set(ref, acl);
      } catch (e) {
        if (!(e instanceof RevisionConflictError)) {
          throw e;
        }
        // Another writer was first; the next pass reads it again.
      }
    }
    if (isChanged) {
      recordParents.forget();
    } else if (unreadable.length > 0) {
      throw unreadable[0];
    }
    return isChanged;
  }

  /** Clears `isMoving` of a record once the records below it are made again. */
  private async _settle(repo: Repo, id: string): Promise<void> {
    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      const { acl, revision } = await this._read(repo, id);
      if (acl?.isMoving !== true) {
        return;
      }
      try {
        await repo.setInternal(
          id,
          RECORD_ACL_FIELD,
          { ...acl, isMoving: false, movingSince: null, rev: acl.rev + 1 },
          this._at(revision),
        );
        return;
      } catch (e) {
        if (!(e instanceof RevisionConflictError) || attempt >= MAX_TRIES) {
          throw e;
        }
      }
    }
  }

  /**
   * A page of the live records of a repository that match the conditions on its internal fields,
   * in the order of the ids, and the token of the page after it (`next`; `undefined` at the end).
   * The pages are read by keyset (the page token of the list), never by offset: while a move is
   * finished other calls move, trash and remove records, and the pass itself takes records out of
   * `isMoving`; with an offset each record that leaves the pages read pulls the later ones forward
   * and one of them is passed, which would keep its old lineage, so the allows of its old parents.
   * A page is as long as the list answers (its own most, below `PAGE`), so the token, not the
   * length of a page, says whether more follow. A record that cannot be read is left out and its
   * error given to `onUnreadable`: the caller fails with it at its end.
   */
  private async _page(
    repo: Repo,
    where: InternalCondition[],
    pageToken: string | undefined,
    onUnreadable: (error: unknown) => void,
  ): Promise<{ items: Record<string, unknown>[]; next: string | undefined }> {
    const page = await repo.listInternal(where, {
      limit: PAGE,
      isConsistent: true,
      shouldCount: false,
      onUnreadable,
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    return {
      items: page.items,
      next: page.pagination.more === true ? page.pagination.nextPageToken : undefined,
    };
  }

  /** The records below `record` in every class that may be below the repository's, at most `max`. */
  private async _below(
    repo: Repo,
    record: string,
    max: number,
    onUnreadable: (error: unknown) => void,
  ): Promise<Below[]> {
    const out: Below[] = [];
    for (const cls of recordTree.descendantsOf(repo.cls)) {
      const below = repositories.find(cls);
      if (below === undefined) {
        continue;
      }
      const where: InternalCondition[] = [
        { path: `${RECORD_ACL_FIELD}.lineage`, op: 'includes', values: [record] },
      ];
      let pageToken: string | undefined;
      do {
        const page = await this._page(below, where, pageToken, onUnreadable);
        for (const item of page.items) {
          const acl = item[RECORD_ACL_FIELD] as RecordAcl | undefined;
          const revision = item['_revision'];
          if (acl !== undefined) {
            out.push({
              repo: below,
              id: String(item['id']),
              acl,
              revision: typeof revision === 'number' ? revision : undefined,
            });
          }
        }
        pageToken = page.next;
      } while (pageToken !== undefined && out.length < max);
      if (out.length >= max) {
        break;
      }
    }
    return out.slice(0, max);
  }

  /** Whether the parent's allows come down; read from the lineage for an ACL written before `isInheriting`. */
  private _inherits(acl: RecordAcl): boolean {
    return acl.isInheriting ?? (acl.parent === null || acl.inheritLineage.length > 0);
  }

  /** The application's own fields of an ACL: every field but those of `RecordAcl`. */
  private _ownFields(acl: RecordAcl | undefined): Record<string, unknown> {
    return Object.fromEntries(Object.entries(acl ?? {}).filter(([k]) => !OWN_FIELDS.has(k)));
  }

  private _same(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }

  /** The tokens of an ACL: unique and sorted, so two writes of the same tokens store the same list. */
  private _tokens(tokens: readonly string[] | undefined): string[] {
    return [...new Set(tokens ?? [])].sort();
  }

  /**
   * The ACL of a parent; one without an ACL gets the empty one (open, no parent), written at the
   * revision read. When another writer was first, its ACL is read and used.
   */
  private async _aclOrOpen(repo: Repo, id: string): Promise<RecordAcl> {
    const { acl: current, revision } = await this._read(repo, id);
    if (current !== undefined) {
      return current;
    }
    const acl: RecordAcl = {
      owner: null,
      allowTokens: [],
      denyTokens: [],
      parent: null,
      lineage: [],
      inheritLineage: [],
      isInheriting: true,
      isMoving: false,
      movingSince: null,
      rev: 1,
    };
    try {
      await repo.setInternal(id, RECORD_ACL_FIELD, acl, this._at(revision));
      return acl;
    } catch (e) {
      const written =
        e instanceof RevisionConflictError ? (await this._read(repo, id)).acl : undefined;
      if (written === undefined) {
        throw e;
      }
      return written;
    }
  }

  /** The options of a write at the revision read; none for a record without a revision. */
  private _at(revision: number | undefined): { readonly revision?: number } {
    return revision === undefined ? {} : { revision };
  }

  /**
   * The ACL of a record and the revision it was read at.
   * @throws {RecordNotFoundError} of the repository for a missing record.
   */
  private async _read(repo: Repo, id: string): Promise<ReadAcl> {
    const record = (await repo.get(id)) as Record<string, unknown>;
    const revision = record['_revision'];
    return {
      acl: record[RECORD_ACL_FIELD] as RecordAcl | undefined,
      revision: typeof revision === 'number' ? revision : undefined,
    };
  }
}

/** The record ACLs of the application. */
export const recordAcls: RecordAcls = new RecordAclsImpl();

// `leyyo run security.record-acl-moves`; defined once, when the module loads.
if (tasks.find(TASK) === undefined) {
  tasks.define({
    name: TASK,
    description: 'Finishes the moves of record ACLs whose process stopped',
    run: async () => {
      const count = await recordAcls.resume();
      log.info('record ACL moves finished', { count });
    },
  });
}
