import {
  backgroundWork,
  type HookCall,
  Injectable,
  isolateBackgroundWorkHost,
  logger,
  OnBootstrap,
  OnDrain,
  OnServe,
  OnShutdown,
  scheduledRounds,
  testResets,
  timeLimits,
} from '@leyyo/core';
import { RecordStoreHost } from '@leyyo/record';
import { FQN } from './leyyo/namespace.ts';

/** The name of the round of the entity loops in `scheduledRounds` of `@leyyo/core`. */
const ROUND = 'leyyo.entity.loops';
const DEFAULT_STOP_MS = 10_000;

/**
 * A loop of the package the lifecycle can start and stop: `EntityWorker`,
 * `EntitySearchFeeder`, `EntityLookupListener`, or one of the application with the same shape.
 */
export interface EntityLoop {
  /**
   * Starts the loop; it runs until `stop`. Under `isolateBackgroundWorkHost` of `@leyyo/core`
   * (`entityLoops.isTickOnly`) it starts no round of its own and plans no wait: its work comes
   * only through `tick`.
   */
  start(): void | Promise<void>;
  /** Stops the loop and waits for its running round. */
  stop(): Promise<void>;
  /**
   * Does the work of one tick of a platform cron and resolves when it is done, without a loop of
   * its own: the round `leyyo.entity.loops` of `scheduledRounds` calls it (`entityLoops.tick`). It
   * starts no work after `deadline` (when the platform ends the invocation; none when unknown). A
   * loop that runs its own loop (started on Node.js) does nothing here; under
   * `isolateBackgroundWorkHost` the tick is the only place its work runs. A loop with no work of
   * its own between events (a listener of the hub) resolves at once.
   */
  tick(deadline: Date | undefined): Promise<unknown>;
}

/**
 * The loops the lifecycle starts once the checks of the start passed and stops when it drains
 * (`EntityLoopHost`), so an application does not write its own `@OnServe` and `@OnDrain` for them:
 * `entityLoops.add(new EntityWorker())`. The outbox relay runs on `@leyyo/outbox` (`EntityOutbox`
 * of `@leyyo/entity/outbox`, started by its `OutboxHost`). Opt-in: a loop not added here is started and
 * stopped by the application, as before.
 */
export interface EntityLoops {
  /** The loops added, in order. */
  readonly loops: readonly EntityLoop[];
  /** Whether the loops were started and not stopped since. */
  readonly isStarted: boolean;
  /**
   * Whether the loops run only through `tick`: the host of `backgroundWork` is
   * `isolateBackgroundWorkHost` (an edge or function host, where nothing may run between two
   * calls). A loop asks it at `start` and then runs no round and plans no wait of its own.
   */
  readonly isTickOnly: boolean;
  /**
   * Adds a loop and returns it. Added after the start, it starts at once; a failure of that start
   * is logged. Adding the same loop twice adds it once.
   */
  add<T extends EntityLoop>(loop: T): T;
  /**
   * Starts the loops in the order they were added, each after the one before; `EntityLoopHost`
   * calls it when the application is ready. A failed start is thrown; the loops started before it
   * are stopped by `stopAll`.
   */
  startAll(): Promise<void>;
  /**
   * Stops the started loops in the reverse order (the relay added last stops sending first, then
   * the handlers it fed). Each loop gets part of the budget; a failure or timeout is logged and
   * the others still get a chance to stop. The host calls this at drain or after a failed start.
   */
  stopAll(timeoutMs?: number): Promise<void>;
  /**
   * Runs `tick(deadline)` of every loop added, in the order they were added, each
   * after the one before; a loop is not ticked once `deadline` passed. A failed tick is logged and
   * the others still run; it never rejects. The round `leyyo.entity.loops` of `scheduledRounds`
   * (added by `EntityLoopHost` at bootstrap) calls it at every tick of a platform cron.
   */
  tick(deadline?: Date): Promise<void>;
  /** Forgets the loops without stopping them. Only for tests. */
  $testReset(): void;
}

const log = logger.named(FQN.of('EntityLoops'));

class EntityLoopsImpl implements EntityLoops {
  private readonly _loops: EntityLoop[] = [];
  /** The loops started, in the order they started. */
  private readonly _started: EntityLoop[] = [];
  private _isStarted = false;

  get loops(): readonly EntityLoop[] {
    return [...this._loops];
  }

  get isStarted(): boolean {
    return this._isStarted;
  }

  get isTickOnly(): boolean {
    return backgroundWork.host === isolateBackgroundWorkHost;
  }

  add<T extends EntityLoop>(loop: T): T {
    if (this._loops.includes(loop)) {
      return loop;
    }
    this._loops.push(loop);
    if (this._isStarted) {
      this._started.push(loop);
      Promise.resolve()
        .then(() => loop.start())
        .catch((e: unknown) => {
          log.error('an entity loop added after the start failed to start', e, {
            loop: loop.constructor.name,
          });
        });
    }
    return loop;
  }

  async startAll(): Promise<void> {
    if (this._isStarted) {
      return;
    }
    this._isStarted = true;
    for (const loop of this._loops) {
      this._started.push(loop);
      await loop.start();
    }
  }

  async stopAll(timeoutMs = DEFAULT_STOP_MS): Promise<void> {
    this._isStarted = false;
    const started = this._started.splice(0).reverse();
    const availableMs = Math.max(0, timeoutMs - Math.min(timeoutMs / 10, 1000));
    const perLoopMs = Math.floor(availableMs / Math.max(1, started.length));
    for (const loop of started) {
      const fields = { loop: loop.constructor.name };
      const stopping = Promise.resolve()
        .then(() => loop.stop())
        .catch((e: unknown) => {
          log.warn('an entity loop failed to stop', e, fields);
        });
      if (await timeLimits.outlasts(stopping, perLoopMs)) {
        log.warn('an entity loop did not stop in time', { ...fields, timeoutMs: perLoopMs });
      }
    }
  }

  async tick(deadline?: Date): Promise<void> {
    for (const loop of [...this._loops]) {
      if (deadline !== undefined && Date.now() >= deadline.getTime()) {
        return;
      }
      try {
        await loop.tick(deadline);
      } catch (e) {
        log.error('an entity loop failed its tick', e, { loop: loop.constructor.name });
      }
    }
  }

  $testReset(): void {
    this._loops.length = 0;
    this._started.length = 0;
    this._isStarted = false;
  }
}

/** The loops the lifecycle starts and stops (`EntityLoopHost`). */
export const entityLoops: EntityLoops = new EntityLoopsImpl();

/**
 * Puts the loops of `entityLoops` into the lifecycle: started when the application is ready,
 * stopped when it drains; and into the "scheduled" entry point of `@leyyo/core`: the round
 * `leyyo.entity.loops` of `scheduledRounds`, added at bootstrap and removed at shutdown, ticks the
 * loops (`entityLoops.tick(deadline)`), so a platform cron (a Workers `scheduled` handler, a
 * CronJob) runs them; under `isolateBackgroundWorkHost` it is the only way they run. Joins the application when the package is
 * imported; with no loop added it does nothing. Never call it yourself.
 */
@Injectable()
export class EntityLoopHost {
  /** Removes the round added at bootstrap; a no-op once the rounds of core were reset. */
  private static _removeRound: (() => void) | undefined;

  /** Adds the round of the loops to `scheduledRounds`, once. */
  @OnBootstrap()
  schedule(): void {
    // Asked of the rounds, not kept here: a test may reset the rounds of core in between.
    if (!scheduledRounds.names.includes(ROUND)) {
      EntityLoopHost._removeRound = scheduledRounds.add(ROUND, (t) => entityLoops.tick(t.deadline));
    }
  }

  /**
   * Starts the loops added, once the checks of the start passed (common-1774): a start that fails
   * them never runs a loop.
   */
  @OnServe()
  async start(): Promise<void> {
    await entityLoops.startAll();
  }

  /** Stops the loops started, the last added first. */
  @OnDrain()
  async stop(call?: HookCall): Promise<void> {
    await entityLoops.stopAll(call?.timeoutMs);
  }

  /** Stops loops before closing their stores if startup rollback skips the drain stage. */
  @OnShutdown({ before: [RecordStoreHost] })
  async rollback(call: HookCall): Promise<void> {
    await this.stop(call);
  }

  /** Removes the round of the loops from `scheduledRounds`. */
  @OnShutdown()
  unschedule(): void {
    EntityLoopHost._removeRound?.();
    EntityLoopHost._removeRound = undefined;
  }
}

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.loops', () => {
  entityLoops.$testReset();
});
