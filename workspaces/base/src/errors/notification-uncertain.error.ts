import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A notification may have reached its recipient although its channel failed (a timeout, a call
 * that broke once made). It is not sent again (422, so the outbox parks it at once); unparking it
 * sends it again.
 */
@ErrorDef(FQN, {
  message: 'A notification may have gone on the channel {{channel}}; it is not sent again',
})
export class NotificationUncertainError extends UnprocessableContentError {}
