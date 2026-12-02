import { defineValidator, type AnyClass } from '@leyyo/core';

/**
 * The keyword of a relation field in its JSON Schema (OpenAPI, AsyncAPI, `schemaOf` of
 * `@leyyo/doc`): `x-leyyo-relation: { target, kind, role }`, the target's FQN, the kind derived
 * from the options and the role. An annotation in JSON Schema 2020-12, an `x-` extension in
 * OpenAPI 3.1 and AsyncAPI 3.0.
 * @see JSON Schema 2020-12
 */
export const RELATION_KEYWORD = 'x-leyyo-relation';

/** Where a relation was declared: the metadata of its class and the field. */
interface RelationInfoOptions {
  readonly metadata: DecoratorMetadataObject;
  readonly field: string;
}

/**
 * Reads what the schema says of a relation field: of the entity `owner` when it is one, else of
 * the entity class declared with `metadata` (a DTO mapped from the entity, `PartialType(Brand)`).
 */
type RelationReader = (
  owner: AnyClass,
  metadata: DecoratorMetadataObject,
  field: string,
) => Readonly<Record<string, unknown>> | undefined;

/**
 * Writes the kind and the role of a relation into the JSON Schema of its field. `@Relation` puts a
 * rule on the field that never fails and gives only its schema part; the part is read when a
 * schema is built, from the resolved definition (`entityMeta`), so `@Unique` on the field counts
 * whatever the order of the decorators.
 */
export interface RelationInfo {
  /** Puts the rule on a relation field. */
  decorate(context: ClassFieldDecoratorContext | ClassAccessorDecoratorContext): void;
  /**
   * Sets the reader of the definitions; `meta.ts` sets it when it loads (it imports the
   * decorators, so they cannot import it).
   */
  use(reader: RelationReader): void;
}

class RelationInfoImpl implements RelationInfo {
  private _reader: RelationReader | undefined;

  private readonly _rule = defineValidator<RelationInfoOptions>({
    fqn: 'leyyo.entity.RelationInfo',
    message: 'Is a relation',
    check: () => undefined,
    properties: {
      'json-schema': (options, ctx) => {
        const info = this._reader?.(ctx.owner, options.metadata, options.field);
        return info === undefined ? {} : { [RELATION_KEYWORD]: info };
      },
    },
  });

  decorate(context: ClassFieldDecoratorContext | ClassAccessorDecoratorContext): void {
    this._rule({ metadata: context.metadata, field: String(context.name) })(undefined, context);
  }

  use(reader: RelationReader): void {
    this._reader = reader;
  }
}

/** The rule that carries a relation's kind and role into JSON Schema. */
export const relationInfo: RelationInfo = new RelationInfoImpl();
