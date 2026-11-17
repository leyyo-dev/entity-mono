import { Field, Settings } from '@leyyo/core';

/**
 * How relations are read: the size of one read of a target, the local pair cache of the process,
 * the shared pair cache and the pair events, e.g.
 * `{ "leyyo.entity.RelationSettings": { "pairCacheTtlMs": 600000, "sharedPairCache": "pairs" } }`.
 */
@Settings('leyyo.entity.RelationSettings')
export class RelationSettings {
  /** The most ids of one target read at once (`getMany`, `pairsOf`, `portionsOf`). */
  @Field('leyyo.core.Integer') partSize = 500;
  /** How long a pair stays in the local pair cache, in milliseconds; 0 turns the cache off. */
  @Field('leyyo.core.Integer') pairCacheTtlMs = 300_000;
  /** The most pairs the local pair cache keeps; the oldest go first. */
  @Field('leyyo.core.Integer') pairCacheMax = 10_000;
  /**
   * The cache connection of the shared pair cache (`cache.get(name)` of `@leyyo/cache`), read after
   * the local pair cache and before the pair source; empty (the default) for none. Each service
   * keeps its own prefix: the writer retires its own key, and every other service retires its own
   * when its `EntityPairListener` hears the record's `{entity}.pair-changed` (design 4.5).
   */
  @Field('string') sharedPairCache = '';
  /** How long a pair stays in the shared pair cache, in milliseconds. */
  @Field('leyyo.core.Integer') sharedPairCacheTtlMs = 600_000;
  /**
   * Whether a write that changes a record's pair (an update of a pair field, a trash, a remove;
   * never an insert) leaves a `{entity}.pair-changed` event in the outbox, so every pod of every
   * service holding its pairs clears its local and shared pair cache for the record, and whether
   * `EntityPairListener` consumes these topics (read at its `start` and whenever a pair source is
   * added). Off by default: the events need an outbox relay; a project turns it on in its settings.
   */
  @Field('boolean') pairEvents = false;
}
