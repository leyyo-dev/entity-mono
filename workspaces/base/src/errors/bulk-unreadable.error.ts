import { ErrorDef, InternalServerError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A job one event started left out records that cannot be read (a payload that does not open, an
 * `upgrades` function that throws), after it handled every other one; `count` says how many, the
 * log their ids, and the first of their errors is the cause. The event is failed, so it is tried
 * again and then parked: nothing else would come back to those records.
 */
@ErrorDef(FQN, {
  message: '{{count}} records of {{entity}} cannot be read; their event is tried again later',
})
export class BulkUnreadableError extends InternalServerError {}
