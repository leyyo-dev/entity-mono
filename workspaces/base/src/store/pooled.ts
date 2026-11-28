import { container, DeveloperError, Token, type ErrorParams } from '@leyyo/core';
import type { EntityConnectionScope } from './entity-connection-scope.ts';
import { EntityStore } from './store.ts';

/** The scopes every adapter runs today. */
const PROCESS_SCOPE: readonly EntityConnectionScope[] = Object.freeze(['process']);

/**
 * A connection of another package's pool that an entity store works on: a document store of
 * `@leyyo/document`, a database of `@leyyo/sql` or `@leyyo/columnar`.
 */
export interface PooledConnection {
  /** Whether it is open. */
  readonly isConnected: boolean;
  /** Opens it. */
  connect(): Promise<void>;
  /** Answers when the server does. */
  ping(): Promise<void>;
  /**
   * How long its client lives (`connectionScope` of `@leyyo/sql`, `@leyyo/document`): `process`
   * when it does not say. With `request`, its `native` may belong to the current request only.
   */
  readonly connectionScope?: EntityConnectionScope;
}

/**
 * A class of connections, to check what a name or a token resolves to; its constructor may be
 * protected, as the constructors of connections are.
 */
export interface PooledConnectionClass<N extends PooledConnection> {
  readonly prototype: N;
  readonly name: string;
}

/** How the connection of an adapter is given: its name, a DI token or itself (`prv.6.3`). */
export type PooledConnectionRef<N extends PooledConnection> = string | Token<N> | N;

/**
 * An entity store over a connection of another package's pool (a document store, a SQL or a
 * ClickHouse database), shared by the adapters of `@leyyo/entity-document`, `-sql` and
 * `-clickhouse`: it finds the connection given to the setup (by its name in the pool, a DI token
 * or itself) at `connect`, checks that it is of the adapter's class, opens it when it is not open
 * and never closes it: the connection belongs to its own host. Errors of the connection come out
 * through the adapter's `mapped`.
 */
export abstract class PooledEntityStore<N extends PooledConnection> extends EntityStore<N> {
  private readonly _given: PooledConnectionRef<N> | undefined;
  private readonly _kind: PooledConnectionClass<N>;
  private _resolved: N | undefined;

  /**
   * Takes the database, the name, the connection given to the setup (`main` of the pool when
   * left out), its class and whether keys start with the isolation.
   * @throws {DeveloperError} `leyyo.entity.store.invalid-name`.
   */
  protected constructor(
    tech: string,
    name: string | undefined,
    given: PooledConnectionRef<N> | undefined,
    kind: PooledConnectionClass<N>,
    hasIsolationKeys = false,
  ) {
    super(tech, name, hasIsolationKeys);
    this._given = given;
    this._kind = kind;
  }

  /**
   * The connection. It is one object for the process; its own `native` (the client of the
   * driver's library) may belong to the current request when its `connectionScope` is `request`:
   * read that where it is used, never keep it.
   * @throws {DeveloperError} `leyyo.entity.store.not-connected` before `connect`.
   */
  get native(): N {
    if (this._resolved === undefined) {
      throw new DeveloperError(
        'leyyo.entity.store.not-connected',
        `The connection of the entity store ${this.name} is there once the entity store is connected`,
        {
          store: this.name,
          tech: this.tech,
          hint: 'The entity store finds its connection at connect, which the host runs at bootstrap.',
          fix: 'Read native after bootstrap (in a handler or an @OnBootstrap step that runs after the stores), not in a constructor.',
        },
      );
    }
    return this._resolved;
  }

  /**
   * The scope of the connection: `connectionScope` of the connection given to the setup, `process`
   * when it does not say.
   * @throws {DeveloperError} The `not-found` error of the pool and
   * `leyyo.entity.store.wrong-connection`.
   */
  override get connectionScope(): EntityConnectionScope {
    return this.connection.connectionScope ?? 'process';
  }

  /** Whether the entity store is connected and its connection open. */
  get isConnected(): boolean {
    return this._resolved?.isConnected === true;
  }

  /**
   * Opens the connection when it is not open.
   * @throws {DeveloperError} The `not-found` error of the pool,
   * `leyyo.entity.store.wrong-connection` and `leyyo.entity.store.unsupported-scope`.
   * @throws {StoreUnavailableError} When it cannot be reached.
   */
  async connect(): Promise<void> {
    if (this.isConnected) {
      return;
    }
    const connection = this.connection;
    this._checkScope(connection);
    if (!connection.isConnected) {
      await this.mapped({ op: 'connect' }, () => connection.connect());
    }
    this._resolved = connection;
  }

  /** Lets the connection go; it stays open for its other users and closes with its own host. */
  close(): Promise<void> {
    this._resolved = undefined;
    return Promise.resolve();
  }

  /**
   * The connection scopes the adapter runs on: `process` only. An adapter that works on a client
   * per request (its statements and transactions never kept beyond the request) adds `request`.
   * Asked at `connect`, so a getter, never a field.
   */
  protected get connectionScopes(): readonly EntityConnectionScope[] {
    return PROCESS_SCOPE;
  }

  /** Runs a call on the connection; its errors come out as errors of `@leyyo/entity`. */
  abstract mapped<T>(params: ErrorParams, call: () => Promise<T>): Promise<T>;

  /** The connection once connected, else `undefined`. */
  protected get current(): N | undefined {
    return this._resolved;
  }

  /**
   * The connection once connected, else the one given to the setup, found now.
   * @throws {DeveloperError} The `not-found` error of the pool and
   * `leyyo.entity.store.wrong-connection`.
   */
  protected get connection(): N {
    return this._resolved ?? this._resolve();
  }

  /**
   * The connection of the name in the pool of its package (`main` when `undefined`).
   * @throws {DeveloperError} The `not-found` error of the pool.
   */
  protected abstract lookup(name: string | undefined): unknown;

  protected async sendPing(): Promise<void> {
    await this.mapped({ op: 'ping' }, () => this.native.ping());
  }

  /**
   * Refuses a connection whose scope the adapter does not run, so a client per request is never
   * kept for the process.
   * @throws {DeveloperError} `leyyo.entity.store.unsupported-scope`.
   */
  private _checkScope(connection: N): void {
    const scope = connection.connectionScope ?? 'process';
    if (this.connectionScopes.includes(scope)) {
      return;
    }
    const adapter = this.constructor.name;
    throw new DeveloperError(
      'leyyo.entity.store.unsupported-scope',
      `The entity store ${this.name} (${adapter}) does not run on a connection with the scope ${scope}`,
      {
        store: this.name,
        tech: this.tech,
        adapter,
        scope,
        scopes: [...this.connectionScopes],
        hint: 'A connection with a client per request (connectionScope: request, for runtimes that forbid reusing a socket across requests) needs an adapter that never keeps that client beyond the request.',
        fix: `Leave connectionScope out of the options of the connection of ${this.name} (process), or use an adapter that runs per request.`,
      },
    );
  }

  /**
   * The connection given by its name, a DI token or itself.
   * @throws {DeveloperError} `leyyo.entity.store.wrong-connection` for a connection of another
   * class.
   */
  private _resolve(): N {
    const given = this._given;
    const connection: unknown =
      given === undefined || typeof given === 'string'
        ? this.lookup(given)
        : given instanceof Token
          ? container.get(given)
          : given;
    const kind = this._kind.name;
    if (
      typeof connection !== 'object' ||
      connection === null ||
      !Object.prototype.isPrototypeOf.call(this._kind.prototype, connection)
    ) {
      throw new DeveloperError(
        'leyyo.entity.store.wrong-connection',
        `The connection of the entity store ${this.name} is not a ${kind}`,
        {
          store: this.name,
          tech: this.tech,
          kind,
          hint: `Each entity store adapter works on a connection of its own driver; this one (${this.tech}) takes a ${kind}.`,
          fix: `Point the setup at a ${kind} connection, e.g. ${kind}.create('main') with the entity store's setup on 'main'.`,
        },
      );
    }
    return connection as N;
  }
}
