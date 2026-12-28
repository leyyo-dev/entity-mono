import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** A relation names a record that does not exist. */
@ErrorDef(FQN, {
  message: '{{entity}}.{{field}} refers to a missing record {{id}}',
})
export class RelationNotFoundError extends UnprocessableContentError {}
