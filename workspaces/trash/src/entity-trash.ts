import { backgroundWork, logger, settings } from '@leyyo/core';
import {
  entityLoops,
  repositories,
  TrashSettings,
  WorkerStoppedError,
  type EntityLoop,
  type SearchTombstones,
} from '@leyyo/entity';
import { FQN } from './leyyo/namespace.ts';
import { SearchTombstoneSettings } from './search-tombstone.settings.ts';

const DAY_MS = 86_400_000;

/** What `EntityTrash` looks after. */
export interface EntityTrashOptions {
  /**
   * Whether it removes the expired trash of every repository (`repo.purgeTrash`); on by default.
   * Off for a service that leaves it to its `EntityWorker`, or that only purges tombstones.
   */
  readonly purgesRecords?: boolean;
  /**
   * The keepers of search tombstones to purge by age: the hooks of `searchIndexHook`, or hooks of
   * the application with `purgeTombstones`. None by default.
   */
  readonly tombstones?: readonly SearchTombstones[];
}

/** What one round of `EntityTrash` removed. */
export interface EntityTrashRound {
  /** The records marked deleted that waited their time and went. */
  readonly records: number;
  /** The search tombstones that went. */
  readonly tombstones: number;
}

const log = logger.named(FQN.of('EntityTrash'));

/**
 * The purge of the entities as a loop of its own (entity-24): at the start and every
 * `TrashSettings.intervalMs` (a minute) it removes for good the records marked deleted that
 * waited `TrashSettings.retentionMs` (5 minutes; `repo.purgeTrash` of every repository, as `EntityWorker` does; a second loop or pod finds
 * nothing to do) and deletes the search tombstones older than
 * `SearchTombstoneSettings.retentionDays`, of every entity, with or without a trash.
 *
 * ```ts
 * const search = searchIndexHook(searches.get('main'));
 * entities.hook(search);
 * entityLoops.add(new EntityWorker({ purgesTrash: false }));
 * entityLoops.add(new EntityTrash({ tombstones: [search] }));
 * // without a loop of its own, at a platform cron: await trash.tick(deadline)
 * ```
 */
export class EntityTrash implements EntityLoop {
  private readonly _options: EntityTrashOptions;
  private _isStarted = false;
  private _looping: Promise<void> | undefined;
  private _wake: (() => void) | undefined;
  /** When the last round of a tick began (`Date.now()`); a tick works again after the interval. */
  private _tickedAt: number | undefined;
  /** Aborted by `stop`, so a round ends between two records or pages; a new one after it. */
  private _stopper = new AbortController();

  /** Takes what it looks after. */
  constructor(options: EntityTrashOptions = {}) {
    this._options = options;
  }

  /**
   * Starts the rounds; they run until `stop`. Under `isolateBackgroundWorkHost`
   * (`entityLoops.isTickOnly`) it starts no loop: the rounds run only at `tick`.
   */
  start(): void {
    if (this._isStarted) {
      return;
    }
    this._isStarted = true;
    // On an edge or function host nothing runs between two calls: the rounds come at `tick`.
    if (entityLoops.isTickOnly) {
      return;
    }
    // Observed at once: a loop that ends with an error never becomes an unhandled rejection.
    this._looping = this._loop().catch((e: unknown) => {
      log.error('the trash loop stopped with an error', e);
    });
  }

  /**
   * One round now: the expired trash of every repository, then the old tombstones of every
   * keeper. A keeper that fails is logged and the others still run. No repository or keeper is
   * started after `deadline`, and the one running then ends between two records or pages: the
   * rest waits for the next round.
   */
  async purge(deadline?: Date): Promise<EntityTrashRound> {
    const isLate = (): boolean => deadline !== undefined && Date.now() >= deadline.getTime();
    const stop = this._stopper.signal;
    const signal =
      deadline === undefined
        ? stop
        : AbortSignal.any([
            stop,
            AbortSignal.timeout(Math.max(0, deadline.getTime() - Date.now())),
          ]);
    let records = 0;
    if (this._options.purgesRecords ?? true) {
      for (const repo of repositories.list()) {
        if (isLate() || signal.aborted) {
          break;
        }
        const progress = { count: 0 };
        let purged: number;
        try {
          purged = await repo.purgeTrash(undefined, { signal, progress });
        } catch (e) {
          // `stop` ends the round with its error, as before; the deadline only ends the purge.
          if (!(e instanceof WorkerStoppedError) || stop.aborted) {
            throw e;
          }
          purged = progress.count;
        }
        if (purged > 0) {
          log.info('expired trash removed', { entity: repo.definition.fqn, count: purged });
        }
        records += purged;
      }
    }
    let tombstones = 0;
    const days = settings.get(SearchTombstoneSettings).retentionDays;
    const before = new Date(Date.now() - Math.max(0, days) * DAY_MS);
    for (const keeper of this._options.tombstones ?? []) {
      if (isLate() || signal.aborted) {
        break;
      }
      try {
        tombstones += await keeper.purgeTombstones(before, { signal });
      } catch (e) {
        log.warn('the purge of search tombstones failed', e instanceof Error ? e : undefined);
      }
    }
    if (tombstones > 0) {
      log.info('old search tombstones removed', { count: tombstones });
    }
    return { records, tombstones };
  }

  /**
   * A round when `TrashSettings.intervalMs` passed since the last tick that ran one, without a
   * loop of its own; for a platform cron (`entityLoops.tick`). Does nothing while the loop runs
   * (`start` on Node.js; under `isolateBackgroundWorkHost` a started trash has none and works
   * here) or once `deadline` passed.
   */
  async tick(deadline?: Date): Promise<EntityTrashRound> {
    const none = { records: 0, tombstones: 0 };
    if (this._looping !== undefined) {
      return none;
    }
    const now = Date.now();
    const intervalMs = settings.get(TrashSettings).intervalMs;
    const isLate = deadline !== undefined && now >= deadline.getTime();
    if (isLate || (this._tickedAt !== undefined && now - this._tickedAt < intervalMs)) {
      return none;
    }
    this._tickedAt = now;
    return this.purge(deadline);
  }

  /** Ends the running round between two records or pages; the rest waits for the next start. */
  async stop(): Promise<void> {
    this._isStarted = false;
    this._stopper.abort();
    this._wake?.();
    await this._looping;
    this._looping = undefined;
    this._stopper = new AbortController();
  }

  /** A round, then a wait of `TrashSettings.intervalMs`, until `stop`; a failed round is logged. */
  private async _loop(): Promise<void> {
    while (this._isRunning()) {
      try {
        await this.purge();
      } catch (e) {
        if (e instanceof WorkerStoppedError) {
          return;
        }
        log.warn('a round of the trash failed', e instanceof Error ? e : undefined);
      }
      if (!this._isRunning()) {
        return;
      }
      // On the timers of `backgroundWork`: unref'd on Node.js, due at the next tick on an isolate.
      await new Promise<void>((resolve) => {
        const stopWait = backgroundWork.retryLater(
          FQN.of('EntityTrash.wait'),
          settings.get(TrashSettings).intervalMs,
          resolve,
        );
        this._wake = () => {
          stopWait();
          resolve();
        };
      });
      this._wake = undefined;
    }
  }

  /** Read through a method, so a `stop` during a round is seen after it. */
  private _isRunning(): boolean {
    return this._isStarted;
  }
}
