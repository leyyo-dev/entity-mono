import { EntityEventItems, type EntityEvent } from './entity-event.ts';

/** The suffix of an entity's pair topic: `{entity}.pair-changed`. */
export const PAIR_CHANGED_SUFFIX = '.pair-changed';

/**
 * Names derived from an entity's FQN, the same in every service: the shared pair cache keys, the
 * pair topics and the event topics use them.
 */
class EntityNames {
  /**
   * The FQN with each part in lowercase kebab-case:
   * `com.acme.catalog.OrderLine` -> `com.acme.catalog.order-line`.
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
   * The topic of the entity's pair changes, `{key}.pair-changed`:
   * `com.acme.catalog.Brand` -> `com.acme.catalog.brand.pair-changed`.
   */
  pairTopic(fqn: string): string {
    return `${this.key(fqn)}${PAIR_CHANGED_SUFFIX}`;
  }

  /**
   * The topic of an event that records of other entities act on, `{key}.{event}`:
   * `com.acme.catalog.Brand`, `record-trashed` -> `com.acme.catalog.brand.record-trashed`.
   */
  eventTopic(fqn: string, event: EntityEvent): string {
    return `${this.key(fqn)}.${event}`;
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
