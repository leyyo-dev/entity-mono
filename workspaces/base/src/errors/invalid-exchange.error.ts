import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** An exchange amount has no known currency or no finite amount. */
@ErrorDef(FQN, {
  message: '{{entity}}.{{field}} is not a valid exchange amount',
})
export class InvalidExchangeError extends UnprocessableContentError {}
