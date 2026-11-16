import { DeveloperError, testResets } from '@leyyo/core';
import { ENTITY_DEFAULT_NAME, type EntityStore } from './store.ts';

/**
 * The names of the health checks the host registered; a check is registered once per process, and
 * `$testReset` of the pool forgets them. Internal: not exported from the package.
 */
export const healthChecks = new Set<string>();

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
  /**
   * Only for tests: forgets every store and setup without closing them, and the health checks the
   * host registered for them.
   */
  $testReset(): void;
}

/** The pool with the methods the package uses itself; not exported from the package. */
export class EntityStoresImpl implements EntityStores {
  private readonly _connections = new Map<string, EntityStore>();
  private readonly _pending = new Set<object>();

  get(name = ENTITY_DEFAULT_NAME): EntityStore {
    const found = this._connections.get(name);
    if (found === undefined) {
      throw new DeveloperError('leyyo.entity.store.not-found', `No entity store named ${name}`, {
        name,
        hint: 'Repositories find their entity store by name (main by default); it exists once its setup is created at startup.',
        fix: `Create it at startup with the entity store of your driver, e.g. MongoEntityStore.create('${name}').store('main'), or set the store option of the repository to an attached name.`,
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
    healthChecks.clear();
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
        `An entity store named ${connection.name} is already attached`,
        {
          name: connection.name,
          hint: 'Repositories pick an entity store by name, so each name belongs to one store.',
          fix: "Create each store once, or give the second one another name: MongoEntityStore.create('archive').",
        },
      );
    }
    this._connections.set(connection.name, connection);
  }

  /**
   * Attaches every setup left without `.attach()`, in the order they were created; the host calls
   * it before it opens the stores.
   */
  verify(): void {
    for (const setup of [...this._pending]) {
      (setup as { attach(): unknown }).attach();
    }
  }
}

/** The entity stores of the process: `entityStores.get('main')`. */
export const entityStores: EntityStores = new EntityStoresImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.stores', () => {
  entityStores.$testReset();
});
