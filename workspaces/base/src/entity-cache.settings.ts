import { Field, Settings } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * The cache of the records: whether the repositories take `entity.clear-cache` of the hub
 * (`docs/hooks.md` 6.10 of leyyo/common-mono): `{ "leyyo.entity.EntityCacheSettings":
 * { "canClearFromHub": true } }`, off by default like the reader commands and read when the hub
 * starts; and how the clears a cache outage lost are kept and done again (design 13).
 */
@Settings(FQN)
export class EntityCacheSettings {
  /** Whether the hub may clear the cache of records. */
  @Field('boolean')
  canClearFromHub = false;
  /**
   * The most records per repository whose clear failed while the cache was unavailable and waits
   * to be done again; past it the oldest are dropped (and counted), their copies leave with the TTL.
   */
  @Field('leyyo.core.Integer')
  lostMax = 10_000;
  /**
   * The least time between two tries to do the lost clears again, in milliseconds; a try runs after
   * a cache call that succeeded, and on its own while a clear waits (then at least 100 ms apart, up
   * to 5 s while the cache stays down).
   */
  @Field('leyyo.core.Integer')
  replayIntervalMs = 1000;
}
