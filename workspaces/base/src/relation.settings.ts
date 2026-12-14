import { Field, Settings } from '@leyyo/core';

/**
 * How relations are read: the size of one read of a target, the local lookup cache of the process,
 * the shared lookup cache and the lookup events, e.g.
 * `{ "leyyo.entity.RelationSettings": { "lookupCacheTtlMs": 600000, "sharedLookupCache": "lookups" } }`.
 */
@Settings('leyyo.entity.RelationSettings')
export class RelationSettings {
  /** The most ids of one target read at once (`getMany`, `lookupsOf`, `refsOf`). */
  @Field('leyyo.core.Integer')
  partSize = 500;
  /** How long a lookup stays in the local lookup cache, in milliseconds; 0 turns the cache off. */
  @Field('leyyo.core.Integer')
  lookupCacheTtlMs = 300_000;
  /** The most lookups the local lookup cache keeps; the oldest go first. */
  @Field('leyyo.core.Integer')
  lookupCacheMax = 10_000;
  /**
   * The cache connection of the shared lookup cache (`cache.get(name)` of `@leyyo/cache`), read after
   * the local lookup cache and before the lookup source; empty (the default) for none. Each service
   * keeps its own prefix: the writer retires its own key, and every other service retires its own
   * when its `EntityLookupListener` hears the record's `{entity}.lookup-changed` (design 4.5).
   */
  @Field('string')
  sharedLookupCache = '';
  /** How long a lookup stays in the shared lookup cache, in milliseconds. */
  @Field('leyyo.core.Integer')
  sharedLookupCacheTtlMs = 600_000;
  /**
   * How long "not found" stays in the local and the shared lookup cache, in milliseconds (`cas.1.5`);
   * 0 keeps no missing records. A record that is gone (removed, trashed, never there) is then not
   * read again for every view that names it; its insert or recover clears the entry.
   */
  @Field('leyyo.core.Integer')
  lookupMissTtlMs = 300_000;
  /**
   * Whether a write that changes a record's lookup (an update of a lookup field, a trash, a remove,
   * a recover, and an insert of an entity with given ids, whose id may be cached as missing) leaves a `{entity}.lookup-changed` event in the outbox, so every pod of every
   * service holding its lookups clears its local and shared lookup cache for the record, and whether
   * `EntityLookupListener` consumes these topics (read at its `start` and whenever a lookup source is
   * added). Off by default: the events need an outbox relay; a project turns it on in its settings.
   */
  @Field('boolean')
  lookupEvents = false;
}
