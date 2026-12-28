import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A record would move while it, or its new parent, is still moving (the records below are being
 * rewritten); the move waits until that one is finished; params `{ record, from, to }`.
 */
@ErrorDef(FQN, {
  message: 'The record {{record}} cannot move from {{from}} to {{to}} while a move runs there',
})
export class RecordAclMoveError extends ConflictError {}
