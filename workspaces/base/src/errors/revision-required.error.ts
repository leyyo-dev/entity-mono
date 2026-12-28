import { ErrorDef, PreconditionRequiredError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A write of a caller that names no revision, on an entity or a route that requires one
 * (`@Entity({ requireRevision: true })`, `EntityApi(..., { requireRevision: true })` of
 * `@leyyo/entity-http`): nothing is written; params `{ entity, id }`. The client reads the record
 * (`GET /:id`, its `ETag`) and writes again with `If-Match` or `?revision`.
 * @see RFC 6585 3
 */
@ErrorDef(FQN, {
  message: 'A write of {{entity}} {{id}} must name the revision it read',
})
export class RevisionRequiredError extends PreconditionRequiredError {}
