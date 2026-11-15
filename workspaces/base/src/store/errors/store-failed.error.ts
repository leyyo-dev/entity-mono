import { BaseError, ErrorDef } from '@leyyo/core';

/** Any other failure of the store or its library. */
@ErrorDef({
  message: 'Entity store {{store}} failed ({{op}})',
  fqn: 'leyyo.entity.StoreFailedError',
})
export class StoreFailedError extends BaseError {}
