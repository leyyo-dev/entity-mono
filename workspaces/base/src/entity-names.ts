/** The suffix of an entity's pair topic: `{entity}.pair-changed`. */
export const PAIR_CHANGED_SUFFIX = '.pair-changed';

/**
 * Names derived from an entity's FQN, the same in every service: the shared pair cache keys and
 * the pair topics use them.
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
}

/** Names derived from an entity's FQN. */
export const entityNames: EntityNames = new EntityNames();
