import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The store gave a record at an older revision than the event that names it carries (a store or
 * replica behind the write). The event is failed so it is delivered again, never acted on with the
 * older record.
 */
@ErrorDef(FQN, {
  message:
    '{{entity}} {{id}} is read at revision {{read}}, behind its event ({{revision}}); it is tried again later',
})
export class RecordBehindError extends ConflictError {}
