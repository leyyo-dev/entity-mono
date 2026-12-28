import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A list filter or a report from the caller is not well formed: `problem` says why (an unknown
 * operator, the wrong number of values, a direction other than `asc` or `desc`, a regular
 * expression on a field that does not allow one, too many conditions or values).
 */
@ErrorDef(FQN, {
  message: '{{entity}} cannot use the filter: {{problem}}',
})
export class InvalidFilterError extends UnprocessableContentError {}
