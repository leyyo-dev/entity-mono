// leyyo-define:literal
const ITEMS = [
  'ref-changed',
  'record-created',
  'record-updated',
  'record-trashed',
  'record-recovered',
  'record-removed',
] as const;
/**
 * An event of an entity, with a topic per entity, `{entity}.{event}`
 * (`entityNames.eventTopic(fqn, event)`): a ref changed, or a record was created, updated,
 * moved to the trash, brought back from it, or deleted for good. The five record events are the
 * lifecycle of a record, written to the outbox in the transaction of the write when something
 * reads them (`repo.hasLifecycle`); records of other entities act on the ref and delete events, a
 * reader the application attaches (`entities.hook({ lifecycle })`) on any of them.
 */
export type EntityEvent = (typeof ITEMS)[number];
/** Every value of `EntityEvent`. */
export const EntityEventItems: readonly [EntityEvent, ...EntityEvent[]] = ITEMS;
