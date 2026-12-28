import { ErrorDef, UnsupportedMediaTypeError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * A `PATCH` of an entity came with a body of a media type it does not take (RFC 5789 2.2): nothing
 * is written; params `{ mediaType, accepted }`. It takes `application/merge-patch+json` (RFC 7396),
 * `application/json-patch+json` (RFC 6902) and `application/json`. The answer names them in
 * `Accept-Patch`.
 * @see RFC 5789
 * @see RFC 7396
 * @see RFC 6902
 */
@ErrorDef(FQN, {
  message: 'PATCH takes no {{mediaType}} body; send one of {{accepted}}',
})
export class PatchMediaTypeError extends UnsupportedMediaTypeError {}
