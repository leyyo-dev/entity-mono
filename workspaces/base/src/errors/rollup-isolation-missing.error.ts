import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A rollup asked by another service (`POST .../rollups`) without a value for an isolation of the
 * counted entity: it would count the records of every tenant.
 */
@ErrorDef(FQN, {
  message: 'A rollup of {{entity}} needs a value for its isolation {{isolation}}',
})
export class RollupIsolationMissingError extends UnprocessableContentError {}
