import { ErrorDef, UnprocessableContentError } from '@leyyo/core';

/** A relation or enum value is not `{ id }` (or `{ id }[]`), or the enum has no such key. */
@ErrorDef({
  message: '{{entity}}.{{field}} is not a valid portion',
  fqn: 'leyyo.entity.InvalidPortionError',
})
export class InvalidPortionError extends UnprocessableContentError {}
