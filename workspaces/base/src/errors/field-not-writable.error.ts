import { BadRequestError, ErrorDef } from '@leyyo/core';

/**
 * A write gives another value to fields it may not change: system fields (`id`, `createdAt`, ...,
 * the isolation, `_*`) or `@Immutable` fields without the permission `set-immutable`.
 */
@ErrorDef({
  message: '{{entity}} {{id}} cannot change {{fields}}',
  fqn: 'leyyo.entity.FieldNotWritableError',
})
export class FieldNotWritableError extends BadRequestError {}
