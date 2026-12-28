import {
  DeveloperError,
  Field,
  getFqn,
  setFqn,
  valueDisplays,
  type AnyClass,
  type DtoClass,
} from '@leyyo/core';
import { entityMeta, type RefFieldNode } from '@leyyo/entity';
import { DisplayLookupDto } from './display-lookup.dto.ts';
import { LookupDto } from './lookup.dto.ts';

/** The GraphQL lookup types of entities and enum lists. */
export interface LookupTypes {
  /**
   * The lookup type of an entity, made once: `Brand` (`velo.catalog.Brand`) gets `BrandLookup`
   * (`velo.catalog.BrandLookup`), which implements `interface Lookup` (`id`, `name`), or
   * `interface DisplayLookup` with the display keys too when the entity's lookup has one
   * (`entityMeta.of(entity).lookup.isDisplay`), and has a field per relation or enum of the
   * entity's ref, typed with the target's lookup type (`country: CountryLookup`,
   * `markets: [CountryLookup!]`, `category: BikeCategoryLookup`). These are the values the views
   * fill a relation with.
   * @throws {DeveloperError} `leyyo.entity.not-entity`, `leyyo.entity.graphql.unnamed-enum`.
   */
  of(entity: AnyClass): DtoClass;

  /**
   * The lookup type of an enum list, made once and named after the list's FQN (`defineLiteral`):
   * `BikeCategoryItems` (`velo.catalog.BikeCategory`) gets `BikeCategoryLookup`
   * (`velo.catalog.BikeCategoryLookup`), which implements `interface Lookup`, or
   * `interface DisplayLookup` with the display keys too when the list gives its values display
   * fields (`defineLiteral(items, fqn, { display })`, `valueDisplays.of(list)` of `@leyyo/core`);
   * its `id` is the key of the value (`ID!`, not a GraphQL enum), its `name` the value's text.
   * These are the values the views fill an enum field with. A subclass adds fields of its own.
   * @throws {DeveloperError} `leyyo.entity.graphql.unnamed-enum` for a list without an FQN.
   */
  ofEnum(keys: readonly string[]): DtoClass;
}

class LookupTypesImpl implements LookupTypes {
  /** By FQN: a relation may name an entity whose class loads later. */
  private readonly _types = new Map<string, DtoClass>();
  private readonly _enums = new Map<string, DtoClass>();

  of(entity: AnyClass): DtoClass {
    const definition = entityMeta.of(entity);
    const fqn = definition.fqn;
    const known = this._types.get(fqn);
    if (known !== undefined) {
      return known;
    }
    const shape = entityMeta.ref(entity);
    // One subclass per field of the ref: a decorated field needs a name written in the class.
    let type: DtoClass = definition.lookup.isDisplay ? DisplayLookupDto : LookupDto;
    for (const [name, node] of Object.entries(shape)) {
      type = this._withField(type, name, this._typeOf(node));
    }
    const lookup = class extends (type as new () => object) {};
    Object.defineProperty(lookup, 'name', { value: `${entity.name}Lookup` });
    setFqn(lookup, `${fqn}Lookup`);
    this._types.set(fqn, lookup);
    // The targets after the entity: a cycle (a category's parent) finds the entity's type made.
    for (const node of Object.values(shape)) {
      if (node.kind === 'relation' && node.target !== undefined) {
        this.of(node.target);
      }
    }
    return lookup;
  }

  ofEnum(keys: readonly string[]): DtoClass {
    const list = this._enumFqn(keys);
    const known = this._enums.get(list);
    if (known !== undefined) {
      return known;
    }
    const base: DtoClass = valueDisplays.of(keys) === undefined ? LookupDto : DisplayLookupDto;
    const lookup = class extends (base as new () => object) {};
    Object.defineProperty(lookup, 'name', {
      value: `${list.slice(list.lastIndexOf('.') + 1)}Lookup`,
    });
    setFqn(lookup, `${list}Lookup`);
    this._enums.set(list, lookup);
    return lookup;
  }

  /** The FQN of an enum list (`defineLiteral`). */
  private _enumFqn(keys: readonly string[]): string {
    const fqn = getFqn(keys);
    if (fqn === undefined) {
      throw new DeveloperError(
        'leyyo.entity.graphql.unnamed-enum',
        `an enum of an entity served over GraphQL needs a list with an FQN: ${keys.join(', ')}`,
        {
          keys: [...keys],
          hint: 'The lookup type of an enum is named after its list, so the list needs an FQN; it also names the texts of its values.',
          fix: "Register the list: defineLiteral(BikeCategoryItems, 'velo.catalog.BikeCategory');",
        },
      );
    }
    return fqn;
  }

  /** The type of a field of the ref, by the FQN of the target's lookup type (read when used). */
  private _typeOf(node: RefFieldNode): string {
    let item = 'object';
    if (node.kind === 'relation' && node.target !== undefined) {
      item = `${entityMeta.of(node.target).fqn}Lookup`;
    } else if (node.kind === 'enum' && node.keys !== undefined) {
      item = getFqn(this.ofEnum(node.keys)) ?? item;
    }
    return node.isMany ? `${item}[] | undefined` : `${item} | undefined`;
  }

  /** A subclass of `base` with one more field. */
  private _withField(base: DtoClass, name: string, type: string): DtoClass {
    // The name is only known at run time; a field name of a class body must be a literal type.
    const key = name as 'field';

    class WithField extends (base as new () => object) {
      @Field(type)
      [key]?: unknown;
    }

    return WithField;
  }
}

/** The GraphQL lookup types of entities and enum lists. */
export const lookupTypes: LookupTypes = new LookupTypesImpl();
