import type { BrokerBase } from '@leyyo/broker';
import { ServiceUnavailableError } from '@leyyo/core';
import { OUTBOX_EVENT_ID_HEADER, type OutboxMessage, type OutboxTarget } from '@leyyo/outbox';
import { NotificationUncertainError } from '../errors/notification-uncertain.error.ts';
import { OutboxHandlerFailedError } from '../errors/outbox-handler-failed.error.ts';
import { WorkerStoppedError } from '../errors/worker-stopped.error.ts';
import { NOTIFICATION_TOPIC } from '../notifier.ts';
import { ENTITY_TOPICS, type OutboxEvent, type OutboxHandler } from '../outbox.ts';

/** The most events a failed handler keeps in mind. */
const DONE_MAX = 1000;

/** The payload of an event of a repository, as `EntityOutboxStore` hands it to the relay. */
interface EntityPayload {
  readonly key?: string;
  readonly data: OutboxEvent['data'];
  readonly dataVersion?: number;
}

/**
 * Sends the events of the repositories to a broker, or to handlers in the process when there is
 * no broker (`EntitySearchFeeder`, `EntityWorker`, one after the other in their order; one that
 * fails holds none of the others back, and only it runs again with the event; each gets
 * the id of the event as `meta.eventId`, the id a broker gets as the header). To a
 * broker an event goes keyed by its record's URN with its id as the `event-id` header, and the
 * topic is made before its first event, since events may go out before any consumer made it: the
 * shared topics (`ENTITY_TOPICS`) at once, a topic of an entity when its first event goes.
 * @internal
 */
export class EntityOutboxTarget implements OutboxTarget {
  /** The topics made already. */
  private readonly _topics = new Set<string>();
  /** The handlers that did an event another handler failed, by event id. */
  private readonly _done = new Map<string, Set<OutboxHandler>>();

  /**
   * @param _broker The broker by its name in `brokers` of `@leyyo/broker` (loaded with the first
   * event), or itself.
   * @param _handlers The handlers in the process, without a broker.
   */
  constructor(
    private readonly _broker: string | BrokerBase | undefined,
    private readonly _handlers: readonly OutboxHandler[] | undefined,
  ) {}

  /** Hands an event to the handlers, or publishes it to the broker. */
  async send(message: OutboxMessage): Promise<void> {
    const { key, data, dataVersion } = message.payload as EntityPayload;
    if (this._handlers !== undefined) {
      await this._handle(this._handlers, message, data);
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

  /** Gives the event to every handler that has not done it yet; `_failureOf` says what is thrown. */
  private async _handle(
    handlers: readonly OutboxHandler[],
    message: OutboxMessage,
    data: OutboxEvent['data'],
  ): Promise<void> {
    const done = this._done.get(message.id) ?? new Set<OutboxHandler>();
    const failures = new Map<OutboxHandler, unknown>();
    for (const handler of handlers) {
      if (done.has(handler)) {
        continue;
      }
      try {
        await handler.handle(message.destination, data, { eventId: message.id });
        done.add(handler);
      } catch (e) {
        failures.set(handler, e);
      }
    }
    this._done.delete(message.id);
    if (failures.size === 0) {
      return;
    }
    // Remembered in this process only: after a restart, or on another pod, a handler may see an
    // event again, as with any outbox.
    this._done.set(message.id, done);
    const [oldest] = this._done.keys();
    if (this._done.size > DONE_MAX && oldest !== undefined) {
      this._done.delete(oldest);
    }
    throw this._failureOf(handlers, failures, message.destination);
  }

  /**
   * What the relay hears of the failures. A 503 tells it that the whole target is down: it holds
   * every event and counts no try. That is so only when the worker stops, or when every handler
   * that acts on the topic (`OutboxHandler.handles`) is unavailable for one reason (the same error
   * of the same connection); a channel of the
   * notifier is never the whole target. Any other 503 is the failure of one handler, a try of this
   * event. A 503 goes before a failure that would park the event, since it may heal; only a
   * notification that may have gone goes before all, or its handler would send it again.
   */
  private _failureOf(
    handlers: readonly OutboxHandler[],
    failures: ReadonlyMap<OutboxHandler, unknown>,
    topic: string,
  ): unknown {
    const errors = [...failures.values()];
    const isDown =
      topic !== NOTIFICATION_TOPIC &&
      handlers.every((h) => failures.has(h) || h.handles?.(topic) === false) &&
      new Set(errors.map((e) => this._reasonOf(e))).size === 1;
    const final = errors.find(
      (e) => e instanceof NotificationUncertainError || e instanceof WorkerStoppedError,
    );
    if (final !== undefined) {
      return final;
    }
    for (const [handler, e] of failures) {
      if (e instanceof ServiceUnavailableError) {
        return isDown
          ? e
          : OutboxHandlerFailedError.from(e, { handler: handler.constructor.name, topic });
      }
    }
    return errors[0];
  }

  /** Why a handler is unavailable: the error and its connection; unlike any other when it is not. */
  private _reasonOf(e: unknown): unknown {
    return e instanceof ServiceUnavailableError
      ? JSON.stringify([e.name, e.params['driver'], e.params['connection']])
      : e;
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
