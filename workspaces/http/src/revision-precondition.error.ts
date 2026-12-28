import { ErrorDef, PreconditionFailedError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * A write with `If-Match` found the record at another revision, or found none (RFC 9110 13.1.1):
 * nothing is written; params `{ entity, id, revision? }`, `revision` the record's current one
 * when it is known, which the answer also carries as its `ETag`; the client retries with that tag,
 * or reads the record again (`GET /:id`) when it has none.
 * @see RFC 9110
 */
@ErrorDef(FQN, {
  message: '{{entity}} {{id}} is not at the revision If-Match names',
})
export class RevisionPreconditionError extends PreconditionFailedError {}
