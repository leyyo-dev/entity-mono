import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/** The record changed since the revision the caller read. */
@ErrorDef(FQN, {
  message: '{{entity}} {{id}} changed since it was read',
})
export class RevisionConflictError extends ConflictError {}
