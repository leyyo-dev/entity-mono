import { Field, Settings } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * The erasure of a person (`erasure`): whether the service takes it from the central application.
 * `{ "leyyo.entity.ErasureSettings": { "canEraseFromHub": true } }`, off by default like the other
 * commands of the hub and read when it starts. `erasure.run` works without it.
 */
@Settings(FQN)
export class ErasureSettings {
  /** Whether the hub may ask for the erasure of a person. */
  @Field('boolean')
  canEraseFromHub = false;
}
