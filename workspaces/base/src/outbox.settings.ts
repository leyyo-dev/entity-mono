import { Field, Settings } from '@leyyo/core';

/**
 * How `OutboxRelay` moves events to the broker; changeable while it runs, like `WorkerSettings`:
 * `{ "leyyo.entity.OutboxSettings": { "batchSize": 50 } }`.
 */
@Settings('leyyo.entity.OutboxSettings')
export class OutboxSettings {
  /** Events per round; at least 1. */
  @Field('leyyo.core.Integer')
  batchSize = 100;
  /** The wait after a round that found less than a batch, in milliseconds. */
  @Field('leyyo.core.Integer')
  intervalMs = 1000;
  /**
   * The failures of one event before it is parked (`parkedAt`, logged as an error), so the events
   * after it flow; at least 1. An unavailable broker or handler (503) is no failure of the event.
   */
  @Field('leyyo.core.Integer')
  maxAttempts = 10;
  /**
   * The wait before a failed event is tried again, in milliseconds; it doubles with every failure,
   * up to 5 minutes.
   */
  @Field('leyyo.core.Integer')
  retryMs = 1000;
  /**
   * How long a relay holds an event it sends, in milliseconds: it claims the event in the outbox
   * first, so another relay neither sends it at the same time nor passes it with a later event of
   * its record. Longer than any send takes; a relay that died holds its event until the claim ends,
   * then another relay sends it again.
   */
  @Field('leyyo.core.Integer')
  leaseMs = 60_000;
}
