import {
  connections,
  healthChecks,
  Injectable,
  OnBootstrap,
  OnShutdown,
  type Connection,
} from '@leyyo/core';
import { entityFiles } from '../file-relations.ts';
import { encryptedFields } from '../encrypted-fields.ts';
import { repositories } from '../repositories.ts';
import { StoreUnavailableError } from './errors/store-unavailable.error.ts';
import { entityStores, type EntityStoresImpl } from './pool.ts';

// The pool with the methods the package uses itself.
const storePool = entityStores as EntityStoresImpl;

/**
 * Puts the entity stores into the lifecycle: they open at bootstrap and close at shutdown.
 * Every store gets a non-critical health check, `entity-store-<name>`, in `healthChecks` of
 * `@leyyo/core`; it runs once the application plugs in a health package. Joins the application when the package is imported; never
 * call it yourself.
 */
@Injectable()
export class EntityStoreHost {
  /**
   * Opens every attached store through `connections` of `@leyyo/core`; a store is always
   * required, so one that cannot open stops the start. Its state and the repositories that use
   * it show in `/infra/ready`. A repository of an entity with `@Encrypted` fields needs data
   * protection set up by then, and one with `@FileRelation` fields the file hooks they name.
   * @throws {DeveloperError} `leyyo.entity.encrypted-without-protection`,
   * `leyyo.entity.file-hook-missing`.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    for (const repo of repositories.list()) {
      encryptedFields.assertProtection(repo.definition);
      entityFiles.assertHooks(repo.definition);
    }
    storePool.verify();
    await Promise.all(
      storePool.list().map((c) =>
        connections.open({
          area: 'entity-store',
          name: c.name,
          open: () => c.connect(),
          probe: () => connections.probe(c),
          unavailable: () => new StoreUnavailableError({ store: c.name, op: 'down' }),
        }),
      ),
    );
    this._registerChecks();
  }

  /** Closes every connection; one that fails to close does not keep the others open. */
  @OnShutdown()
  async close(): Promise<void> {
    connections.stop('entity-store');
    await Promise.allSettled(storePool.list().map((c) => c.close()));
  }

  /** A check per store in `healthChecks` of `@leyyo/core`, once per process. */
  private _registerChecks(): void {
    for (const connection of storePool.list()) {
      const name = `entity-store-${connection.name}`;
      if (!healthChecks.has(name)) {
        healthChecks.register({
          name,
          critical: false,
          ...this._connectionOf(connection.name),
          check: () => connection.ping(),
        });
      }
    }
  }

  /** The state of a store for its health check, once it was opened. */
  private _connectionOf(name: string): { connection?: Connection } {
    const connection = connections.find('entity-store', name);
    return connection === undefined ? {} : { connection };
  }
}
