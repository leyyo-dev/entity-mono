import { DeveloperError } from '@leyyo/core';
import type { BrokerBase } from '@leyyo/broker';
import { RECORD_DEFAULT_NAME } from '@leyyo/record';
import { outboxes, outboxTargets, type Outbox, type OutboxAttachOptions } from '@leyyo/outbox';
import { ENTITY_OUTBOX_COLLECTION, type OutboxHandler } from '../outbox.ts';
import { entitySchema } from '../entity-schema.ts';
import { EntityOutboxStore } from './entity-outbox-store.ts';
import { EntityOutboxTarget } from './entity-outbox-target.ts';

/** The name of the outbox of the repositories when `create` is given none. */
export const ENTITY_OUTBOX_NAME = 'main';

/** Where the events of the repositories wait and where they go, and the tuning of the relay. */
export interface EntityOutboxOptions extends Omit<OutboxAttachOptions, 'memory'> {
  /** The record store of the outbox collection; `main` when missing. */
  readonly store?: string;
  /** The outbox collection of the repositories (`outboxCollection`); `leyyo_broker_outbox` when missing. */
  readonly collection?: string;
  /**
   * The broker to publish to: its name in `brokers` of `@leyyo/broker` (loaded with the first
   * event), or itself.
   */
  readonly broker?: string | BrokerBase;
  /**
   * Without a broker: what handles the events in the process, one after the other in this order
   * (`EntitySearchFeeder`, `EntityWorker`). A rejection counts a failed try, a
   * `ServiceUnavailableError` stops the round uncounted, as with a broker.
   */
  readonly handlers?: readonly OutboxHandler[];
}

/**
 * The setup of the outbox of the repositories on the engine of `@leyyo/outbox` (entity-800): the
 * repositories write their events into their outbox collection in the transaction of the record,
 * and the relay of `@leyyo/outbox` sends them, in the order of each record's revisions.
 *
 * ```ts
 * EntityOutbox.create().configure({ broker: 'main' }).attach();
 * // without a broker: the events go to the feeder and the worker of this process
 * EntityOutbox.create().configure({ handlers: [feeder, worker] }).attach();
 * ```
 *
 * `OutboxHost` of `@leyyo/outbox` starts the relay with the application and stops it at drain;
 * `outboxes.get('main').tick(deadline)` sends without a loop, for a platform cron. The tuning
 * is `OutboxSettings` of `@leyyo/outbox`, overridden by the options.
 */
export class EntityOutbox {
  private _options: EntityOutboxOptions | undefined;

  private constructor(private readonly _name: string) {}

  /** Starts the setup of the outbox of a name (`main` by default, `ENTITY_OUTBOX_NAME`). */
  static create(name = ENTITY_OUTBOX_NAME): EntityOutbox {
    return new EntityOutbox(name);
  }

  /**
   * Names where the events wait and where they go.
   * @throws {DeveloperError} `leyyo.entity.outbox.configured` when called twice;
   * `leyyo.entity.outbox.invalid-target` without a broker and handlers, or with both.
   */
  configure(options: EntityOutboxOptions): this {
    if (this._options !== undefined) {
      throw new DeveloperError(
        'leyyo.entity.outbox.configured',
        `The entity outbox ${this._name} is configured`,
        { outbox: this._name, fix: 'Call configure once per setup.' },
      );
    }
    if ((options.broker === undefined) === (options.handlers === undefined)) {
      throw new DeveloperError(
        'leyyo.entity.outbox.invalid-target',
        'An entity outbox sends to a broker or to handlers in the process, one of them',
        {
          outbox: this._name,
          hasBroker: options.broker !== undefined,
          hasHandlers: options.handlers !== undefined,
          hint: 'The outbox publishes the events of the repositories to a broker, or (without one) hands them to handlers in the process; never both, never none.',
          fix: "Pass one of them: .configure({ broker: 'main' }) or .configure({ handlers: [feeder, worker] }).",
        },
      );
    }
    this._options = options;
    return this;
  }

  /**
   * Adds the outbox to `outboxes` and its target to `outboxTargets` (`entity:<name>`); the store
   * opens with the application.
   * @throws {DeveloperError} `leyyo.entity.outbox.not-configured` without `configure`, and the
   * errors of `outboxes.attach` and `outboxTargets.define`.
   */
  attach(): Outbox {
    const options = this._options;
    if (options === undefined) {
      throw new DeveloperError(
        'leyyo.entity.outbox.not-configured',
        `The entity outbox ${this._name} names no broker and no handlers`,
        {
          outbox: this._name,
          fix: `EntityOutbox.create('${this._name}').configure({ broker: 'main' }).attach()`,
        },
      );
    }
    const { store, collection, broker, handlers, ...relay } = options;
    const target = `entity:${this._name}`;
    const outbox = outboxes.attach(
      this._name,
      new EntityOutboxStore({
        outbox: this._name,
        ...(store === undefined ? {} : { store }),
        ...(collection === undefined ? {} : { collection }),
        route: { target, connection: typeof broker === 'string' ? broker : 'main' },
      }),
      relay,
    );
    outboxTargets.define(target, new EntityOutboxTarget(broker, handlers));
    // The relay reads the collection, so the schema step makes it (no outbox without a writer).
    entitySchema.useOutbox(store ?? RECORD_DEFAULT_NAME, collection ?? ENTITY_OUTBOX_COLLECTION);
    return outbox;
  }
}
