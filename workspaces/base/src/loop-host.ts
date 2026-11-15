import { Injectable, logger, OnDrain, OnReady, testResets } from '@leyyo/core';

/**
 * A loop of the package the lifecycle can start and stop: `OutboxRelay`, `EntityWorker`,
 * `EntitySearchFeeder`, `EntityPairListener`, or one of the application with the same shape.
 */
export interface EntityLoop {
  /** Starts the loop; it runs until `stop`. */
  start(): void | Promise<void>;
  /** Stops the loop and waits for its running round. */
  stop(): Promise<void>;
}

/**
 * The loops the lifecycle starts when the application is ready and stops when it drains
 * (`EntityLoopHost`), so an application does not write its own `@OnReady` and `@OnDrain` for them:
 * `entityLoops.add(new OutboxRelay({ broker }))`. Opt-in: a loop not added here is started and
 * stopped by the application, as before.
 */
export interface EntityLoops {
  /** The loops added, in order. */
  readonly loops: readonly EntityLoop[];
  /** Whether the loops were started and not stopped since. */
  readonly isStarted: boolean;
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
   * the handlers it fed); a failed stop is logged and the others still stop. `EntityLoopHost` calls
   * it when the application drains.
   */
  stopAll(): Promise<void>;
  /** Forgets the loops without stopping them. Only for tests. */
  $testReset(): void;
}

const log = logger.named('leyyo.entity.EntityLoops');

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

  async stopAll(): Promise<void> {
    this._isStarted = false;
    const started = this._started.splice(0).reverse();
    for (const loop of started) {
      try {
        await loop.stop();
      } catch (e) {
        log.warn('an entity loop failed to stop', e, { loop: loop.constructor.name });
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
 * stopped when it drains. Joins the application when the package is imported; with no loop added
 * it does nothing. Never call it yourself.
 */
@Injectable()
export class EntityLoopHost {
  /** Starts the loops added. */
  @OnReady()
  async start(): Promise<void> {
    await entityLoops.startAll();
  }

  /** Stops the loops started, the last added first. */
  @OnDrain()
  async stop(): Promise<void> {
    await entityLoops.stopAll();
  }
}

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.loops', () => {
  entityLoops.$testReset();
});
