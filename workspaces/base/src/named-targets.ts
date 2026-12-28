import {
  DeveloperError,
  Field,
  findByFqn,
  parseType,
  recordFields,
  typeRecords,
  type AnyClass,
  type TypeNode,
} from '@leyyo/core';

/** A relation that the ref of an entity of another service carries. */
export interface NamedRefField {
  readonly name: string;
  /** The FQN of the entity the nested ref is of. */
  readonly target: string;
  readonly isMany: boolean;
}

/** The ref of an entity is recorded under the entity's FQN and this. */
const REF = 'Ref';
/** The fields of a ref itself; every other one is a nested ref. */
const ID = 'id';

/**
 * The targets of relations named by their FQN (`@Relation('velo.tax.TaxCode')`): the entity class
 * when this process has loaded it, else a stand-in that knows only the `id` and what the interface
 * of its ref says (`refOf`), one per FQN. The
 * stand-in is asked for again on every read, so a class that loads later takes its place, and it
 * never claims the FQN, so that class still can.
 * @internal
 */
export interface NamedTargets {
  /** The class behind the FQN: the loaded one, else its stand-in. */
  of(fqn: string): AnyClass;
  /** The FQN of a stand-in; `undefined` for every other class. */
  fqnOf(cls: AnyClass): string | undefined;
  /**
   * The nested refs that a ref of the entity carries, from the interface `{fqn}Ref` in the type
   * records (`leyyo extract`); empty without such an interface: the ref is the `id` alone.
   * @throws {DeveloperError} `leyyo.entity.invalid-ref-type` for a field that is no ref.
   */
  refOf(fqn: string): readonly NamedRefField[];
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

  refOf(fqn: string): readonly NamedRefField[] {
    const record = typeRecords.find(`${fqn}${REF}`);
    if (record === undefined) {
      return [];
    }
    return Object.entries(recordFields.of(record))
      .filter(([name]) => name !== ID)
      .map(([name, field]) => {
        const found = this._refIn(parseType(field.type));
        if (found === undefined) {
          throw new DeveloperError(
            'leyyo.entity.invalid-ref-type',
            `${fqn}${REF}.${name}: a ref carries only its id and nested refs, not ${field.type}`,
            {
              type: `${fqn}${REF}`,
              field: name,
              found: field.type,
              hint: `@Relation('${fqn}') copies the fields of the interface ${fqn}${REF}; each one but the id is the ref of another entity, named {entity FQN}Ref.`,
              fix: `Type ${name} with the ref interface of its entity (interface BrandRef extends BaseRef, leyyo.Namespace<'velo.sales'> {}), or remove it and read the value through the lookup; then run leyyo extract.`,
            },
          );
        }
        return { name, ...found };
      });
  }

  /** The entity of a type that is a ref, a list of refs, or one of them or nothing. */
  private _refIn(node: TypeNode): Omit<NamedRefField, 'name'> | undefined {
    if (node.kind === 'union') {
      const [item, ...others] = node.items.filter(
        (i) => i.kind !== 'ref' || (i.name !== 'undefined' && i.name !== 'null'),
      );
      return item === undefined || others.length > 0 ? undefined : this._refIn(item);
    }
    if (node.kind === 'array') {
      const item = this._refIn(node.item);
      return item === undefined || item.isMany ? undefined : { ...item, isMany: true };
    }
    if (node.kind !== 'ref' || node.args.length > 0 || !node.name.endsWith(REF)) {
      return undefined;
    }
    const target = node.name.slice(0, -REF.length);
    // `leyyo.entity.BaseRef` says no entity.
    return target === 'leyyo.entity.Base' ? undefined : { target, isMany: false };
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
