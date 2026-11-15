import { ConflictError, ErrorDef } from '@leyyo/core';

/**
 * `insert` found a record with the key already, or a write broke a unique index: then the
 * index is in its params (`index`).
 */
@ErrorDef({
  message: 'Record {{key}} already exists in {{collection}}',
  fqn: 'leyyo.entity.StoreExistsError',
})
export class StoreExistsError extends ConflictError {}
