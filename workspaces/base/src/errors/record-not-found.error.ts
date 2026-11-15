import { ErrorDef, NotFoundError } from '@leyyo/core';

/** No live record of the entity has the id (or the unique value). */
@ErrorDef({ message: '{{entity}} {{id}} was not found', fqn: 'leyyo.entity.RecordNotFoundError' })
export class RecordNotFoundError extends NotFoundError {}
