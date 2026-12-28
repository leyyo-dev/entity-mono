import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A rollup asked by another service (`POST .../rollups`) for another value of an isolation than
 * the one the call itself carries, e.g. a machine token of one tenant asking for another's.
 */
@ErrorDef(FQN, {
  message: 'A rollup of {{entity}} is only for the {{isolation}} of the caller',
})
export class RollupIsolationDeniedError extends ForbiddenError {}
