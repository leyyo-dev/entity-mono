import { ErrorDef, UnprocessableContentError } from '@leyyo/core';

/** A report (its YAML or its request) cannot be read: `problem` says why. */
@ErrorDef({
  message: 'The report is not valid: {{problem}}',
  fqn: 'leyyo.entity.ReportSyntaxError',
})
export class ReportSyntaxError extends UnprocessableContentError {}
