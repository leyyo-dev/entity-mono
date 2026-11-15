import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';

/** The rates of a day are not available (yet) from the exchange rate source. */
@ErrorDef({
  message: 'No exchange rates of {{day}} for {{currency}}',
  fqn: 'leyyo.entity.ExchangeRateMissingError',
})
export class ExchangeRateMissingError extends ServiceUnavailableError {}
