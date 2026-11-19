import { DeveloperError, Field, getFqn, setFqn, type AnyClass, type DtoClass } from '@leyyo/core';
import { entityMeta, type PortionNode } from '@leyyo/entity';
import { PairDto } from './pair.dto.ts';

/** The GraphQL pair types of entities and enum lists. */
export interface PairTypes {
  /**
   * The pair type of an entity, made once: `Brand` (`velo.catalog.Brand`) gets `BrandPair`
   * (`velo.catalog.BrandPair`), which implements `interface Pair` with the keys of the pair and a
   * field per relation or enum of the entity's portion, typed with the target's pair type
   * (`country: CountryPair`, `markets: [CountryPair!]`, `category: BikeCategoryPair`). These are
   * the values the views fill a relation with.
   * @throws {DeveloperError} `leyyo.entity.not-entity`, `leyyo.entity.graphql.unnamed-enum`.
   */
  of(entity: AnyClass): DtoClass;

  /**
   * The pair type of an enum list, made once and named after the list's FQN (`defineLiteral`):
   * `BikeCategoryItems` (`velo.catalog.BikeCategory`) gets `BikeCategoryPair`
   * (`velo.catalog.BikeCategoryPair`), which implements `interface Pair`; its `id` is the key of
   * the value (`ID!`, not a GraphQL enum), its `name` the value's text. These are the values the
   * views fill an enum field with. A subclass adds fields of its own.
   * @throws {DeveloperError} `leyyo.entity.graphql.unnamed-enum` for a list without an FQN.
   */
  ofEnum(keys: readonly string[]): DtoClass;
}

class PairTypesImpl implements PairTypes {
  private readonly _types = new Map<AnyClass, DtoClass>();
  private readonly _enums = new Map<string, DtoClass>();

  of(entity: AnyClass): DtoClass {
    const known = this._types.get(entity);
    if (known !== undefined) {
      return known;
    }
    const fqn = entityMeta.of(entity).fqn;
    const shape = entityMeta.portion(entity);
    // One subclass per field of the portion: a decorated field needs a name written in the class.
    let type: DtoClass = PairDto;
    for (const [name, node] of Object.entries(shape)) {
      type = this._withField(type, name, this._typeOf(node));
    }
    const pair = class extends (type as new () => object) {};
    Object.defineProperty(pair, 'name', { value: `${entity.name}Pair` });
    setFqn(pair, `${fqn}Pair`);
    this._types.set(entity, pair);
    // The targets after the entity: a cycle (a category's parent) finds the entity's type made.
    for (const node of Object.values(shape)) {
      if (node.kind === 'relation' && node.target !== undefined) {
        this.of(node.target);
      }
    }
    return pair;
  }

  ofEnum(keys: readonly string[]): DtoClass {
    const list = this._enumFqn(keys);
    const known = this._enums.get(list);
    if (known !== undefined) {
      return known;
    }
    const pair = class extends PairDto {};
    Object.defineProperty(pair, 'name', { value: `${list.slice(list.lastIndexOf('.') + 1)}Pair` });
    setFqn(pair, `${list}Pair`);
    this._enums.set(list, pair);
    return pair;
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
          hint: 'The pair type of an enum is named after its list, so the list needs an FQN; it also names the texts of its values.',
          fix: "Register the list: defineLiteral(BikeCategoryItems, 'velo.catalog.BikeCategory');",
        },
      );
    }
    return fqn;
  }

  /** The type of a field of the portion, by the FQN of the target's pair type (read when used). */
  private _typeOf(node: PortionNode): string {
    let item = 'object';
    if (node.kind === 'relation' && node.target !== undefined) {
      item = `${entityMeta.of(node.target).fqn}Pair`;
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
      @Field(type) [key]?: unknown;
    }

    return WithField;
  }
}

/** The GraphQL pair types of entities and enum lists. */
export const pairTypes: PairTypes = new PairTypesImpl();
