import { ContentTooLargeError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * A JSON Patch (RFC 6902) sent to the `PATCH` route of an entity holds more operations than
 * `PatchSettings.maxOperations` allows: nothing is checked or applied; params `{ count, max }`.
 * @see RFC 6902
 */
@ErrorDef(FQN, {
  message: 'The JSON Patch holds {{count}} operations; at most {{max}} are taken',
})
export class JsonPatchTooLongError extends ContentTooLargeError {}
