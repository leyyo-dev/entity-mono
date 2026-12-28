import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The input has fields the entity does not declare, and the entity rejects them. */
@ErrorDef(FQN, {
  message: '{{entity}} has no fields {{fields}}',
})
export class UnknownFieldError extends UnprocessableContentError {}
