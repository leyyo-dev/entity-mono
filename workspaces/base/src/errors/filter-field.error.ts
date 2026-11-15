import { ErrorDef, UnprocessableContentError } from '@leyyo/core';

/** A list filters or sorts by a field that does not allow it. */
@ErrorDef({
  message: '{{entity}} cannot {{use}} by {{field}}',
  fqn: 'leyyo.entity.FilterFieldError',
})
export class FilterFieldError extends UnprocessableContentError {}
