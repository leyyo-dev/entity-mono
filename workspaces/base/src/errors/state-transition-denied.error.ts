import { ConflictError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The change moves a field along a transition its `@Transitions` map does not have, from the
 * stored state to the new one: a `done` order back to `draft` (doc-203).
 */
@ErrorDef(FQN, {
  message: '{{entity}} {{id}} cannot move {{field}} from {{from}} to {{to}}',
})
export class StateTransitionDeniedError extends ConflictError {}
