/** What `drainOutbox` runs: an outbox of `@leyyo/outbox` (`EntityOutbox`), or its relay. */
export interface DrainableOutbox {
  /** Sends one batch of the due messages; answers how many it sent. */
  runOnce(): Promise<number>;
}

/**
 * Hands what waits in the outbox to its broker or handlers until nothing is left, for a test that
 * needs the events of its writes handled before it reads. A batch takes the due events of a record
 * in order, so the events of one write usually go in one batch; a failed one holds the rest.
 * @param outbox The outbox of the test (`EntityOutbox.create().configure({ ... }).attach()`).
 * @param between Runs after every batch that sent events: a memory broker's `drain()`, so its
 * subscribers handle them before the next batch.
 */
export async function drainOutbox(
  outbox: DrainableOutbox,
  between?: () => Promise<void>,
): Promise<void> {
  while ((await outbox.runOnce()) > 0) {
    await between?.();
  }
}
