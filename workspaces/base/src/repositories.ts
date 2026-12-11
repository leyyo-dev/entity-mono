import {
  container,
  DeveloperError,
  getFqn,
  registry,
  type AnyClass,
  testResets,
} from '@leyyo/core';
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
