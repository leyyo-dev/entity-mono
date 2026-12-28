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
}

/** Which entities a reader of reads leaves out (`entities.hook({ reads })`). */
export interface EntityReadNeed {
  /** The entity classes whose reads are not written, for a need of every entity. */
  readonly except?: readonly AnyClass[];
}

/** Writes the reads of one entity as one event. */
export type EntityReadsWriter = (reads: readonly EntityRead[]) => Promise<void>;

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
  /** Forgets what waits. Only for tests. */
  $testReset(): void;
}

interface Waiting {
  readonly entity: string;
  reads: EntityRead[];
}

const log = logger.named(FQN.of('EntityReads'));

/** Runs outside every call: a write of reads never joins the transaction or the tenant of one. */
const detached = AsyncLocalStorage.snapshot();

class EntityReadsImpl implements EntityReads {
  private readonly _off = new AsyncLocalStorage<true>();
  private _waiting = new Map<EntityReadsWriter, Waiting>();
  private _stop: StopWork | undefined;
  private _running: Promise<void> | undefined;

  get isOff(): boolean {
    return this._off.getStore() === true;
  }

  add(writer: EntityReadsWriter, entity: string, read: EntityRead): void {
    let waiting = this._waiting.get(writer);
    if (waiting === undefined) {
      waiting = { entity, reads: [] };
      this._waiting.set(writer, waiting);
    }
    waiting.reads.push(read);
    this._cap(waiting);
    if (backgroundWork.host === isolateBackgroundWorkHost) {
      // Nothing runs between two calls there: the platform keeps the write of this call going.
      backgroundWork.defer(this.flush());
    } else if (waiting.reads.length >= FLUSH_READS && this._running === undefined) {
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

  $testReset(): void {
    this._stop?.();
    this._stop = undefined;
    this._waiting = new Map();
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
    let hasFailed = false;
    for (const [writer, { entity, reads }] of taken) {
      let written = 0;
      try {
        for (const part of this._parts(reads)) {
          await writer(part);
          written += part.length;
        }
      } catch (e) {
        hasFailed = true;
        const left = reads.slice(written);
        log.error('the reads of an entity could not be written; they are tried again', e, {
          entity,
          reads: left.length,
        });
        const since = this._waiting.get(writer);
        const waiting: Waiting = { entity, reads: [...left, ...(since?.reads ?? [])] };
        this._cap(waiting);
        this._waiting.set(writer, waiting);
      }
    }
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

  private _cap(waiting: Waiting): void {
    const over = waiting.reads.length - MAX_WAITING;
    if (over > 0) {
      waiting.reads = waiting.reads.slice(over);
      log.error(
        'reads of an entity are lost: too many wait for a store that takes none',
        undefined,
        {
          entity: waiting.entity,
          lost: over,
        },
      );
    }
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

  /** Writes the reads of the calls the drain waited for. */
  @OnShutdown({ before: [RecordStoreHost] })
  async close(): Promise<void> {
    await entityReads.flush();
  }
}

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.reads', () => {
  entityReads.$testReset();
});
