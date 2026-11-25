import { ErrorDef, ForbiddenError } from '@leyyo/core';

/**
 * The state of the record does not allow the action now (`actionsOf` of its repository): an
 * approved invoice is not updated, a locked file is not deleted. The same rule leaves the action
 * out of `_actions`, so the user interface hides it.
 */
@ErrorDef({
  message: '{{entity}} {{id}} does not allow {{action}} now',
  fqn: 'leyyo.entity.RecordActionDeniedError',
})
export class RecordActionDeniedError extends ForbiddenError {}
