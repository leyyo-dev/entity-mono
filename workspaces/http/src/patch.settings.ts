import { Field, Settings } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * Limits of the `PATCH` route of an entity:
 * `{ "leyyo.entity.http.PatchSettings": { "maxOperations": 100 } }`.
 */
@Settings(FQN)
export class PatchSettings {
  /**
   * The most operations a JSON Patch (`application/json-patch+json`) may hold; a longer one is
   * 413 (`JsonPatchTooLongError`) before any is checked or applied.
   */
  @Field('leyyo.core.Integer')
  maxOperations = 100;
}
