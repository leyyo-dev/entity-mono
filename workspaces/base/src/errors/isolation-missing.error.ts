import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The call has no value for an isolation of the entity, e.g. no tenant. */
@ErrorDef(FQN, {
  message: '{{entity}} needs the {{isolation}} of the caller',
})
export class IsolationMissingError extends ForbiddenError {}
