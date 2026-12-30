import { ErrorDef, LockedError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A caller's permanent delete was refused, since the record is held (`recordHolds`): params
 * `{ entity, id }`. It never names the case: who asks to delete need not know of it.
 */
@ErrorDef(FQN, {
  message: '{{entity}} {{id}} cannot be deleted for now',
})
export class RecordHeldError extends LockedError {}
