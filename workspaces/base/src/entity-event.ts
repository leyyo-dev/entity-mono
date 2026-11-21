// leyyo-define:literal
const ITEMS = [
  'portion-changed',
  'record-created',
  'record-updated',
  'record-trashed',
  'record-recovered',
  'record-removed',
] as const;
/**
 * An event of an entity, with a topic per entity, `{entity}.{event}`
 * (`entityNames.eventTopic(fqn, event)`): a portion changed, or a record was created, updated,
 * moved to the trash, brought back from it, or deleted for good. The five record events are the
 * lifecycle of every record, written to the outbox in the transaction of the write; records of
 * other entities act on the portion and delete events, a history service listens to all of them.
 */
export type EntityEvent = (typeof ITEMS)[number];
/** Every value of `EntityEvent`. */
export const EntityEventItems: readonly [EntityEvent, ...EntityEvent[]] = ITEMS;
