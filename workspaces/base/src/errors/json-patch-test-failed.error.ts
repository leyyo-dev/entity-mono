import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A `test` operation of a JSON Patch (RFC 6902 4.6) found another value, or none, at its path:
 * the record is not in the state the client assumed, so nothing is applied (409, the
 * "conflicting state" of RFC 5789 2.2). Params `{ index, path }`.
 * @see RFC 6902
 * @see RFC 5789
 */
@ErrorDef(FQN, {
  message: 'Operation {{index}} of the JSON Patch tested {{path}} and found another value',
})
export class JsonPatchTestFailedError extends ConflictError {}
