import { Field, Settings } from '@leyyo/core';

/**
 * Whether the repositories take `entity.clear-cache` of the hub (`docs/hooks.md` 6.10 of
 * leyyo/common-mono): `{ "leyyo.entity.EntityCacheSettings": { "canClearFromHub": true } }`. Off by
 * default, like the reader commands; read when the hub starts.
 */
@Settings('leyyo.entity.EntityCacheSettings')
export class EntityCacheSettings {
  /** Whether the hub may clear the cache of records. */
  @Field('boolean') canClearFromHub = false;
}
