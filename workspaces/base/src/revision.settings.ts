import { Field, Settings } from '@leyyo/core';

/**
 * How an unconditional write (an `update` or `replace` without `revision`) meets a write that
 * came first: it reads the record again and tries again, up to `conflictRetries` times, waiting a
 * random time up to `retryDelayMs`, doubled per try and capped at `maxRetryDelayMs` (full
 * jitter), so writers that met together do not meet again:
 * `{ "leyyo.entity.RevisionSettings": { "conflictRetries": 5, "retryDelayMs": 20, "maxRetryDelayMs": 500 } }`.
 * A write that names its revision is never tried again: it fails at once with
 * `RevisionConflictError` (409).
 */
@Settings('leyyo.entity.RevisionSettings')
export class RevisionSettings {
  /** Tries after the first one; 0 fails at the first conflict. */
  @Field('leyyo.core.Integer')
  conflictRetries = 5;
  /** The longest wait before the first try again, in milliseconds. */
  @Field('leyyo.core.Integer')
  retryDelayMs = 20;
  /** The longest wait before any try again, in milliseconds. */
  @Field('leyyo.core.Integer')
  maxRetryDelayMs = 500;
}
