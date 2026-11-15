import { ErrorDef, ForbiddenError } from '@leyyo/core';

/** The call has no value for an isolation of the entity, e.g. no tenant. */
@ErrorDef({
  message: '{{entity}} needs the {{isolation}} of the caller',
  fqn: 'leyyo.entity.IsolationMissingError',
})
export class IsolationMissingError extends ForbiddenError {}
