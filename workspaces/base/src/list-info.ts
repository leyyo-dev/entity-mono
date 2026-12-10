import { defineValidator, type AnyClass } from '@leyyo/core';
import type { SchemaFilter } from '@leyyo/entity-types';

/** The one custom keyword of leyyo in JSON Schema (`LEYYO_KEYWORD` of `@leyyo/doc`). */
const LEYYO_KEYWORD = 'x-leyyo';

/** Where a filterable field was declared: the metadata of its class and the field. */
interface FilterInfoOptions {
  readonly metadata: DecoratorMetadataObject;
  readonly field: string;
}

/**
 * Reads what the schema says of a filterable field (`x-leyyo.filter`): of the entity `owner`
 * when it is one, else of the entity class declared with `metadata` (a DTO mapped from it).
 */
type FilterReader = (
  owner: AnyClass,
  metadata: DecoratorMetadataObject,
  field: string,
) => SchemaFilter | undefined;

/**
 * Writes how a list may filter a field into the JSON Schema of the field, so a front end builds
 * the filter row of the list from the schema: `x-leyyo: { filter: { ops, isFavorite, isRegex } }`.
 * Only a field of `@Filterable` gets it, the same mark the repository allows a filter by
 * (the leyyo rule `pag.2.8`); `ops` are the operators of its `@Field` type, the ones the
 * repository takes. Like `relationInfo`, a rule that never fails and gives only its schema part.
 */
export interface FilterInfo {
  /** Puts the rule on a filterable field. */
  decorate(context: ClassFieldDecoratorContext | ClassAccessorDecoratorContext): void;
  /** Sets the reader of the definitions (`filter-check.ts` sets it when it loads). */
  use(reader: FilterReader): void;
}

class FilterInfoImpl implements FilterInfo {
  private _reader: FilterReader | undefined;

  private readonly _rule = defineValidator<FilterInfoOptions>({
    fqn: 'leyyo.entity.FilterInfo',
    message: 'Is filterable',
    check: () => undefined,
    properties: {
      'json-schema': (options, ctx) => {
        const info = this._reader?.(ctx.owner, options.metadata, options.field);
        return info === undefined ? {} : { [LEYYO_KEYWORD]: { filter: info } };
      },
    },
  });

  decorate(context: ClassFieldDecoratorContext | ClassAccessorDecoratorContext): void {
    this._rule({ metadata: context.metadata, field: String(context.name) })(undefined, context);
  }

  use(reader: FilterReader): void {
    this._reader = reader;
  }
}

/** The rule that carries how a field is filtered into JSON Schema. */
export const filterInfo: FilterInfo = new FilterInfoImpl();
