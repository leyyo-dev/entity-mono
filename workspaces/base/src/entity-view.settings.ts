import { Field, Settings } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * The views of the entities given at run time (entity-765): the views of `@EntityView` overridden
 * or added per entity FQN, `{ "leyyo.entity.EntityViewSettings": { "views": { "sales.Order":
 * { "card": { "fields": ["number", "total"], "orderBy": [{ "name": "createdAt", "direction":
 * "desc" }] } } } } }`; and whether the hub may change them (`entity.views-changed`), off by
 * default like the other channels of the entity area and read when the hub starts. A view with a
 * field the entity cannot list is skipped with a warning, and the last good one of its name stays.
 */
@Settings(FQN)
export class EntityViewSettings {
  /** The views by entity FQN, then by name; each `{ fields, orderBy? }`. */
  @Field('unknown')
  views: unknown = {};
  /** Whether the hub may change the views (`entity.views-changed`, `entity.views` at start). */
  @Field('boolean')
  canChangeFromHub = false;
}
