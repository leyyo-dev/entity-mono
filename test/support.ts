// Helpers the tests of every workspace share; each test file imports what it needs.
import { DeveloperError } from '@leyyo/core';

/** The code of the developer error `call` throws; `undefined` for anything else or nothing. */
export function codeOf(call: () => unknown): string | undefined {
  try {
    call();
  } catch (e) {
    return e instanceof DeveloperError ? e.code : undefined;
  }
  return undefined;
}

/** The `code` of what `call` rejects with; `undefined` when it resolves or the value has none. */
export function rejectedCodeOf(call: () => Promise<unknown>): Promise<unknown> {
  return call().then(
    () => undefined,
    (e: unknown) =>
      typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined,
  );
}
