import {
  BadRequestError,
  ConflictError,
  ErrorDef,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  UnprocessableContentError,
} from '@leyyo/core';

/**
 * A write gives another value to fields it may not change: system fields (`id`, `createdAt`, ...,
 * the isolation, `_*`) or `@Immutable` fields without the permission `set-immutable`.
 */
@ErrorDef({
  message: '{{entity}} {{id}} cannot change {{fields}}',
  fqn: 'leyyo.entity.FieldNotWritableError',
})
export class FieldNotWritableError extends BadRequestError {}

/** No live record of the entity has the id (or the unique value). */
@ErrorDef({ message: '{{entity}} {{id}} was not found', fqn: 'leyyo.entity.RecordNotFoundError' })
export class RecordNotFoundError extends NotFoundError {}

/** Another record of the isolation already has the value of a unique field. */
@ErrorDef({
  message: 'Another {{entity}} has the same {{field}}',
  fqn: 'leyyo.entity.UniqueConflictError',
})
export class UniqueConflictError extends ConflictError {}

/** The record changed since the revision the caller read. */
@ErrorDef({
  message: '{{entity}} {{id}} changed since it was read',
  fqn: 'leyyo.entity.RevisionConflictError',
})
export class RevisionConflictError extends ConflictError {}

/** A relation names a record that does not exist. */
@ErrorDef({
  message: '{{entity}}.{{field}} refers to a missing record {{id}}',
  fqn: 'leyyo.entity.RelationNotFoundError',
})
export class RelationNotFoundError extends UnprocessableContentError {}

/** A relation or enum value is not `{ id }` (or `{ id }[]`), or the enum has no such key. */
@ErrorDef({
  message: '{{entity}}.{{field}} is not a valid portion',
  fqn: 'leyyo.entity.InvalidPortionError',
})
export class InvalidPortionError extends UnprocessableContentError {}

/**
 * The value of a code field (`@Unique({ isCode: true })`) has the form of the entity's id (a UUID,
 * an integer), so a related value could not tell the two apart.
 */
@ErrorDef({
  message: '{{entity}}.{{field}} has the form of an id',
  fqn: 'leyyo.entity.InvalidCodeError',
})
export class InvalidCodeError extends UnprocessableContentError {}

/** The input has fields the entity does not declare, and the entity rejects them. */
@ErrorDef({
  message: '{{entity}} has no fields {{fields}}',
  fqn: 'leyyo.entity.UnknownFieldError',
})
export class UnknownFieldError extends UnprocessableContentError {}

/** A list filters or sorts by a field that does not allow it. */
@ErrorDef({
  message: '{{entity}} cannot {{use}} by {{field}}',
  fqn: 'leyyo.entity.FilterFieldError',
})
export class FilterFieldError extends UnprocessableContentError {}

/**
 * A list filter or a report from the caller is not well formed: `problem` says why (an unknown
 * operator, the wrong number of values, a direction other than `asc` or `desc`, a regular
 * expression on a field that does not allow one, too many conditions or values).
 */
@ErrorDef({
  message: '{{entity}} cannot use the filter: {{problem}}',
  fqn: 'leyyo.entity.InvalidFilterError',
})
export class InvalidFilterError extends UnprocessableContentError {}

/** A report (its YAML or its request) cannot be read: `problem` says why. */
@ErrorDef({
  message: 'The report is not valid: {{problem}}',
  fqn: 'leyyo.entity.ReportSyntaxError',
})
export class ReportSyntaxError extends UnprocessableContentError {}

/** The call has no value for an isolation of the entity, e.g. no tenant. */
@ErrorDef({
  message: '{{entity}} needs the {{isolation}} of the caller',
  fqn: 'leyyo.entity.IsolationMissingError',
})
export class IsolationMissingError extends ForbiddenError {}

/** An exchange amount has no known currency or no finite amount. */
@ErrorDef({
  message: '{{entity}}.{{field}} is not a valid exchange amount',
  fqn: 'leyyo.entity.InvalidExchangeError',
})
export class InvalidExchangeError extends UnprocessableContentError {}

/** The rates of a day are not available (yet) from the exchange rate source. */
@ErrorDef({
  message: 'No exchange rates of {{day}} for {{currency}}',
  fqn: 'leyyo.entity.ExchangeRateMissingError',
})
export class ExchangeRateMissingError extends ServiceUnavailableError {}

/**
 * A bulk job of the worker cannot go on: its batches met only records written meanwhile (six times
 * in a row), or it left more records aside than it can keep track of. The job fails and its event
 * is tried again later.
 */
@ErrorDef({
  message: 'A bulk job of {{entity}} cannot go on; it is tried again later',
  fqn: 'leyyo.entity.BulkStalledError',
})
export class BulkStalledError extends ConflictError {}

/** The worker stops: the running job ends between two records and its event is left for later. */
@ErrorDef({
  message: 'The worker stops; the job of {{entity}} is left for later',
  fqn: 'leyyo.entity.WorkerStoppedError',
})
export class WorkerStoppedError extends ServiceUnavailableError {}
