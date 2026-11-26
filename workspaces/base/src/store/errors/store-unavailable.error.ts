import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/** The store could not be reached or did not answer in time; retrying later may help. */
@ErrorDef(FQN, {
  message: 'Entity store {{store}} is unavailable ({{op}})',
})
export class StoreUnavailableError extends ServiceUnavailableError {}
