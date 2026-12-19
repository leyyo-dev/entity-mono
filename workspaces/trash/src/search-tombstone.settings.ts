import { Field, Settings } from '@leyyo/core';
import { FQN } from './namespace.ts';

/**
 * How long a tombstone of a record that left search is kept before `EntityTrash` deletes it:
 * `{ "leyyo.entity.trash.SearchTombstoneSettings": { "retentionDays": 7 } }`. A tombstone only
 * refuses the late documents of its record, so it has to outlive the longest wait of an event
 * that is delivered again (the retries of the broker, a dead letter topic played again), not the
 * trash: its age counts, whatever the retention of the trash is, and an entity without a trash
 * has tombstones too.
 */
@Settings(FQN.of('SearchTombstoneSettings'))
export class SearchTombstoneSettings {
  /** Days a tombstone is kept; 0 deletes every tombstone at the next round. */
  @Field('leyyo.core.Integer')
  retentionDays = 7;
}
