import { BadGatewayError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * One handler of the outbox could not reach what it needs (its 503 is the cause). No 503 itself:
 * the relay would take the whole target for down and try the event for ever, uncounted.
 */
@ErrorDef(FQN, {
  message: 'The outbox handler {{handler}} is unavailable for an event of {{topic}}',
  internalParams: ['handler', 'topic'],
})
export class OutboxHandlerFailedError extends BadGatewayError {}
