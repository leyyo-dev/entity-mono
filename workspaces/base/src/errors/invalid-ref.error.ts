import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** A relation or enum value is not `{ id }` (or `{ id }[]`), or the enum has no such key. */
@ErrorDef(FQN, {
  message: '{{entity}}.{{field}} is not a valid ref',
})
export class InvalidRefError extends UnprocessableContentError {}
