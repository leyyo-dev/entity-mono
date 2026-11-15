import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';

/** The worker stops: the running job ends between two records and its event is left for later. */
@ErrorDef({
  message: 'The worker stops; the job of {{entity}} is left for later',
  fqn: 'leyyo.entity.WorkerStoppedError',
})
export class WorkerStoppedError extends ServiceUnavailableError {}
