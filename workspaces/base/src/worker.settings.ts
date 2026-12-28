import { Field, Settings } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * How `EntityWorker` runs its bulk jobs; the application's `assets/settings/default.json` (in
 * Kubernetes its ConfigMap) or OTA may change them while it runs:
 * `{ "leyyo.entity.WorkerSettings": { "batchSize": 200, "pauseMs": 50 } }`.
 */
@Settings(FQN)
export class WorkerSettings {
  /** Records per batch; at least 1. */
  @Field('leyyo.core.Integer')
  batchSize = 500;
  /** The wait between batches, in milliseconds, so a large job stays light. */
  @Field('leyyo.core.Integer')
  pauseMs = 0;
}
