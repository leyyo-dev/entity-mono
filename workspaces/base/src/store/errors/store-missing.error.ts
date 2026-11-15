import { ErrorDef, NotFoundError } from '@leyyo/core';

/** `replace`, `patch` or `remove` found no record with the key. */
@ErrorDef({
  message: 'Record {{key}} does not exist in {{collection}}',
  fqn: 'leyyo.entity.StoreMissingError',
})
export class StoreMissingError extends NotFoundError {}
