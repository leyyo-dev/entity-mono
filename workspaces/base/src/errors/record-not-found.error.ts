import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** No live record of the entity has the id (or the unique value). */
@ErrorDef(FQN, { message: '{{entity}} {{id}} was not found' })
export class RecordNotFoundError extends NotFoundError {}
