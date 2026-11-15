import { ErrorDef, UnprocessableContentError } from '@leyyo/core';

/** The input has fields the entity does not declare, and the entity rejects them. */
@ErrorDef({
  message: '{{entity}} has no fields {{fields}}',
  fqn: 'leyyo.entity.UnknownFieldError',
})
export class UnknownFieldError extends UnprocessableContentError {}
