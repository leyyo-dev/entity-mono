import { ErrorDef, ForbiddenError } from '@leyyo/core';

/**
 * A read of a stored record as it is (`repo.raw`) without the permission `raw` of the entity
 * (`<entity FQN>:raw`, asked of `permissionCheck` of `@leyyo/core` with no fallback, so a service
 * without a security hook refuses it).
 */
@ErrorDef({
  message: 'Reading {{entity}} as stored needs the permission {{permission}}',
  fqn: 'leyyo.entity.RawDeniedError',
})
export class RawDeniedError extends ForbiddenError {}
