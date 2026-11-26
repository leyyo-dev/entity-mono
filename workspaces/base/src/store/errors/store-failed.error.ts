import { BaseError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/** Any other failure of the store or its library. */
@ErrorDef(FQN, {
  message: 'Entity store {{store}} failed ({{op}})',
})
export class StoreFailedError extends BaseError {}
