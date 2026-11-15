import { ErrorDef, UnprocessableContentError } from '@leyyo/core';

/**
 * The value of a code field (`@Unique({ isCode: true })`) has the form of the entity's id (a UUID,
 * an integer), so a related value could not tell the two apart.
 */
@ErrorDef({
  message: '{{entity}}.{{field}} has the form of an id',
  fqn: 'leyyo.entity.InvalidCodeError',
})
export class InvalidCodeError extends UnprocessableContentError {}
