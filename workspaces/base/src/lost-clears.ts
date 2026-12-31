import { AsyncLocalStorage } from 'node:async_hooks';
import {
  backgroundWork,
  Injectable,
  logger,
  OnShutdown,
  settings,
  testResets,
  type StopWork,
} from '@leyyo/core';
import { CacheHost } from '@leyyo/cache';
import { EntityCacheSettings } from './entity-cache.settings.ts';
import { FQN } from './leyyo/namespace.ts';

/** The least and the longest wait between two tries nobody asked for. */
const MIN_WAIT_MS = 100;
const MAX_WAIT_MS = 5000;

/** What a repository keeps of the clears an unavailable cache refused. */
export interface LostClearSource {
  /** The FQN of the entity. */
  readonly entity: string;
  /** How many clears wait. */
  readonly waiting: number;
  /** Does them again until the cache fails; never rejects. */
  replay(): Promise<void>;
}

/**
 * The repositories with clears an unavailable cache refused. They are tried again on their own
 * while one waits, not only at the next cache call of the repository: a process that wrote during
 * the outage and is idle after it would leave its old copy to every other process.
 * @internal
 */
export interface LostClears {
  /** Tries the clears of the source again until none waits. */
  add(source: LostClearSource): void;
  /** Tries once more, as the cache is about to close; what is left is logged. */
  close(): Promise<void>;
  /** Forgets the sources. Only for tests. */
  $testReset(): void;
}

const log = logger.named(FQN.of('LostClears'));

/** Runs outside every call: a try never joins the transaction or the tenant of one. */
const detached = AsyncLocalStorage.snapshot();

class LostClearsImpl implements LostClears {
  private _sources = new Set<LostClearSource>();
  private _stop: StopWork | undefined;
  /** How many tries in a row did nothing, for the wait before the next one. */
  private _failures = 0;

  add(source: LostClearSource): void {
    this._sources.add(source);
    this._plan();
  }

  async close(): Promise<void> {
    this._stop?.();
    this._stop = undefined;
    await this._run();
    for (const { entity, waiting } of this._sources) {
      log.warn(
        'cache clears are lost, as the cache is unavailable at the shutdown; those records leave the cache with their TTL',
        { entity, waiting },
      );
    }
    this._sources.clear();
  }

  $testReset(): void {
    this._stop?.();
    this._stop = undefined;
    this._sources = new Set();
    this._failures = 0;
  }

  private _plan(): void {
    const least = Math.max(MIN_WAIT_MS, settings.get(EntityCacheSettings).replayIntervalMs);
    const wait = Math.min(least * 2 ** Math.min(this._failures, 10), Math.max(least, MAX_WAIT_MS));
    this._stop ??= detached(() =>
      backgroundWork.retryLater(
        'leyyo.entity.LostClears.replay',
        // Spread, so the pods of a service don't ask a cache that just came back all at once.
        wait * (0.5 + Math.random() / 2),
        async () => {
          this._stop = undefined;
          await this._run();
          if (this._sources.size > 0) {
            this._plan();
          }
        },
        { isPending: true },
      ),
    );
  }

  private async _run(): Promise<void> {
    const sources = this._sources;
    const count = (): number => [...sources].reduce((sum, s) => sum + s.waiting, 0);
    const before = count();
    await Promise.all([...sources].map((s) => s.replay()));
    this._failures = count() < before ? 0 : this._failures + 1;
    for (const source of [...sources]) {
      if (source.waiting === 0) {
        sources.delete(source);
      }
    }
  }
}

/**
 * The repositories with clears an unavailable cache refused.
 * @internal
 */
export const lostClears: LostClears = new LostClearsImpl();

/**
 * Does the cache clears an outage lost once more before the cache connections close. Joins the
 * application when the package is imported. Never call it yourself.
 */
@Injectable()
export class LostClearHost {
  /** Does the clears that still wait. */
  @OnShutdown({ before: [CacheHost] })
  async close(): Promise<void> {
    await lostClears.close();
  }
}

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.lost-clears', () => {
  lostClears.$testReset();
});
