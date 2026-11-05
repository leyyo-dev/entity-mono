import { Field, Settings } from '@leyyo/core';

/**
 * How `OutboxRelay` moves events to the broker; changeable while it runs, like `WorkerSettings`:
 * `{ "leyyo.entity.OutboxSettings": { "batchSize": 50 } }`.
 */
@Settings('leyyo.entity.OutboxSettings')
export class OutboxSettings {
  /** Events per round; at least 1. */
  @Field('integer') batchSize = 100;
  /** The wait after a round that found less than a batch, in milliseconds. */
  @Field('integer') intervalMs = 1000;
}
