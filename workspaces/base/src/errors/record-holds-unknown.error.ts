import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A permanent delete was refused, since the service takes holds from the central application
 * (`RecordHoldSettings.canHoldFromHub`) and has not got them yet: params `{ entity, id }`.
 */
@ErrorDef(FQN, {
  message: '{{entity}} {{id}} cannot be deleted before the holds are known',
})
export class RecordHoldsUnknownError extends ServiceUnavailableError {}
