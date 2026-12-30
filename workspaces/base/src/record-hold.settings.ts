import { Field, Settings } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * The holds on records (`recordHolds`): whether the service takes them from the central application.
 * `{ "leyyo.entity.RecordHoldSettings": { "canHoldFromHub": true } }`, off by default like the other
 * commands of the hub and read when it starts. Once it is on, nothing is removed for good before
 * the holds are known.
 */
@Settings(FQN)
export class RecordHoldSettings {
  /** Whether the hub may hold records back from deletion. */
  @Field('boolean')
  canHoldFromHub = false;
}
