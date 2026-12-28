import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** A record would become its own ancestor through its parent; params `{ record, parent }`. */
@ErrorDef(FQN, { message: 'The record {{record}} cannot be under {{parent}}: it is above it' })
export class RecordAclCycleError extends UnprocessableContentError {}
