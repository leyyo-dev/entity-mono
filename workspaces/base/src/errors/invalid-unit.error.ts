import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** A quantity of `@Units` has no unit of its kind or no finite quantity. */
@ErrorDef(FQN, {
  message: '{{entity}}.{{field}} is not a valid quantity of {{kind}}',
})
export class InvalidUnitError extends UnprocessableContentError {}
