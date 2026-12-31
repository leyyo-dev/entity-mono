// The outbox of the repositories on `@leyyo/outbox` (entity-800), a subpath of its own: only an
// application that sends the events imports it, so `@leyyo/outbox` stays an optional peer.
import '../leyyo/guard.ts';

export { ENTITY_OUTBOX_COLLECTION } from '../outbox.ts';
export { ENTITY_OUTBOX_NAME, EntityOutbox, type EntityOutboxOptions } from './entity-outbox.ts';
export {
  EntityOutboxStore,
  type EntityOutboxRoute,
  type EntityOutboxStoreOptions,
} from './entity-outbox-store.ts';
