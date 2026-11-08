import { Field, Settings } from '@leyyo/core';

/**
 * How relations are read: the size of one read of a target, the local pair cache of the process,
 * the shared pair cache and the pair events, e.g.
 * `{ "leyyo.entity.RelationSettings": { "pairCacheTtlMs": 600000, "sharedPairCache": "pairs" } }`.
 */
@Settings('leyyo.entity.RelationSettings')
export class RelationSettings {
  /** The most ids of one target read at once (`getMany`, `pairsOf`, `portionsOf`). */
  @Field('integer') partSize = 500;
  /** How long a pair stays in the local pair cache, in milliseconds; 0 turns the cache off. */
  @Field('integer') pairCacheTtlMs = 300_000;
  /** The most pairs the local pair cache keeps; the oldest go first. */
  @Field('integer') pairCacheMax = 10_000;
  /**
   * The cache connection of the shared pair cache (`cache.get(name)` of `@leyyo/cache`), read after
   * the local pair cache and before the pair source; empty (the default) for none. Every service
   * that reads or writes the pairs of an entity names a connection with the same server and
   * prefix, since the writer deletes the key (design 4.5).
   */
  @Field('string') sharedPairCache = '';
  /** How long a pair stays in the shared pair cache, in milliseconds. */
  @Field('integer') sharedPairCacheTtlMs = 600_000;
  /**
   * Whether a write that changes a record's pair (a pair field, a trash, a remove) leaves an
   * `entity.pair-changed` event in the outbox, so every pod clears its local pair cache for the
   * record (`EntityPairListener`). Off by default: the events need an outbox relay.
   */
  @Field('boolean') pairEvents = false;
}
