import { AsyncLocalStorage } from 'node:async_hooks';
import {
  asl,
  backgroundWork,
  Injectable,
  isolateBackgroundWorkHost,
  logger,
  OnDrain,
  OnShutdown,
  testResets,
  type AnyClass,
  type StopWork,
} from '@leyyo/core';
import type { SysUser } from '@leyyo/entity-types';
import { RecordStoreHost } from '@leyyo/record';
import type { EntityReadKind } from './entity-read-kind.ts';
import { FQN } from './leyyo/namespace.ts';
import { readMetrics } from './read-metrics.ts';

/** How long a read waits for others before they are written together. */
const FLUSH_MS = 1_000;
/** The wait before the next try after a write that failed. */
const RETRY_MS = 5_000;
/** So many waiting reads of an entity are written at once. */
const FLUSH_READS = 500;
/** The reads and record ids one event holds at most, so it stays below a broker's message size. */
const EVENT_SIZE = 5_000;
/** The reads an entity keeps while its store cannot be written; the oldest go first. */
const MAX_WAITING = 10_000;

/**
 * One read of an entity: who, when, from where and which records. Never a value: not of a record,
 * and of a filter only the names of its fields, as a value looked for (an email) may be personal.
 */
export interface EntityRead {
  readonly kind: EntityReadKind;
  /** The ids of the records shown, in their order; empty for a report and for an empty page. */
  readonly ids: readonly string[];
  /** The fields a list or a report was filtered, sorted, grouped or summed by, sorted. */
  readonly fields?: readonly string[];
  /** Whether a list had a search text. */
  readonly hasSearch?: boolean;
  /**
   * When, in UTC.
   * @see ISO 8601
   */
  readonly at: string;
  /** Who, `{ user, client, actor, kind, source }` of the call; `source` names the route. */
  readonly by: SysUser;
  /** The address the call came from (`entityContext.use({ address })`): personal data. */
  readonly address?: string;
  /**
   * The permission the call used (`entityContext.use({ permission })`); of a `raw` read
   * `<entity FQN>:raw`.
   */
  readonly permission?: string;
  /** The isolation values the read ran in; missing for a global entity and an `across` read. */
  readonly isolation?: Readonly<Record<string, string>>;
  /** Whether the read crossed the isolation (`repo.across()`). */
  readonly isAcross?: boolean;
  readonly correlationId?: string;
}

/** The data of a `{entity}.records-read` event: reads of one entity, oldest first. */
export interface EntityReadsData {
  readonly entity: string;
  readonly reads: readonly EntityRead[];
  /**
   * How many reads this process dropped unwritten before these ones, since its last event of the
   * entity; missing for none. A process that was killed cannot tell what it still held.
   */
  readonly lost?: number;
}

/**
 * How the reads of one entity are doing in this process, since it started: counts only, never an
 * id, a user or a filter. What a killed process held is in no count of `lost`: nobody saw it go.
 */
export interface EntityReadHealth {
  /** The FQN of the entity. */
  readonly entity: string;
  /** The reads kept in the process until they are written, the ones being written included. */
  readonly waiting: number;
  /** How long the oldest of them waits; missing when none does. */
  readonly oldestAgeMs?: number;
  /** The writes that failed; each is tried again. */
  readonly failedWrites: number;
  /** The reads dropped unwritten: too many waited, or the process stopped while no store took them. */
  readonly lost: number;
  /** Whether the last write failed, and none worked since. */
  readonly isFailing: boolean;
}

/** Which entities a reader of reads leaves out (`entities.hook({ reads })`). */
export interface EntityReadNeed {
  /** The entity classes whose reads are not written, for a need of every entity. */
  readonly except?: readonly AnyClass[];
}

/** Writes the reads of one entity as one event; `lost` were dropped before them. */
export type EntityReadsWriter = (reads: readonly EntityRead[], lost: number) => Promise<void>;

/**
 * The reads that wait to be written, for the repositories: they are kept in the process and written
 * together, so a read never waits for them.
 * @internal
 */
export interface EntityReads {
  /** Whether the code runs inside `entities.withoutReads`. */
  readonly isOff: boolean;
  /** Keeps a read for the next write; `writer` writes those of one repository. */
  add(writer: EntityReadsWriter, entity: string, read: EntityRead): void;
  /** Runs `work`; the reads inside it are not kept. */
  without<T>(work: () => Promise<T>): Promise<T>;
  /** Writes everything that waits; a failure is logged and tried again, never thrown. */
  flush(): Promise<void>;
  /** Writes everything that waits for the last time; what no store takes is counted as lost. */
  close(): Promise<void>;
  /** How the reads of each entity read so far are doing, by entity. */
  health(): readonly EntityReadHealth[];
  /** Who is told when a write fails, reads are lost, or a write works again. */
  onHealth(listener: (health: EntityReadHealth) => void): void;
  /** Forgets what waits. Only for tests. */
  $testReset(): void;
}

interface Waiting {
  readonly entity: string;
  reads: EntityRead[];
  /** The reads dropped before these, which no event has told yet. */
  lost: number;
}

/** What is counted per entity: several repositories may read one. */
interface Counts {
  waiting: number;
  failedWrites: number;
  lost: number;
  isFailing: boolean;
  /** The lost reads that were logged; the rest is told once per try. */
  toldLost: number;
}

const log = logger.named(FQN.of('EntityReads'));

/** Runs outside every call: a write of reads never joins the transaction or the tenant of one. */
const detached = AsyncLocalStorage.snapshot();

class EntityReadsImpl implements EntityReads {
  private readonly _off = new AsyncLocalStorage<true>();
  private _waiting = new Map<EntityReadsWriter, Waiting>();
  /** What a running write took; a part leaves it once written. */
  private _taken = new Map<EntityReadsWriter, Waiting>();
  private readonly _counts = new Map<string, Counts>();
  private _listener: ((health: EntityReadHealth) => void) | undefined;
  private _stop: StopWork | undefined;
  private _running: Promise<void> | undefined;
  /** Whether the last round failed: the next one waits for its time, however many reads come. */
  private _isBackingOff = false;

  get isOff(): boolean {
    return this._off.getStore() === true;
  }

  add(writer: EntityReadsWriter, entity: string, read: EntityRead): void {
    let waiting = this._waiting.get(writer);
    if (waiting === undefined) {
      waiting = { entity, reads: [], lost: 0 };
      this._waiting.set(writer, waiting);
    }
    waiting.reads.push(read);
    const counts = this._countsOf(entity);
    counts.waiting++;
    this._cap(waiting);
    if (counts.lost > 0 && counts.toldLost === 0) {
      // The first loss is told at once, the later ones with the next try: never one log per read.
      this._tellLost(entity, counts);
    }
    if (backgroundWork.host === isolateBackgroundWorkHost) {
      // Nothing runs between two calls there: the platform keeps the write of this call going.
      backgroundWork.defer(this.flush());
    } else if (
      waiting.reads.length >= FLUSH_READS &&
      this._running === undefined &&
      !this._isBackingOff
    ) {
      backgroundWork.defer(this.flush());
    } else {
      this._plan(FLUSH_MS);
    }
  }

  without<T>(work: () => Promise<T>): Promise<T> {
    return this._off.run(true, work);
  }

  async flush(): Promise<void> {
    // A write that runs may have taken only a part of what waits now.
    while (this._running !== undefined) {
      await this._running;
    }
    if (this._waiting.size === 0) {
      return;
    }
    this._stop?.();
    this._stop = undefined;
    this._running = detached(() => this._write()).finally(() => {
      this._running = undefined;
    });
    await this._running;
  }

  async close(): Promise<void> {
    await this.flush();
    this._stop?.();
    this._stop = undefined;
    const left = this._waiting;
    this._waiting = new Map();
    for (const { entity, reads } of left.values()) {
      const counts = this._countsOf(entity);
      this._drop(entity, counts, reads.length);
      this._tellLost(entity, counts);
      this._measure(entity);
    }
  }

  health(): readonly EntityReadHealth[] {
    return [...this._counts.keys()].sort().map((entity) => this._healthOf(entity));
  }

  onHealth(listener: (health: EntityReadHealth) => void): void {
    this._listener = listener;
  }

  $testReset(): void {
    this._stop?.();
    this._stop = undefined;
    this._waiting = new Map();
    this._taken = new Map();
    this._isBackingOff = false;
    this._counts.clear();
  }

  private _plan(delayMs: number): void {
    this._stop ??= detached(() =>
      backgroundWork.retryLater(
        'leyyo.entity.EntityReads.flush',
        delayMs,
        () => {
          this._stop = undefined;
          return this.flush();
        },
        { isPending: true },
      ),
    );
  }

  private async _write(): Promise<void> {
    const taken = this._waiting;
    this._waiting = new Map();
    this._taken = taken;
    let hasFailed = false;
    for (const [writer, own] of taken) {
      const { entity } = own;
      const counts = this._countsOf(entity);
      this._measure(entity);
      try {
        for (const part of this._parts(own.reads)) {
          await writer(part, own.lost);
          own.reads = own.reads.slice(part.length);
          own.lost = 0;
          counts.waiting -= part.length;
        }
        taken.delete(writer);
        if (counts.isFailing) {
          counts.isFailing = false;
          this._tell(entity);
        }
      } catch (e) {
        hasFailed = true;
        const left = own.reads;
        counts.failedWrites++;
        counts.isFailing = true;
        readMetrics.failed(entity, 1);
        log.error('the reads of an entity could not be written; they are tried again', e, {
          entity,
          reads: left.length,
        });
        const since = this._waiting.get(writer);
        const waiting: Waiting = {
          entity,
          reads: [...left, ...(since?.reads ?? [])],
          lost: own.lost + (since?.lost ?? 0),
        };
        taken.delete(writer);
        this._waiting.set(writer, waiting);
        this._cap(waiting);
        this._tell(entity);
      }
      if (counts.lost > counts.toldLost) {
        this._tellLost(entity, counts);
      }
      this._measure(entity);
    }
    this._isBackingOff = hasFailed;
    if (hasFailed) {
      this._plan(RETRY_MS);
    }
  }

  /** The reads in parts of `EVENT_SIZE`; a read is never split. */
  private _parts(reads: readonly EntityRead[]): EntityRead[][] {
    const parts: EntityRead[][] = [];
    let part: EntityRead[] = [];
    let size = 0;
    for (const read of reads) {
      const own = 1 + read.ids.length;
      if (part.length > 0 && size + own > EVENT_SIZE) {
        parts.push(part);
        part = [];
        size = 0;
      }
      part.push(read);
      size += own;
    }
    return part.length === 0 ? parts : [...parts, part];
  }

  /** Drops the oldest reads past the limit. */
  private _cap(waiting: Waiting): void {
    const over = waiting.reads.length - MAX_WAITING;
    if (over > 0) {
      waiting.reads.splice(0, over);
      waiting.lost += over;
      this._drop(waiting.entity, this._countsOf(waiting.entity), over);
    }
  }

  private _drop(entity: string, counts: Counts, count: number): void {
    counts.waiting -= count;
    counts.lost += count;
    readMetrics.lost(entity, count);
  }

  private _tellLost(entity: string, counts: Counts): void {
    log.error('reads of an entity are lost: no store took them in time', undefined, {
      entity,
      lost: counts.lost - counts.toldLost,
      lostSinceStart: counts.lost,
    });
    counts.toldLost = counts.lost;
    this._tell(entity);
  }

  /** Tells the listener, outside the call that read: a hook never runs in its tenant. */
  private _tell(entity: string): void {
    detached(() => this._listener?.(this._healthOf(entity)));
  }

  private _measure(entity: string): void {
    const { waiting, oldestAgeMs } = this._healthOf(entity);
    readMetrics.waiting(entity, waiting, (oldestAgeMs ?? 0) / 1000);
  }

  private _countsOf(entity: string): Counts {
    let counts = this._counts.get(entity);
    if (counts === undefined) {
      counts = { waiting: 0, failedWrites: 0, lost: 0, isFailing: false, toldLost: 0 };
      this._counts.set(entity, counts);
      // The series exist from the first read on, so a rate of them sees the first failure.
      readMetrics.failed(entity, 0);
      readMetrics.lost(entity, 0);
    }
    return counts;
  }

  private _healthOf(entity: string): EntityReadHealth {
    const { waiting, failedWrites, lost, isFailing } = this._countsOf(entity);
    let oldest: number | undefined;
    for (const kept of [...this._taken.values(), ...this._waiting.values()]) {
      const first = kept.entity === entity ? kept.reads[0] : undefined;
      if (first !== undefined) {
        oldest = Math.min(oldest ?? Infinity, Date.parse(first.at));
      }
    }
    return {
      entity,
      waiting,
      ...(oldest === undefined ? {} : { oldestAgeMs: Math.max(0, Date.now() - oldest) }),
      failedWrites,
      lost,
      isFailing,
    };
  }
}

/**
 * The reads that wait to be written.
 * @internal
 */
export const entityReads: EntityReads = new EntityReadsImpl();

/** The correlation id of the running call, as a read holds it. */
export const readCorrelation = (): { correlationId?: string } => {
  const { correlationId } = asl;
  return correlationId === undefined ? {} : { correlationId };
};

/**
 * Writes the reads that still wait when the application drains, and those of the last calls before
 * the record stores close. Joins the application when the package is imported. Never call it
 * yourself.
 */
@Injectable()
export class EntityReadHost {
  /** Writes the reads of the calls so far. */
  @OnDrain()
  async drain(): Promise<void> {
    await entityReads.flush();
  }

  /** Writes the reads of the calls the drain waited for; what no store takes is lost, and told. */
  @OnShutdown({ before: [RecordStoreHost] })
  async close(): Promise<void> {
    await entityReads.close();
  }
}

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.reads', () => {
  entityReads.$testReset();
});
