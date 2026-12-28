import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A read of a stored record as it is (`repo.raw`) without the permission `raw` of the entity
 * (`<entity FQN>:raw`, asked of `permissionCheck` of `@leyyo/core` with no fallback, so a service
 * without a security hook refuses it).
 */
@ErrorDef(FQN, {
  message: 'Reading {{entity}} as stored needs the permission {{permission}}',
})
export class RawDeniedError extends ForbiddenError {}
