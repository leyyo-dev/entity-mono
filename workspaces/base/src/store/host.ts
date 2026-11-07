import { Injectable, OnBootstrap, OnShutdown, packageGuard } from '@leyyo/core';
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
   * Opens every attached connection.
   * @throws {DeveloperError} `leyyo.entity.store.not-attached` when a setup was never attached.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    storePool.verify();
    await Promise.all(storePool.list().map((c) => c.connect()));
    await this._attachInfra();
  }

  /** Closes every connection; one that fails to close does not keep the others open. */
  @OnShutdown()
  async close(): Promise<void> {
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
        infra.health.register({ name, critical: false, check: () => connection.ping() });
        checked.add(name);
      }
    }
  }
}
