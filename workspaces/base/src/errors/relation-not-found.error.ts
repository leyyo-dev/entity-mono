import { ErrorDef, UnprocessableContentError } from '@leyyo/core';

/** A relation names a record that does not exist. */
@ErrorDef({
  message: '{{entity}}.{{field}} refers to a missing record {{id}}',
  fqn: 'leyyo.entity.RelationNotFoundError',
})
export class RelationNotFoundError extends UnprocessableContentError {}
