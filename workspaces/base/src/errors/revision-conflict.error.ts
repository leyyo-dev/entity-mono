import { ConflictError, ErrorDef } from '@leyyo/core';

/** The record changed since the revision the caller read. */
@ErrorDef({
  message: '{{entity}} {{id}} changed since it was read',
  fqn: 'leyyo.entity.RevisionConflictError',
})
export class RevisionConflictError extends ConflictError {}
