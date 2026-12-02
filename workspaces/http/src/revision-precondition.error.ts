import { ErrorDef, PreconditionFailedError } from '@leyyo/core';
import { FQN } from './namespace.ts';

/**
 * A write with `If-Match` found the record at another revision, or found none (RFC 9110 13.1.1):
 * nothing is written; params `{ entity, id }`. The client reads the record again (`GET /:id`, its
 * `ETag`) and retries with the new tag.
 * @see RFC 9110
 */
@ErrorDef(FQN, {
  message: '{{entity}} {{id}} is not at the revision If-Match names',
})
export class RevisionPreconditionError extends PreconditionFailedError {}
