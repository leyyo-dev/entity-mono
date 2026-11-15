import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';

/** The store could not be reached or did not answer in time; retrying later may help. */
@ErrorDef({
  message: 'Entity store {{store}} is unavailable ({{op}})',
  fqn: 'leyyo.entity.StoreUnavailableError',
})
export class StoreUnavailableError extends ServiceUnavailableError {}
