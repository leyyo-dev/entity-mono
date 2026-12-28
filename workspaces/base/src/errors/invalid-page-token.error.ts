import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The page token of a list (`pageToken`) cannot be used: `problem` says why (it is not a page
 * token of a list, it was made for another sort or for other filters or another search, it came
 * with an offset, or the list is ordered by a search's relevance or is a report, which page by
 * offset only).
 * @see Google AIP-158
 */
@ErrorDef(FQN, {
  message: '{{entity}} cannot page by the page token: {{problem}}',
})
export class InvalidPageTokenError extends BadRequestError {}
