import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** A report (its YAML or its request) cannot be read: `problem` says why. */
@ErrorDef(FQN, {
  message: 'The report is not valid: {{problem}}',
})
export class ReportSyntaxError extends UnprocessableContentError {}
