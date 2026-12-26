import { Field, findByFqn, type AnyClass } from '@leyyo/core';

/**
 * The targets of relations named by their FQN (`@Relation('velo.tax.TaxCode')`): the entity class
 * when this process has loaded it, else a stand-in that knows only the `id`, one per FQN. The
 * stand-in is asked for again on every read, so a class that loads later takes its place, and it
 * never claims the FQN, so that class still can.
 * @internal
 */
export interface NamedTargets {
  /** The class behind the FQN: the loaded one, else its stand-in. */
  of(fqn: string): AnyClass;
  /** The FQN of a stand-in; `undefined` for every other class. */
  fqnOf(cls: AnyClass): string | undefined;
}

class NamedTargetsImpl implements NamedTargets {
  private readonly _standIns = new Map<string, AnyClass>();
  private readonly _names = new WeakMap<AnyClass, string>();

  of(fqn: string): AnyClass {
    const loaded = findByFqn(fqn);
    return typeof loaded === 'function'
      ? (loaded as AnyClass)
      : (this._standIns.get(fqn) ?? this._make(fqn));
  }

  fqnOf(cls: AnyClass): string | undefined {
    return this._names.get(cls);
  }

  private _make(fqn: string): AnyClass {
    class RemoteEntity {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    // Messages and named types show the entity's own name.
    Object.defineProperty(RemoteEntity, 'name', { value: fqn.slice(fqn.lastIndexOf('.') + 1) });
    this._names.set(RemoteEntity, fqn);
    this._standIns.set(fqn, RemoteEntity);
    return RemoteEntity;
  }
}

/** The targets of relations named by their FQN. */
export const namedTargets: NamedTargets = new NamedTargetsImpl();
