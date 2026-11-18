import { ErrorDef, ForbiddenError } from '@leyyo/core';

/**
 * A read across isolations (`repo.across()`) without the permission `across` of the entity
 * (`<entity FQN>:across`, asked of `permissionCheck` of `@leyyo/core` with no fallback, so a
 * service without a security hook refuses it).
 */
@ErrorDef({
  message: 'Reading {{entity}} across isolations needs the permission {{permission}}',
  fqn: 'leyyo.entity.AcrossDeniedError',
})
export class AcrossDeniedError extends ForbiddenError {}
