import { ConflictError, ErrorDef } from '@leyyo/core';

/** Another record of the isolation already has the value of a unique field. */
@ErrorDef({
  message: 'Another {{entity}} has the same {{field}}',
  fqn: 'leyyo.entity.UniqueConflictError',
})
export class UniqueConflictError extends ConflictError {}
