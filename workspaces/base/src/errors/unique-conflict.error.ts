import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** Another record of the isolation already has the value of a unique field. */
@ErrorDef(FQN, {
  message: 'Another {{entity}} has the same {{field}}',
})
export class UniqueConflictError extends ConflictError {}
