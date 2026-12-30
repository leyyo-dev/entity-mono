import { auditSignal, hub, logger, settings, systemInfo, testResets } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';
import { RecordHoldSettings } from './record-hold.settings.ts';
import { RecordHoldsUnknownError } from './errors/record-holds-unknown.error.ts';
import { repositories } from './repositories.ts';

/**
 * A hold on records, sent down by the central application on `hold.changed` (`docs/hooks.md` of
 * leyyo/common-mono): while it stands, they are not removed for good.
 */
export interface RecordHold {
  /** The id of the hold itself, unique: placing it again changes nothing. */
  readonly id: string;
  /** What it is for (a lawsuit, an audit): a case has any number of holds and ends with one release. */
  readonly case: string;
  /** The entity's FQN. */
  readonly entity: string;
  /** The isolation values, by name; every isolation without it. */
  readonly isolation?: Readonly<Record<string, string>>;
  /** The ids of the records; every record of the entity (of the isolation) without them. */
  readonly ids?: readonly string[];
  /** Why, in a few words; it goes into the log and the audit trail. */
  readonly reason?: string;
  /** Who placed it. */
  readonly by?: string;
}

/** The end of a hold (`hold`), or of every hold of a case. */
export interface RecordHoldRelease {
  readonly hold?: string;
  readonly case?: string;
  readonly reason?: string;
  readonly by?: string;
}

/** A change of the holds on `hold.changed`: one of the two. */
export interface RecordHoldChange {
  readonly placed?: RecordHold;
  readonly released?: RecordHoldRelease;
}

/**
 * The holds on records (a legal hold): what the central application wants kept, for a lawsuit or an
 * audit. A purge of the trash leaves a held record, and `remove` refuses it (`RecordHeldError`). It
 * may still be changed and marked deleted. Every hold counts by itself: releasing one leaves those
 * of the other cases.
 */
export interface RecordHolds {
  /** Whether the service takes holds (`RecordHoldSettings.canHoldFromHub`). */
  readonly isOn: boolean;
  /**
   * Whether a record is held.
   * @throws {RecordHoldsUnknownError} When the service takes holds and has not got them yet.
   */
  isHeld(
    entity: string,
    id: string | number,
    isolation?: Readonly<Record<string, string>>,
  ): boolean;
  /** The holds on an entity, in the order they came. */
  list(entity: string): readonly RecordHold[];
  /**
   * Asks the central application for the holds again, before a job that removes many records.
   * @returns Whether they are known and fresh; always `true` when the service takes none.
   */
  refresh(): Promise<boolean>;
  /** Applies a change as the hub does. Only for tests. */
  $testApply(change: RecordHoldChange): void;
  /** Forgets the holds. Only for tests. */
  $testReset(): void;
}

const log = logger.named(FQN.of('RecordHolds'));

/** A change heard this long before the whole list came is done again on it: the list may be older. */
const REPLAY_MS = 120_000;

/** The list is asked for again only when it is older than this: one round purges many entities. */
const FRESH_MS = 10_000;

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isOptionalText = (v: unknown): boolean => v === undefined || typeof v === 'string';

/** The holds of one entity: by record for those that name ids, and those that hold it whole. */
class EntityHolds {
  readonly all = new Map<string, RecordHold>();
  private readonly _whole = new Map<string, RecordHold>();
  private readonly _byRecord = new Map<string, Map<string, RecordHold>>();

  add(hold: RecordHold): void {
    this.all.set(hold.id, hold);
    if (hold.ids === undefined) {
      this._whole.set(hold.id, hold);
      return;
    }
    for (const id of hold.ids) {
      const holds = this._byRecord.get(id) ?? new Map<string, RecordHold>();
      holds.set(hold.id, hold);
      this._byRecord.set(id, holds);
    }
  }

  remove(hold: RecordHold): void {
    this.all.delete(hold.id);
    this._whole.delete(hold.id);
    for (const id of hold.ids ?? []) {
      const holds = this._byRecord.get(id);
      holds?.delete(hold.id);
      if (holds?.size === 0) {
        this._byRecord.delete(id);
      }
    }
  }

  isHeld(id: string, isolation: Readonly<Record<string, string>> | undefined): boolean {
    const named = this._byRecord.get(id);
    return [...this._whole.values(), ...(named?.values() ?? [])].some((h) =>
      Object.entries(h.isolation ?? {}).every(
        // A question without the isolation is answered for every one: a hold is never overlooked.
        ([name, value]) => isolation?.[name] === undefined || isolation[name] === value,
      ),
    );
  }
}

class RecordHoldsImpl implements RecordHolds {
  private _entities = new Map<string, EntityHolds>();
  private _holds = new Map<string, RecordHold>();
  /** The changes heard lately, done again on a list that comes after them. */
  private _recent: { readonly at: number; readonly change: RecordHoldChange }[] = [];
  /** When the whole list was taken; `undefined` before. */
  private _takenAt: number | undefined;
  private _isStale = false;
  private _refreshing: Promise<boolean> | undefined;

  get isOn(): boolean {
    return settings.get(RecordHoldSettings).canHoldFromHub;
  }

  isHeld(
    entity: string,
    id: string | number,
    isolation?: Readonly<Record<string, string>>,
  ): boolean {
    if (this.isOn && this._takenAt === undefined) {
      throw new RecordHoldsUnknownError({ entity, id });
    }
    return this._entities.get(entity)?.isHeld(String(id), isolation) ?? false;
  }

  list(entity: string): readonly RecordHold[] {
    return [...(this._entities.get(entity)?.all.values() ?? [])];
  }

  refresh(): Promise<boolean> {
    if (!this.isOn) {
      return Promise.resolve(true);
    }
    if (
      !this._isStale &&
      this._takenAt !== undefined &&
      Math.abs(Date.now() - this._takenAt) < FRESH_MS
    ) {
      return Promise.resolve(true);
    }
    this._refreshing ??= hub.refresh('hold').finally(() => {
      this._refreshing = undefined;
    });
    return this._refreshing;
  }

  /** Applies a change of the hub on this pod. */
  apply(data: unknown): void {
    const change = this._changeOf(data);
    if (change === undefined) {
      // What it meant to hold may be deleted: the list is asked for again before the next purge.
      this._isStale = true;
      log.error('a hold of the hub with a wrong shape is skipped', undefined, {
        hint: 'What it meant to hold is not held until the whole list is taken again.',
        fix: 'Send { placed: { id, case, entity, isolation?, ids? } } or { released: { hold } } or { released: { case } }.',
      });
      return;
    }
    const now = Date.now();
    this._recent = [...this._recent.filter((r) => now - r.at < REPLAY_MS), { at: now, change }];
    const holds = this._do(change);
    log.info(change.placed === undefined ? 'holds are released' : 'a hold is placed', {
      holds: holds.length,
      entities: [...new Set(holds.map((h) => h.entity))],
      case: change.placed?.case ?? change.released?.case ?? holds[0]?.case,
    });
  }

  /**
   * Takes the whole list, in place of what is held: a release missed while the pod was cut off
   * holds nothing back for ever. The changes heard lately are done again on it.
   */
  applyAll(answer: unknown): void {
    const holds = (answer as { holds?: unknown } | null | undefined)?.holds;
    const read = Array.isArray(holds) ? holds.map((h) => this._holdOf(h)) : [undefined];
    if (read.includes(undefined)) {
      // One that cannot be read holds something nobody knows of: the list is not taken at all.
      log.error('the holds of the hub have a wrong shape; the list is not taken', undefined, {
        hint: 'Until a whole list is taken, nothing is removed for good.',
        fix: 'Answer { holds: [{ id, case, entity, isolation?, ids? }] } on hold.list.',
      });
      throw new RecordHoldsUnknownError({ entity: '*', id: '*' });
    }
    this._entities = new Map();
    this._holds = new Map();
    for (const hold of read as RecordHold[]) {
      this._do({ placed: hold });
    }
    const now = Date.now();
    for (const { at, change } of this._recent) {
      if (now - at < REPLAY_MS) {
        this._do(change);
      }
    }
    this._takenAt = now;
    this._isStale = false;
    log.debug('the holds of the hub are taken', { count: this._holds.size });
  }

  /** Tells the audit trail of a change, on one pod of the service. */
  audit(data: unknown): void {
    const change = this._changeOf(data);
    if (change === undefined || !auditSignal.isOn) {
      return;
    }
    const { placed, released } = change;
    if (placed !== undefined) {
      // The service of the entity tells it; the others only keep the hold.
      if (repositories.findByFqn(placed.entity) !== undefined) {
        auditSignal.report({
          action: 'record.hold',
          kind: 'hold',
          target: placed.case,
          records: (placed.ids ?? ['*']).map((id) => ({ entity: placed.entity, id })),
          ...(placed.by === undefined ? {} : { user: placed.by }),
          ...(placed.reason === undefined ? {} : { reason: placed.reason }),
        });
      }
      return;
    }
    const target = released?.case ?? released?.hold;
    auditSignal.report({
      action: 'record.release',
      kind: 'hold',
      ...(target === undefined ? {} : { target }),
      ...(released?.by === undefined ? {} : { user: released.by }),
      ...(released?.reason === undefined ? {} : { reason: released.reason }),
    });
  }

  $testApply(change: RecordHoldChange): void {
    this.apply(change);
  }

  $testReset(): void {
    this._entities = new Map();
    this._holds = new Map();
    this._recent = [];
    this._takenAt = undefined;
    this._isStale = false;
    this._refreshing = undefined;
  }

  /** Does a change; answers the holds it placed or released. */
  private _do(change: RecordHoldChange): readonly RecordHold[] {
    const { placed, released } = change;
    if (placed !== undefined) {
      this._drop(this._holds.get(placed.id));
      this._holds.set(placed.id, placed);
      const entity = this._entities.get(placed.entity) ?? new EntityHolds();
      entity.add(placed);
      this._entities.set(placed.entity, entity);
      return [placed];
    }
    const gone = [...this._holds.values()].filter(
      (h) => h.id === released?.hold || h.case === released?.case,
    );
    for (const hold of gone) {
      this._drop(hold);
    }
    return gone;
  }

  private _drop(hold: RecordHold | undefined): void {
    if (hold !== undefined) {
      this._holds.delete(hold.id);
      this._entities.get(hold.entity)?.remove(hold);
    }
  }

  /** The change, when it has the shape of one; `undefined` otherwise (it comes from outside). */
  private _changeOf(data: unknown): RecordHoldChange | undefined {
    if (typeof data !== 'object' || data === null) {
      return undefined;
    }
    const { placed, released } = data as { placed?: unknown; released?: unknown };
    if (placed !== undefined) {
      const hold = released === undefined ? this._holdOf(placed) : undefined;
      return hold === undefined ? undefined : { placed: hold };
    }
    if (typeof released !== 'object' || released === null) {
      return undefined;
    }
    const value = released as Readonly<Record<string, unknown>>;
    // Exactly one of the two: a release that names both could be meant for either.
    return isText(value['hold']) !== isText(value['case']) &&
      ['hold', 'case', 'reason', 'by'].every((f) => isOptionalText(value[f]))
      ? { released: value }
      : undefined;
  }

  private _holdOf(data: unknown): RecordHold | undefined {
    if (typeof data !== 'object' || data === null) {
      return undefined;
    }
    const value = data as Readonly<Record<string, unknown>>;
    const { isolation, ids } = value;
    return isText(value['id']) &&
      isText(value['case']) &&
      isText(value['entity']) &&
      isOptionalText(value['reason']) &&
      isOptionalText(value['by']) &&
      (isolation === undefined ||
        (typeof isolation === 'object' &&
          isolation !== null &&
          Object.values(isolation).every(isText))) &&
      // An empty list holds nothing: a mistake of the sender, never "every record".
      (ids === undefined || (Array.isArray(ids) && ids.length > 0 && ids.every(isText)))
      ? (value as unknown as RecordHold)
      : undefined;
  }
}

const recordHoldsImpl = new RecordHoldsImpl();

/** The holds on records: `recordHolds.isHeld('velo.sales.Order', id, { tenant })`. */
export const recordHolds: RecordHolds = recordHoldsImpl;

const isOn = (): boolean => recordHoldsImpl.isOn;

// Every pod keeps the holds; one pod of the service tells the audit trail of a change.
hub.area({
  name: 'hold',
  resync: {
    channel: 'hold.list',
    isOn,
    request: () => ({
      ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
    }),
    apply: (answer) => {
      recordHoldsImpl.applyAll(answer);
    },
  },
  channels: [
    {
      channel: 'hold.changed',
      mode: 'broadcast',
      isOn,
      apply: (data) => {
        recordHoldsImpl.apply(data);
      },
    },
    {
      channel: 'hold.changed',
      mode: 'shared',
      isOn,
      apply: (data) => {
        recordHoldsImpl.audit(data);
      },
    },
  ],
});

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.record-holds', () => {
  recordHolds.$testReset();
});
