import type { OutboxRelay } from '../index.ts';

/**
 * Hands what waits in the outbox to the relay's broker and handlers until nothing is left, for a
 * test that needs the events of its writes handled before it reads.
 * @param relay The relay of the test.
 * @param between Runs after every batch that sent events: a memory broker's `drain()`, so its
 * subscribers handle them before the next batch.
 */
export async function drainOutbox(
  relay: OutboxRelay,
  between?: () => Promise<void>,
): Promise<void> {
  while ((await relay.runOnce()) > 0) {
    await between?.();
  }
}
