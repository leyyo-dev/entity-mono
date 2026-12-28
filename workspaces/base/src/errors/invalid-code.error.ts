import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The value of a code field (`@Unique({ isCode: true })`) has the form of the entity's id (a UUID,
 * an integer), so a related value could not tell the two apart.
 */
@ErrorDef(FQN, {
  message: '{{entity}}.{{field}} has the form of an id',
})
export class InvalidCodeError extends UnprocessableContentError {}
