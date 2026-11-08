import { DeveloperError, testResets } from '@leyyo/core';
import { ENTITY_DEFAULT_NAME, type EntityStore } from './store.ts';

/** The entity stores of the process, by name. */
export interface EntityStores {
  /**
   * The store of the name (`main` when none is given).
   * @throws {DeveloperError} `leyyo.entity.store.not-found` when there is none.
   */
  get(name?: string): EntityStore;
  /** The store of the name, or `undefined`. */
  find(name?: string): EntityStore | undefined;
  /** Every store, in the order they were attached. */
  list(): EntityStore[];
  /** Only for tests: forgets every store and setup without closing them. */
  $testReset(): void;
}

/** The pool with the methods the package uses itself; not exported from the package. */
export class EntityStoresImpl implements EntityStores {
  private readonly _connections = new Map<string, EntityStore>();
  private readonly _pending = new Set<object>();

  get(name = ENTITY_DEFAULT_NAME): EntityStore {
    const found = this._connections.get(name);
    if (found === undefined) {
      throw new DeveloperError('leyyo.entity.store.not-found', 'No entity store of this name', {
        name,
      });
    }
    return found;
  }

  find(name = ENTITY_DEFAULT_NAME): EntityStore | undefined {
    return this._connections.get(name);
  }

  list(): EntityStore[] {
    return [...this._connections.values()];
  }

  $testReset(): void {
    this._connections.clear();
    this._pending.clear();
  }

  /** Remembers a setup until it is attached. */
  track(setup: object): void {
    this._pending.add(setup);
  }

  /**
   * Adds an attached store.
   * @throws {DeveloperError} `leyyo.entity.store.duplicate-name`.
   */
  add(setup: object, connection: EntityStore): void {
    this._pending.delete(setup);
    if (this._connections.has(connection.name)) {
      throw new DeveloperError(
        'leyyo.entity.store.duplicate-name',
        'A entity store of this name is already attached',
        { name: connection.name },
      );
    }
    this._connections.set(connection.name, connection);
  }

  /**
   * Stops the start when a setup was created and never attached.
   * @throws {DeveloperError} `leyyo.entity.store.not-attached`.
   */
  verify(): void {
    if (this._pending.size > 0) {
      throw new DeveloperError(
        'leyyo.entity.store.not-attached',
        'A record setup was created but never attached',
        { count: this._pending.size },
      );
    }
  }
}

/** The entity stores of the process: `entityStores.get('main')`. */
export const entityStores: EntityStores = new EntityStoresImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.stores', () => {
  entityStores.$testReset();
});
