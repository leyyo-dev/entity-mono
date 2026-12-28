import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A write would store a record the caller may not act on (the query filter of the call, e.g. the
 * record rules of `@leyyo/security`): an insert outside the caller's boundaries or classifications,
 * or an update that moves a record out of the caller's reach.
 */
@ErrorDef(FQN, {
  message: '{{entity}} {{id}} would be out of the reach of the caller',
})
export class RecordOutOfReachError extends ForbiddenError {}
