import { ConflictError, ErrorDef } from '@leyyo/core';

/**
 * A bulk job of the worker cannot go on: its batches met only records written meanwhile (six times
 * in a row), or it left more records aside than it can keep track of. The job fails and its event
 * is tried again later.
 */
@ErrorDef({
  message: 'A bulk job of {{entity}} cannot go on; it is tried again later',
  fqn: 'leyyo.entity.BulkStalledError',
})
export class BulkStalledError extends ConflictError {}
