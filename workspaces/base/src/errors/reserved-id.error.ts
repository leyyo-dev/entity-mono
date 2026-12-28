import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * An insert outside a seed gave a reserved UUID as the id of a new record (`uuidTool.isReserved`
 * of `@leyyo/util-uuid`: `SYSTEM_USER = uuidTool.reserved(1)` and the like): those records are
 * written only by a seed step of `@leyyo/migrate`, so no client creates one. Reading one is fine.
 * Params `{ entity, id }`.
 */
@ErrorDef(FQN, {
  message: '{{id}} is a reserved id of {{entity}}: only a seed creates its record',
})
export class ReservedIdError extends ForbiddenError {}
