import type { BrokerBase } from '@leyyo/broker';
import { OUTBOX_EVENT_ID_HEADER, type OutboxMessage, type OutboxTarget } from '@leyyo/outbox';
import { ENTITY_TOPICS, type OutboxEvent, type OutboxHandler } from '../outbox.ts';

/** The payload of an event of a repository, as `EntityOutboxStore` hands it to the relay. */
interface EntityPayload {
  readonly key?: string;
  readonly data: OutboxEvent['data'];
  readonly dataVersion?: number;
}

/**
 * Sends the events of the repositories to a broker, or to handlers in the process when there is
 * no broker (`EntitySearchFeeder`, `EntityWorker`, one after the other in their order; each gets
 * the id of the event as `meta.eventId`, the id a broker gets as the header). To a
 * broker an event goes keyed by its record's URN with its id as the `event-id` header, and the
 * topic is made before its first event, since events may go out before any consumer made it: the
 * shared topics (`ENTITY_TOPICS`) at once, a topic of an entity when its first event goes.
 * @internal
 */
export class EntityOutboxTarget implements OutboxTarget {
  /** The topics made already. */
  private readonly _topics = new Set<string>();

  /**
   * @param _broker The broker by its name in `brokers` of `@leyyo/broker` (loaded with the first
   * event), or itself.
   * @param _handlers The handlers in the process, without a broker.
   */
  constructor(
    private readonly _broker: string | BrokerBase | undefined,
    private readonly _handlers: readonly OutboxHandler[] | undefined,
  ) {}

  /**
   *
   */
  async send(message: OutboxMessage): Promise<void> {
    const { key, data, dataVersion } = message.payload as EntityPayload;
    if (this._handlers !== undefined) {
      for (const handler of this._handlers) {
        await handler.handle(message.destination, data, { eventId: message.id });
      }
      return;
    }
    const broker = await this._brokerOf(message.connection);
    await this._ensure(broker, message.destination);
    await broker.publish(message.destination, {
      ...(key === undefined ? {} : { key }),
      data,
      dataVersion: dataVersion ?? 1,
      headers: { [OUTBOX_EVENT_ID_HEADER]: message.id },
    });
  }

  private async _brokerOf(connection: string): Promise<BrokerBase> {
    if (this._broker !== undefined && typeof this._broker !== 'string') {
      return this._broker;
    }
    const { brokers } = await import('@leyyo/broker');
    return brokers.get(this._broker ?? connection);
  }

  private async _ensure(broker: BrokerBase, topic: string): Promise<void> {
    if (this._topics.has(topic)) {
      return;
    }
    const topics = [
      ...new Set([...(this._topics.size === 0 ? Object.values(ENTITY_TOPICS) : []), topic]),
    ];
    await broker.ensureTopics(topics);
    topics.forEach((t) => this._topics.add(t));
  }
}
