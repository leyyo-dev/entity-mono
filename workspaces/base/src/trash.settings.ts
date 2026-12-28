import { Field, Settings } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * How long a record marked deleted waits before `purgeTrash` (`EntityWorker`, `EntityTrash`)
 * removes it from its store for good, and how often they look:
 * `{ "leyyo.entity.TrashSettings": { "retentionMs": 300000, "intervalMs": 60000 } }`. An entity
 * may keep its own `trashRetentionMs`. The wait is short: nothing here brings a marked record
 * back (`prd.11.5`), so it only has to outlast the reads and jobs that still name the record. A
 * product that keeps deleted records reads `record-trashed` and `record-removed` instead.
 */
@Settings(FQN)
export class TrashSettings {
  /** Milliseconds a marked record waits (5 minutes); 0 removes it at the next round. */
  @Field('leyyo.core.Integer')
  retentionMs = 300_000;
  /** The wait between purge rounds, in milliseconds (a minute). */
  @Field('leyyo.core.Integer')
  intervalMs = 60_000;
}
