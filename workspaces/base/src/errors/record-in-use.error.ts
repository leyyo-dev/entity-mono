import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A caller's delete was refused, since a live record of another entity names the record through a
 * relation with `onDelete: 'restrict'`: params `{ entity, id, owner, field }`, `owner` the FQN of
 * that entity and `field` its relation. It never names the other record or counts them: the caller
 * may not see them, and they may be of another isolation.
 */
@ErrorDef(FQN, {
  message: '{{entity}} {{id}} is still named by {{owner}}.{{field}}',
})
export class RecordInUseError extends ConflictError {}
