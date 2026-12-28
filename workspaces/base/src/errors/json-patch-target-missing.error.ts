import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * An operation of a JSON Patch (RFC 6902) names a location that does not exist: the member of a
 * `remove`, `replace`, or the `from` of a `move` or `copy`, the parent of an `add`, or an array
 * index past its end. Nothing is applied; params `{ index, path }`, the operation (from 0) and
 * the pointer it named.
 * @see RFC 6902
 */
@ErrorDef(FQN, {
  message: 'Operation {{index}} of the JSON Patch names {{path}}, which does not exist',
})
export class JsonPatchTargetMissingError extends UnprocessableContentError {}
