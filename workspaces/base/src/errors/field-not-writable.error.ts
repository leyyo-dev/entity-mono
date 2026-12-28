import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A write gives another value to fields it may not change: system fields (`id`, `createdAt`, ...,
 * the isolation, `_*`) or `@Immutable` fields without the permission `set-immutable`.
 */
@ErrorDef(FQN, {
  message: '{{entity}} {{id}} cannot change {{fields}}',
})
export class FieldNotWritableError extends BadRequestError {}
