import {
  connections,
  Injectable,
  OnBootstrap,
  OnShutdown,
  packageGuard,
  type Connection,
} from '@leyyo/core';
import { StoreUnavailableError } from './errors/store-unavailable.error.ts';
import { entityStores, type EntityStoresImpl } from './pool.ts';

// The pool with the methods the package uses itself.
const storePool = entityStores as EntityStoresImpl;

// Names of the health checks registered so far; a check is registered once per process.
const checked = new Set<string>();

/**
 * Puts the entity stores into the lifecycle: they open at bootstrap and close at shutdown.
 * When the application has imported `@leyyo/app-infra`, every store gets a non-critical
 * health check, `entity-store-<name>`. Joins the application when the package is imported; never
 * call it yourself.
 */
@Injectable()
export class EntityStoreHost {
  /**
   * Opens every attached store through `connections` of `@leyyo/core`; a store is always
   * required, so one that cannot open stops the start. Its state and the repositories that use
   * it show in `/infra/ready`.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    storePool.verify();
    await Promise.all(
      storePool.list().map((c) =>
        connections.open({
          area: 'entity-store',
          name: c.name,
          open: () => c.connect(),
          probe: () => (c.isConnected ? c.ping() : c.connect()),
          unavailable: () => new StoreUnavailableError({ store: c.name, op: 'down' }),
        }),
      ),
    );
    await this._attachInfra();
  }

  /** Closes every connection; one that fails to close does not keep the others open. */
  @OnShutdown()
  async close(): Promise<void> {
    connections.stop('entity-store');
    await Promise.allSettled(storePool.list().map((c) => c.close()));
  }

  /**
   * A check per store, when the application has imported
   * `@leyyo/app-infra`; it is never loaded from here, so an application without it gets no infra endpoints.
   */
  private async _attachInfra(): Promise<void> {
    if (!packageGuard.has('@leyyo/app-infra')) {
      return;
    }
    const infra = await import('@leyyo/app-infra');
    for (const connection of storePool.list()) {
      const name = `entity-store-${connection.name}`;
      if (!checked.has(name)) {
        infra.health.register({
          name,
          critical: false,
          ...this._connectionOf(connection.name),
          check: () => connection.ping(),
        });
        checked.add(name);
      }
    }
  }

  /** The state of a store for its health check, once it was opened. */
  private _connectionOf(name: string): { connection?: Connection } {
    const connection = connections.find('entity-store', name);
    return connection === undefined ? {} : { connection };
  }
}
