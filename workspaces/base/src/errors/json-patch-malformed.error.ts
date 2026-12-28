import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A JSON Patch document (RFC 6902) is not well formed: no array, an operation without a valid
 * `op`, `path`, `from` or `value`, a JSON Pointer (RFC 6901) with a broken escape, a segment that
 * could reach a prototype (`__proto__`, `constructor`, `prototype`), a `move` into its own child
 * or a `remove` of the whole document. Nothing is applied; params `{ at }`, the place in the
 * document (`$[2].path`). A malformed patch document is 400 (RFC 5789 2.2).
 * @see RFC 6902
 * @see RFC 5789
 */
@ErrorDef(FQN, {
  message: 'The JSON Patch is malformed at {{at}}',
})
export class JsonPatchMalformedError extends BadRequestError {}
