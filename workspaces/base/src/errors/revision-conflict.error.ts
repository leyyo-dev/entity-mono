import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The record changed since the revision the caller read: params `{ entity, id, revision? }`,
 * `revision` the record's current one when it is known, so the caller can retry on it.
 */
@ErrorDef(FQN, {
  message: '{{entity}} {{id}} changed since it was read',
})
export class RevisionConflictError extends ConflictError {}
