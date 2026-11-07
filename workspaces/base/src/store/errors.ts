import {
  BaseError,
  ConflictError,
  ErrorDef,
  NotFoundError,
  ServiceUnavailableError,
} from '@leyyo/core';

/**
 * `insert` found a record with the key already, or a write broke a unique index: then the
 * index is in its params (`index`).
 */
@ErrorDef({
  message: 'Record {{key}} already exists in {{collection}}',
  fqn: 'leyyo.entity.StoreExistsError',
})
export class StoreExistsError extends ConflictError {}

/** The record changed since it was read: its CAS does not match. */
@ErrorDef({
  message: 'Record {{key}} in {{collection}} changed since it was read',
  fqn: 'leyyo.entity.StoreChangedError',
})
export class StoreChangedError extends ConflictError {}

/** `replace`, `patch` or `remove` found no record with the key. */
@ErrorDef({
  message: 'Record {{key}} does not exist in {{collection}}',
  fqn: 'leyyo.entity.StoreMissingError',
})
export class StoreMissingError extends NotFoundError {}

/** The store could not be reached or did not answer in time; retrying later may help. */
@ErrorDef({
  message: 'Entity store {{store}} is unavailable ({{op}})',
  fqn: 'leyyo.entity.StoreUnavailableError',
})
export class StoreUnavailableError extends ServiceUnavailableError {}

/** Any other failure of the store or its library. */
@ErrorDef({
  message: 'Entity store {{store}} failed ({{op}})',
  fqn: 'leyyo.entity.StoreFailedError',
})
export class StoreFailedError extends BaseError {}
