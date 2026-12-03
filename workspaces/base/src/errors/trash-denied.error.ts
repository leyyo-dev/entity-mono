import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * A list of the trash (`repo.listTrash`) without the permission `trash` of the entity
 * (`<entity FQN>:trash`, asked of `permissionCheck` of `@leyyo/core` with no fallback, so a
 * service without a security hook refuses it).
 */
@ErrorDef(FQN, {
  message: 'Listing the trash of {{entity}} needs the permission {{permission}}',
})
export class TrashDeniedError extends ForbiddenError {}
