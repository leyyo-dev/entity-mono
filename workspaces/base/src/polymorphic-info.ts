import { defineValidator, getFqn, type AnyClass } from '@leyyo/core';
import type { RelationRole } from '@leyyo/entity-types';

/** The one custom keyword of leyyo in JSON Schema; see `relation-info.ts`. */
const LEYYO_KEYWORD = 'x-leyyo';

/** What a polymorphic relation tells its schema. */
interface PolymorphicInfoOptions {
  readonly role: RelationRole;
  /** The entities a record may be of, when the list is closed. */
  readonly targets?: () => readonly (AnyClass | string)[];
}

/**
 * Writes a polymorphic relation into the JSON Schema of its field (entity-827):
 * `x-leyyo.polymorphic: { role, targets? }`, `targets` the FQNs of a closed list (open when
 * missing: every entity the service knows), so the OpenAPI document of a polymorphic parent lists
 * the entities its URN may name. Only a parent or a field with a closed list carries it. A rule
 * that never fails and gives only its schema part, like `relationInfo`.
 */
export interface PolymorphicInfo {
  /** Puts the rule on a polymorphic field. */
  decorate(
    context: ClassFieldDecoratorContext | ClassAccessorDecoratorContext,
    options: PolymorphicInfoOptions,
  ): void;
}

class PolymorphicInfoImpl implements PolymorphicInfo {
  private readonly _rule = defineValidator<PolymorphicInfoOptions>({
    fqn: 'leyyo.entity.PolymorphicInfo',
    message: 'Is a polymorphic relation',
    check: () => undefined,
    properties: {
      'json-schema': (options) => {
        // Read when the schema is built: the targets may be defined after the field.
        const targets = options
          .targets?.()
          .map((t) => (typeof t === 'string' ? t : (getFqn(t) ?? t.name)));
        return {
          [LEYYO_KEYWORD]: {
            polymorphic: {
              role: options.role,
              ...(targets === undefined ? {} : { targets }),
            },
          },
        };
      },
    },
  });

  decorate(
    context: ClassFieldDecoratorContext | ClassAccessorDecoratorContext,
    options: PolymorphicInfoOptions,
  ): void {
    this._rule(options)(undefined, context);
  }
}

/** The rule that carries a polymorphic relation (its role and targets) into JSON Schema. */
export const polymorphicInfo: PolymorphicInfo = new PolymorphicInfoImpl();
