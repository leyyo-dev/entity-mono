import { ContentTooLargeError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The `copy` operations of a JSON Patch (RFC 6902) copy more than one patch may: each one can
 * double the document, so a few of them would fill the memory. Nothing is applied; params
 * `{ index, maxBytes }`, the operation that passed the limit (from 0) and the limit.
 * @see RFC 6902
 */
@ErrorDef(FQN, {
  message:
    'Operation {{index}} of the JSON Patch copies too much; a patch copies {{maxBytes}} bytes',
})
export class JsonPatchTooLargeError extends ContentTooLargeError {}
