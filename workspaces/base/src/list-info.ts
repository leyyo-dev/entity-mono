import { defineValidator, type AnyClass } from '@leyyo/core';
import type { SchemaFilter, SchemaList } from '@leyyo/entity-types';

/** The one custom keyword of leyyo in JSON Schema (`LEYYO_KEYWORD` of `@leyyo/doc`). */
const LEYYO_KEYWORD = 'x-leyyo';

/** Where a listed field was declared: the metadata of its class and the field. */
interface ListInfoOptions {
  readonly metadata: DecoratorMetadataObject;
  readonly field: string;
}

/** What the schema says of a field of a list: how it is filtered and how it is listed. */
interface ListParts {
  readonly filter?: SchemaFilter;
  readonly list?: SchemaList;
}

/**
 * Reads what the schema says of a field of a list (`x-leyyo.filter`, `x-leyyo.list`): of the
 * entity `owner` when it is one, else of the entity class declared with `metadata` (a DTO mapped
 * from it).
 */
type ListReader = (
  owner: AnyClass,
  metadata: DecoratorMetadataObject,
  field: string,
) => ListParts | undefined;

/**
 * Writes how a list shows and filters a field into the JSON Schema of the field, so a front end
 * builds the columns and the filter row of a list from the schema:
 * `x-leyyo: { filter: { ops, isFavorite, isRegex }, list: { isDefault, isSortable } }`. Only a
 * field of `@Filterable` gets `filter` (the mark the repository allows a filter by, the leyyo rule
 * `pag.2.8`; `ops` are the operators of its `@Field` type, the ones the repository takes); `list`
 * comes from `@InList` and `@Sortable`. Like `relationInfo`, a rule that never fails and gives only
 * its schema part; put once per field, whichever of the decorators come.
 */
export interface ListInfo {
  /** Puts the rule on a field of `@Filterable`, `@Sortable` or `@InList` (once per field). */
  decorate(context: ClassFieldDecoratorContext | ClassAccessorDecoratorContext): void;
  /** Sets the reader of the definitions (`filter-check.ts` sets it when it loads). */
  use(reader: ListReader): void;
}

class ListInfoImpl implements ListInfo {
  private _reader: ListReader | undefined;
  /** The fields that have the rule, by the metadata of their class. */
  private readonly _decorated = new WeakMap<DecoratorMetadataObject, Set<string>>();

  private readonly _rule = defineValidator<ListInfoOptions>({
    fqn: 'leyyo.entity.ListInfo',
    message: 'Is listed',
    check: () => undefined,
    properties: {
      'json-schema': (options, ctx) => {
        const parts = this._reader?.(ctx.owner, options.metadata, options.field);
        return parts === undefined || Object.keys(parts).length === 0
          ? {}
          : { [LEYYO_KEYWORD]: parts };
      },
    },
  });

  decorate(context: ClassFieldDecoratorContext | ClassAccessorDecoratorContext): void {
    const field = String(context.name);
    let fields = this._decorated.get(context.metadata);
    if (fields === undefined) {
      fields = new Set();
      this._decorated.set(context.metadata, fields);
    }
    if (fields.has(field)) {
      return;
    }
    fields.add(field);
    this._rule({ metadata: context.metadata, field })(undefined, context);
  }

  use(reader: ListReader): void {
    this._reader = reader;
  }
}

/** The rule that carries how a field is listed and filtered into JSON Schema. */
export const listInfo: ListInfo = new ListInfoImpl();
