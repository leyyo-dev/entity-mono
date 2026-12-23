import {
  container,
  DeveloperError,
  getFqn,
  registry,
  type AnyClass,
  testResets,
} from '@leyyo/core';
import { RECORD_DEFAULT_NAME, recordStores } from '@leyyo/record';
import {
  entityTransactions,
  type EntityTransaction,
  type EntityTransactionOptions,
} from './entity-transaction.ts';
import type { Repo } from './repo.ts';

/** The repository of each entity class; relations find their targets here. */
export interface Repositories {
  /**
   * The repository of the entity.
   * @throws {DeveloperError} `leyyo.entity.no-repository` when none was created.
   */
  of(cls: AnyClass): Repo;
  /** The repository of the entity, or `undefined`. */
  find(cls: AnyClass): Repo | undefined;
  /** The repository of the entity with the FQN, or `undefined`. */
  findByFqn(fqn: string): Repo | undefined;
  /** Every repository, in the order they were made. */
  list(): readonly Repo[];
  /** How many repositories were made; what a repository derived from the others is read again when it moves. */
  readonly count: number;
  /**
   * Calls back for every repository made from now on; returns what stops it. `lookupSources` uses
   * it, so the lookup listener hears a repository made after its start.
   */
  onAdded(callback: (repo: Repo) => void): () => void;
  /**
   * Makes the repositories that are declared but not made yet: every `@Injectable` subclass of
   * `Repo` the container sees and nothing has asked it for (a lazy one), so `entitySchema` plans
   * the collections of every entity, not only of the repositories made so far. A class with an
   * instance already (made with `new`) and a call-scoped one are left as they are.
   */
  makeDeclared(): void;
  /**
   * Runs the work in one transaction of a record store (`options.store`, else `main`): the writes
   * the repositories of that store make inside the work commit together or not at all, with their
   * unique keys and their outbox events, so no lifecycle event, and nothing a reader would keep of it,
   * leaves for a write that was rolled back; the cache work and the `after*` hooks of the writes
   * run once the transaction committed. An error the work throws rolls everything back and comes
   * out as it was thrown; so does the error of a write the store refused inside the transaction (a
   * taken id or unique value, a record changed meanwhile), also when the work caught it, since
   * such a write ends the transaction. A write refused before it wrote (a record not found, a
   * value that is not valid) may be caught, and the work goes on. Returns what the work returns.
   *
   * Inside the work a repository of the store reads a record by its id through the transaction
   * (`get`, `find`, `getMany`, the target of a relation), so a record written there is read as
   * written; lists, reports, searches and reads by a unique value see only what is committed.
   * The writes are awaited one after another. A write that met another write is not tried again.
   * A call inside the work joins the running transaction (no savepoint).
   *
   * ```ts
   * await repositories.transaction(async (tx) => {
   *   const order = await tx.of(Order).insert({ customer: { id: 'c1' } });
   *   await tx.of(OrderLine).insert({ order: { id: order.id }, sku: 'A-1' });
   * });
   * ```
   * @throws {DeveloperError} `leyyo.entity.transaction.no-transactions` for a store without
   * transactions; `leyyo.entity.transaction.other-store` for a write of a repository of another
   * store inside the work; `leyyo.entity.transaction.ended` for a write that joins after the end.
   */
  transaction<R>(
    work: (tx: EntityTransaction) => Promise<R>,
    options?: EntityTransactionOptions,
  ): Promise<R>;
  /** Only for tests: forgets every repository. */
  $testReset(): void;
}

/** The registry with the method the repositories use themselves. */
export class RepositoriesImpl implements Repositories {
  private readonly _repos = new Map<AnyClass, Repo>();
  private readonly _callbacks = new Set<(repo: Repo) => void>();
  // The prototype of `Repo`, given by `repo.ts` (which imports this file).
  private _base: object | undefined;

  of(cls: AnyClass): Repo {
    const found = this._repos.get(cls);
    if (found === undefined) {
      const entity = getFqn(cls) ?? cls.name;
      throw new DeveloperError('leyyo.entity.no-repository', `${entity} has no repository`, {
        entity,
        hint: 'Relations, views and the routes of EntityController find the repository of an entity here; it is registered when the repository is created, so a repository module that nothing imports never registers it, nor an @Injectable() one that nothing has asked the container for yet.',
        fix: `Import the module of its repository where the application starts (src/main.ts imports the file of ${cls.name}Repo); an @Injectable() repository is made only when something injects it, so mark it @Injectable({ eager: true }) or create it at import (export const ${cls.name.charAt(0).toLowerCase()}${cls.name.slice(1)}Repo = new ${cls.name}Repo()). Or create one: class ${cls.name}Repo extends Repo<${cls.name}> { constructor() { super(${cls.name}, { collection: '...' }); } }; an entity of another service goes through lookupSources.remote(...).`,
      });
    }
    return found;
  }

  find(cls: AnyClass): Repo | undefined {
    return this._repos.get(cls);
  }

  findByFqn(fqn: string): Repo | undefined {
    for (const [cls, repo] of this._repos) {
      if ((getFqn(cls) ?? cls.name) === fqn) {
        return repo;
      }
    }
    return undefined;
  }

  list(): readonly Repo[] {
    return [...this._repos.values()];
  }

  get count(): number {
    return this._repos.size;
  }

  onAdded(callback: (repo: Repo) => void): () => void {
    this._callbacks.add(callback);
    return () => {
      this._callbacks.delete(callback);
    };
  }

  makeDeclared(): void {
    const base = this._base;
    const injectable = registry.findDefinition('leyyo.core.Injectable');
    if (base === undefined || injectable === undefined) {
      return;
    }
    const made = new Set(this.list().map((r) => r.constructor));
    for (const cls of container.classesBy(injectable)) {
      const isRepo = Object.prototype.isPrototypeOf.call(base, cls.prototype as object);
      if (!isRepo || made.has(cls) || container.$leyyo.isCallScoped(cls)) {
        continue;
      }
      // The container makes it once and keeps it; its constructor registers it here.
      container.get(cls);
    }
  }

  transaction<R>(
    work: (tx: EntityTransaction) => Promise<R>,
    options: EntityTransactionOptions = {},
  ): Promise<R> {
    const store = recordStores.get(options.store ?? RECORD_DEFAULT_NAME);
    const tx: EntityTransaction = { store: store.name, of: (cls) => this.of(cls) };
    return entityTransactions.run(store, () => work(tx));
  }

  $testReset(): void {
    this._repos.clear();
  }

  /** Takes the prototype of `Repo`; `repo.ts` calls it once, when it loads. */
  useBase(base: object): void {
    this._base = base;
  }

  /**
   * Adds the repository of an entity.
   * @throws {DeveloperError} `leyyo.entity.duplicate-repository`.
   */
  add(cls: AnyClass, repo: Repo): void {
    if (this._repos.has(cls)) {
      throw new DeveloperError(
        'leyyo.entity.duplicate-repository',
        `${getFqn(cls) ?? cls.name} has a repository already`,
        {
          entity: getFqn(cls) ?? cls.name,
          hint: 'Relations find one repository per entity class, so a second one would leave it unclear which one to read.',
          fix: 'Create the repository once (one @Injectable() instance); tests call repositories.$testReset() between cases.',
        },
      );
    }
    this._repos.set(cls, repo);
    for (const callback of this._callbacks) {
      callback(repo);
    }
  }
}

/** The repository of each entity class. */
export const repositories: Repositories = new RepositoriesImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.repositories', () => {
  repositories.$testReset();
});
