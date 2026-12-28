import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The worker stops: the running job ends between two records and its event is left for later. */
@ErrorDef(FQN, {
  message: 'The worker stops; the job of {{entity}} is left for later',
})
export class WorkerStoppedError extends ServiceUnavailableError {}
