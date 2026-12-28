import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The rates of a day are not available (yet) from the exchange rate source. */
@ErrorDef(FQN, {
  message: 'No exchange rates of {{day}} for {{currency}}',
})
export class ExchangeRateMissingError extends ServiceUnavailableError {}
