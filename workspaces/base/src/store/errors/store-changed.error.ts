import { ConflictError, ErrorDef } from '@leyyo/core';

/** The record changed since it was read: its CAS does not match. */
@ErrorDef({
  message: 'Record {{key}} in {{collection}} changed since it was read',
  fqn: 'leyyo.entity.StoreChangedError',
})
export class StoreChangedError extends ConflictError {}
