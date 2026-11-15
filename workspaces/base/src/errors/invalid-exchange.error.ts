import { ErrorDef, UnprocessableContentError } from '@leyyo/core';

/** An exchange amount has no known currency or no finite amount. */
@ErrorDef({
  message: '{{entity}}.{{field}} is not a valid exchange amount',
  fqn: 'leyyo.entity.InvalidExchangeError',
})
export class InvalidExchangeError extends UnprocessableContentError {}
