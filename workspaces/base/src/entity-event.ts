// samet-define:literal
const ITEMS = ['portion-changed', 'record-trashed', 'record-recovered', 'record-removed'] as const;
/**
 * An entity event that records of other entities act on; each has a topic per entity,
 * `{entity}.{event}` (`entityNames.eventTopic(fqn, event)`): a portion changed, a record went to the
 * trash, came back from it, or was deleted for good.
 */
export type EntityEvent = (typeof ITEMS)[number];
/** Every value of `EntityEvent`. */
export const EntityEventItems: readonly [EntityEvent, ...EntityEvent[]] = ITEMS;
