import { Field, Settings } from '@leyyo/core';

/**
 * How long trashed records wait before `EntityWorker` removes them for good, and how often it
 * looks: `{ "leyyo.entity.TrashSettings": { "retentionDays": 30, "intervalMs": 3600000 } }`. An
 * entity may keep its own `trashRetentionDays`.
 */
@Settings('leyyo.entity.TrashSettings')
export class TrashSettings {
  /** Days a trashed record waits; 0 removes it at the next round. */
  @Field('leyyo.core.Integer')
  retentionDays = 30;
  /** The wait between purge rounds, in milliseconds. */
  @Field('leyyo.core.Integer')
  intervalMs = 3_600_000;
}
