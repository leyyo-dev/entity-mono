import { DeveloperError } from '@leyyo/core';

/** Reads a value of the running call, e.g. `() => caller.userId`. */
export type ContextReader = () => string | undefined;

/** Where the repositories find the caller: wired once at startup. */
export interface EntityContextOptions {
  /** The user (`jwt.sub`), written to `createdBy` / `updatedBy`. */
  readonly user?: ContextReader;
  /** The language of views and pairs, for I18n fields. */
  readonly language?: ContextReader;
  /** One reader per isolation name, e.g. `{ tenant: () => ctx.tenantId }`. */
  readonly isolation?: Readonly<Record<string, ContextReader>>;
}

/**
 * The bridge between repositories and the call's context. `@leyyo/entity` does not depend on the
 * HTTP stack, so the application tells it once where the values live:
 * `entityContext.use({ user: () => caller.userId, language: () => caller.language })`.
 */
export interface EntityContext {
  /**
   * Sets the readers; later calls replace the readers they give.
   */
  use(options: EntityContextOptions): void;
  /** The user of the call, or `undefined`. */
  user(): string | undefined;
  /** The language of the call, or `undefined`. */
  language(): string | undefined;
  /**
   * The value of an isolation in the call, or `undefined`.
   * @throws {DeveloperError} `leyyo.entity.no-isolation-reader` when nothing reads it.
   */
  isolation(name: string): string | undefined;
  /** Only for tests: forgets every reader. */
  $testReset(): void;
}

class EntityContextImpl implements EntityContext {
  private _options: EntityContextOptions = {};

  use(options: EntityContextOptions): void {
    this._options = {
      ...this._options,
      ...options,
      isolation: { ...this._options.isolation, ...options.isolation },
    };
  }

  user(): string | undefined {
    return this._options.user?.();
  }

  language(): string | undefined {
    return this._options.language?.();
  }

  isolation(name: string): string | undefined {
    const reader = this._options.isolation?.[name];
    if (reader === undefined) {
      throw new DeveloperError(
        'leyyo.entity.no-isolation-reader',
        'Tell entityContext.use({ isolation }) where this isolation is read from',
        { isolation: name },
      );
    }
    return reader();
  }

  $testReset(): void {
    this._options = {};
  }
}

/** Where the repositories find the caller. */
export const entityContext: EntityContext = new EntityContextImpl();
