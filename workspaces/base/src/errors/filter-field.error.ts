import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** A list filters or sorts by a field that does not allow it. */
@ErrorDef(FQN, {
  message: '{{entity}} cannot {{use}} by {{field}}',
})
export class FilterFieldError extends UnprocessableContentError {}
