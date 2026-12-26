import { contractNames, DeveloperError, type AnyClass } from '@leyyo/core';
import { EntityEventItems, type EntityEvent } from './entity-event.ts';

/** The suffix of an entity's lookup topic: `{entity}.lookup-changed`. */
export const LOOKUP_CHANGED_SUFFIX = '.lookup-changed';

/** A segment of a broker topic (the leyyo rule `nam.9.1`): lowercase kebab-case. */
const SEGMENT = '[a-z0-9]+(-[a-z0-9]+)*';
/** The key of an FQN that gives valid topics: dotted segments. */
const TOPIC_KEY = new RegExp(`^${SEGMENT}(\\.${SEGMENT})*$`);
/** Topics of Leyyo itself; the broker refuses them to applications. */
const LEYYO_PREFIX = 'leyyo.';

/**
 * Names derived from an entity's FQN, the same in every service: the shared lookup cache keys, the
 * lookup topics and the event topics use them.
 */
class EntityNames {
  /**
   * The FQN with each part in lowercase kebab-case:
   * `velo.catalog.OrderLine` -> `velo.catalog.order-line`.
   */
  key(fqn: string): string {
    return fqn
      .split('.')
      .map((part) =>
        part
          .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
          .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
          .toLowerCase(),
      )
      .join('.');
  }

  /**
   * Refuses an FQN whose topics a broker would refuse: its key (`key`) must be dotted lowercase
   * kebab-case segments (no `_`, `$` or other signs) and must not start with `leyyo.` (the
   * broker's own topics). Checked when a repository is made and when a remote is registered, so
   * an event of such an entity never stops the outbox relay's round.
   * @param fqn The FQN of the entity.
   * @param isLeyyoAllowed Lets the FQN start with `leyyo.`: only for an entity a leyyo package
   * ships (`leyyoOwned` of the repository options).
   * @throws {DeveloperError} `leyyo.entity.invalid-topic-fqn`.
   */
  assertTopics(fqn: string, isLeyyoAllowed = false): void {
    const key = this.key(fqn);
    if (TOPIC_KEY.test(key) && (isLeyyoAllowed || !key.startsWith(LEYYO_PREFIX))) {
      return;
    }
    const isLeyyo = key.startsWith(LEYYO_PREFIX);
    throw new DeveloperError(
      'leyyo.entity.invalid-topic-fqn',
      isLeyyo
        ? `${fqn} starts with leyyo., whose topics are Leyyo's own`
        : `${fqn} gives the topic ${this.lookupTopic(fqn)}, which a broker refuses`,
      {
        entity: fqn,
        topic: this.lookupTopic(fqn),
        hint: 'The events of an entity go to topics named after its FQN ({entity}.lookup-changed, {entity}.record-trashed); a topic is dotted lowercase kebab-case, and topics starting with leyyo. are kept for Leyyo itself.',
        fix: isLeyyo
          ? `Name the entity after your own domain: @Entity('velo.sales.Product') instead of @Entity('${fqn}').`
          : `Write each part of the FQN with letters and digits only, e.g. @Entity('velo.sales.OrderLine') instead of an FQN with _, $ or other signs.`,
      },
    );
  }

  /**
   * Refuses a topic of an event a caller writes with its record (`events` of `insert` and
   * `update`): dotted lowercase kebab-case segments, two at least, not starting with `leyyo.` (the
   * broker's own topics) and not ending with `.dlq` (the broker's dead letters).
   * @throws {DeveloperError} `leyyo.entity.invalid-event-topic`.
   */
  assertEventTopic(topic: string): void {
    if (
      TOPIC_KEY.test(topic) &&
      topic.includes('.') &&
      !topic.startsWith(LEYYO_PREFIX) &&
      !topic.endsWith('.dlq')
    ) {
      return;
    }
    throw new DeveloperError(
      'leyyo.entity.invalid-event-topic',
      `${topic} is not a topic an event of a record can go to`,
      {
        topic,
        hint: 'The outbox relay publishes the event on its topic; a broker takes dotted lowercase kebab-case topics, keeps leyyo. for Leyyo itself and .dlq for its dead letters.',
        fix: "Name the topic after your own domain and the event, in the past tense: 'velo.sales.place-order.completed'.",
      },
    );
  }

  /**
   * A part of a cache key that comes from outside (an isolation value): percent-encoded, `.`, `!`,
   * `'`, `(`, `)`, `*` and `~` too, so it never holds `.` or `:`, the marks that join the parts.
   * `['acme.com', 'x']` and `['acme', 'com.x']` give different keys.
   */
  keyPart(value: string): string {
    return encodeURIComponent(value).replace(
      /[.!'()*~]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  }

  /**
   * The isolation of the lookup caches: the values, each a `keyPart`, joined with `::` (`''` for a
   * global entity), so two isolations never give the same text.
   */
  isolationKey(values: readonly string[]): string {
    return values.map((v) => this.keyPart(v)).join('::');
  }

  /**
   * The topic of the entity's lookup changes, `{key}.lookup-changed`:
   * `velo.catalog.Brand` -> `velo.catalog.brand.lookup-changed`.
   */
  lookupTopic(fqn: string): string {
    return `${this.key(fqn)}${LOOKUP_CHANGED_SUFFIX}`;
  }

  /**
   * The topic of an event that records of other entities act on, `{key}.{event}`:
   * `velo.catalog.Brand`, `record-trashed` -> `velo.catalog.brand.record-trashed`.
   */
  eventTopic(fqn: string, event: EntityEvent): string {
    return `${this.key(fqn)}.${event}`;
  }

  /**
   * The topic of the reads of an entity (`entities.hook({ reads })`), `{key}.records-read`:
   * `velo.sales.Customer` -> `velo.sales.customer.records-read`.
   */
  readsTopic(fqn: string): string {
    return `${this.key(fqn)}.records-read`;
  }

  /**
   * Names a class made for an entity (its view, the input of a route) in contracts after the
   * entity, the same on every run: the view of `velo.orders.Order` is `velo.orders.OrderView`.
   * Two classes made for one entity with one suffix are one type in a document.
   * @param cls The class made.
   * @param entity The entity it is made for.
   * @param suffix What it is: `View`, `Create`, `Patch`, ...
   * @param maker What made it, for errors: `EntityApi`, `EntityResolver`.
   */
  nameType(cls: AnyClass, entity: AnyClass, suffix: string, maker: string): void {
    contractNames.derive(cls, {
      name: (c) => `${c.nameOf(entity)}${suffix}`,
      origin: (c) => `the ${suffix} type ${maker} made for ${c.nameOf(entity)}`,
    });
  }

  /**
   * The event of a topic made by `eventTopic`, read from its last segment; `undefined` for any
   * other topic.
   */
  eventOf(topic: string): EntityEvent | undefined {
    const event = topic.slice(topic.lastIndexOf('.') + 1);
    return (EntityEventItems as readonly string[]).includes(event)
      ? (event as EntityEvent)
      : undefined;
  }
}

/** Names derived from an entity's FQN. */
export const entityNames: EntityNames = new EntityNames();
