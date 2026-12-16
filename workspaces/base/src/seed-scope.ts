/**
 * Where `@leyyo/migrate` keeps its seed scope on `globalThis`: entity reads it by its shape, so
 * neither package depends on the other (as with the file hooks of `@leyyo/file`). The key and the
 * shape (`isActive`) change together in both repositories.
 */
const KEY = Symbol.for('@leyyo/migrate/seed-scope');

/**
 * Whether the running code is a seed step of `@leyyo/migrate` (`migrateEngine.run` of a seed): a
 * seed writes the fixed records of an environment, so an insert there may give the id of the
 * record, reserved UUIDs included.
 * @internal
 */
export interface SeedScope {
  /** Whether a seed step runs in the current async context; `false` without `@leyyo/migrate`. */
  readonly isActive: boolean;
}

class SeedScopeImpl implements SeedScope {
  get isActive(): boolean {
    const scope: unknown = Reflect.get(globalThis, KEY);
    return (
      typeof scope === 'object' &&
      scope !== null &&
      (scope as { readonly isActive?: unknown }).isActive === true
    );
  }
}

/**
 * The seed scope of `@leyyo/migrate`, read by shape.
 * @internal
 */
export const seedScope: SeedScope = new SeedScopeImpl();
