import { AsyncLocalStorage } from 'node:async_hooks';
import { asl, callHandler, DeveloperError, messaging, testResets } from '@leyyo/core';

/** Reads a value of the running call, e.g. `() => caller.userId`. */
export type ContextReader = () => string | undefined;

/** Where the repositories find the caller: wired once at startup. */
export interface EntityContextOptions {
  /** The client the token was issued to (`jwt.azp`), `client` of `createdBy` / `updatedBy`. */
  readonly client?: ContextReader;
  /** The user (`jwt.sub`), `user` of `createdBy` / `updatedBy`. */
  readonly user?: ContextReader;
  /**
   * Who acts for the user (`jwt.act.sub`, `caller.actorId` of `@leyyo/caller` 4.1.12), `actor` of
   * `createdBy` / `updatedBy`.
   */
  readonly actor?: ContextReader;
  /**
   * What names the call within its kind, `source` of `createdBy` / `updatedBy`. When it reads
   * nothing, `callHandler.source` of `@leyyo/core`, which every transport writes (`PUT /users`, a
   * topic, a job, a command, the task of `leyyo run`: `fleet.import-bikes`, kind `task`), and the topic of an `event` or `mqtt` call
   * (`messaging.destination`) when a transport did not write it.
   */
  readonly source?: ContextReader;
  /**
   * The address the call came from (`() => caller.ip`), in the reads a reader keeps
   * (`entities.hook({ reads })`); without it they name none.
   */
  readonly address?: ContextReader;
  /** The permission the call was let in with, in the reads a reader keeps. */
  readonly permission?: ContextReader;
  /** The language of views and lookups, for I18n fields. */
  readonly language?: ContextReader;
  /** One reader per isolation name, e.g. `{ tenant: () => ctx.tenantId }`. */
  readonly isolation?: Readonly<Record<string, ContextReader>>;
  /** The currencies and rates of `@Exchange` fields. */
  readonly exchange?: ExchangeSource;
}

/**
 * Where `@Exchange` fields find their currencies and rates; the application gives it, e.g. with
 * `ExchangeCurrencyItems` of `@leyyo/caller-geo` and a rate service:
 * `{ currencies: ExchangeCurrencyItems, rates: (day, from) => rateService.of(day, from) }`.
 */
export interface ExchangeSource {
  /**
   * The currencies every amount is stored in. The list may grow, never shrink: when it grows,
   * `EntityWorker` fills the new currency into the stored amounts.
   */
  readonly currencies: readonly string[];
  /**
   * What one unit of `from` is worth in each currency on `day` (`yyyy-mm-dd`, UTC):
   * `{ try: 1, usd: 0.029, ... }` for `from` `try`. A day whose rates are not known yet (e.g. a
   * future date) gives `undefined`, which fails the write with `ExchangeRateMissingError`.
   */
  rates(day: string, from: string): Promise<Readonly<Record<string, number>> | undefined>;
}

/**
 * The bridge between repositories and the call's context. `@leyyo/entity` does not depend on the
 * HTTP stack, so the application tells it once where the values live:
 * `entityContext.use({ client: () => caller.clientId, user: () => caller.userId, actor: () => caller.actorId })`.
 */
export interface EntityContext {
  /**
   * Sets the readers; later calls replace the readers they give.
   */
  use(options: EntityContextOptions): void;
  /** The client of the call, or `undefined`. */
  client(): string | undefined;
  /** The user of the call, or `undefined`. */
  user(): string | undefined;
  /** Who acts for the user in the call, or `undefined`. */
  actor(): string | undefined;
  /**
   * The kind of the call's context (`asl.kind` of `@leyyo/core`), `task` while a task of
   * `leyyo run` runs, or `undefined`.
   */
  kind(): string | undefined;
  /**
   * What names the call within its kind (the topic, the job, the task of `leyyo run`), or
   * `undefined`.
   */
  source(): string | undefined;
  /** The address the call came from, or `undefined`. */
  address(): string | undefined;
  /** The permission the call was let in with, or `undefined`. */
  permission(): string | undefined;
  /** The language of the call, or `undefined`. */
  language(): string | undefined;
  /**
   * The value of an isolation in the call, or `undefined`.
   * @throws {DeveloperError} `leyyo.entity.no-isolation-reader` when nothing reads it.
   */
  isolation(name: string): string | undefined;
  /**
   * The isolation values of the call, by name: those `runIn` gives and those its readers read
   * (`use({ isolation })`), a name without a value left out; `undefined` without any. Never the
   * identity: a job, a run or a timer that keeps them and runs in them later (`runIn`) acts in the
   * tenant of the call, never as its user.
   */
  isolationValues(): Readonly<Record<string, string>> | undefined;
  /**
   * Runs `work` with the given isolation values, which the readers are not asked for inside it:
   * a job or an event handler that writes a record of a known tenant (a timeout of
   * `@leyyo/flow-entity`) sets it here, since no call carries it. Names it leaves out are read as
   * usual; the values hold for every await inside `work` and nowhere else.
   */
  runIn<T>(isolation: Readonly<Record<string, string>>, work: () => Promise<T>): Promise<T>;
  /**
   * The source of exchange currencies and rates.
   * @throws {DeveloperError} `leyyo.entity.no-exchange-source` when none was given.
   */
  exchange(): ExchangeSource;
  /** Only for tests: forgets every reader. */
  $testReset(): void;
}

class EntityContextImpl implements EntityContext {
  private _options: EntityContextOptions = {};
  /** The isolation values of `runIn`, for the work it runs. */
  private readonly _given = new AsyncLocalStorage<Readonly<Record<string, string>>>();

  use(options: EntityContextOptions): void {
    this._options = {
      ...this._options,
      ...options,
      isolation: { ...this._options.isolation, ...options.isolation },
    };
  }

  client(): string | undefined {
    return this._options.client?.();
  }

  user(): string | undefined {
    return this._options.user?.();
  }

  actor(): string | undefined {
    return this._options.actor?.();
  }

  address(): string | undefined {
    return this._options.address?.();
  }

  permission(): string | undefined {
    return this._options.permission?.();
  }

  kind(): string | undefined {
    return asl.kind;
  }

  source(): string | undefined {
    return (
      this._options.source?.() ??
      callHandler.source ??
      (['event', 'queue', 'delayed', 'mqtt'].some((k) => asl.is(k))
        ? messaging.destination
        : undefined)
    );
  }

  language(): string | undefined {
    return this._options.language?.();
  }

  isolation(name: string): string | undefined {
    const given = this._given.getStore();
    if (given !== undefined && Object.hasOwn(given, name)) {
      return given[name];
    }
    const reader = this._options.isolation?.[name];
    if (reader === undefined) {
      throw new DeveloperError(
        'leyyo.entity.no-isolation-reader',
        `Tell entityContext.use({ isolation }) where the isolation ${name} is read from`,
        {
          isolation: name,
          hint: 'Every query and key of an isolated entity is limited to the caller value of each isolation; something has to read it.',
          fix: `At startup: entityContext.use({ isolation: { ${name}: () => caller.${name}Id } }), reading it from the call.`,
        },
      );
    }
    return reader();
  }

  isolationValues(): Readonly<Record<string, string>> | undefined {
    const names = new Set([
      ...Object.keys(this._given.getStore() ?? {}),
      ...Object.keys(this._options.isolation ?? {}),
    ]);
    const values: Record<string, string> = {};
    for (const name of names) {
      const value = this.isolation(name);
      if (value !== undefined && value !== '') {
        values[name] = value;
      }
    }
    return Object.keys(values).length === 0 ? undefined : values;
  }

  runIn<T>(isolation: Readonly<Record<string, string>>, work: () => Promise<T>): Promise<T> {
    const outer = this._given.getStore();
    return this._given.run({ ...outer, ...isolation }, work);
  }

  exchange(): ExchangeSource {
    const source = this._options.exchange;
    if (source === undefined) {
      throw new DeveloperError(
        'leyyo.entity.no-exchange-source',
        'Tell entityContext.use({ exchange }) where currencies and rates come from',
        {
          hint: '@Exchange fields store each amount in every exchange currency, at the rates of a day, from one ExchangeSource.',
          fix: "At startup: entityContext.use({ exchange: { currencies: ['TRY', 'USD'], rates: (day, from) => rateService.of(day, from) } }).",
        },
      );
    }
    return source;
  }

  $testReset(): void {
    this._options = {};
  }
}

/** Where the repositories find the caller. */
export const entityContext: EntityContext = new EntityContextImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.context', () => {
  entityContext.$testReset();
});
