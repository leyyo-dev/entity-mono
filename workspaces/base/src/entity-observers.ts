import { containerOf, registry, type AnyClass } from '@leyyo/core';
import { defs, type EntityObserverOptions } from './decorators.ts';
import type { RecordHooks } from './record-hooks.ts';

/** Finds the `@EntityObserver` classes of an entity; for the repository, not exported from the package. */
export interface EntityObservers {
  /**
   * The observers of the entity, in the order their classes were defined, each made by the
   * container of `owner` (the repository; the global container for one made with `new`).
   */
  of(entity: AnyClass, owner: object): readonly RecordHooks[];
}

class EntityObserversImpl implements EntityObservers {
  of(entity: AnyClass, owner: object): readonly RecordHooks[] {
    const container = containerOf(owner);
    return container
      .classesBy(defs.observer)
      .filter((cls) => {
        const [entry] = registry.decoratorsOf(cls, { def: defs.observer });
        return (entry?.options as EntityObserverOptions | undefined)?.entity === entity;
      })
      .map((cls) => container.get(cls) as RecordHooks);
  }
}

/** Finds the observers of an entity. */
export const entityObservers: EntityObservers = new EntityObserversImpl();
