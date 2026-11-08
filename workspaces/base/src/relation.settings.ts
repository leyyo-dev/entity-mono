import { Field, Settings } from '@leyyo/core';

/**
 * How relations are read: the size of one read of a target and the local pair cache of the
 * process, e.g. `{ "leyyo.entity.RelationSettings": { "pairCacheTtlMs": 600000 } }`.
 */
@Settings('leyyo.entity.RelationSettings')
export class RelationSettings {
  /** The most ids of one target read at once (`getMany`, `pairsOf`, `portionsOf`). */
  @Field('integer') partSize = 500;
  /** How long a pair stays in the local pair cache, in milliseconds; 0 turns the cache off. */
  @Field('integer') pairCacheTtlMs = 300_000;
  /** The most pairs the local pair cache keeps; the oldest go first. */
  @Field('integer') pairCacheMax = 10_000;
}
