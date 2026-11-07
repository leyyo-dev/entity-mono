import { MongoStore } from '@leyyo/document-mongodb';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  type DocumentEntityStoreOptions,
} from '@leyyo/entity-document';

/** The setup of `MongoEntityStore`: `.store(...)`, `.attach()`. */
export class MongoEntityStoreSetup extends DocumentEntityStoreSetup<MongoEntityStore, MongoStore> {}

/**
 * An entity store on MongoDB, over a store of `@leyyo/document-mongodb`:
 * `MongoEntityStore.create().store('main').attach()` keeps the records of the repositories in the
 * document store `main`; `default` when `.store(...)` is left out.
 */
export class MongoEntityStore extends DocumentEntityStore<MongoStore> {
  /** The setup of a MongoDB entity store. */
  static create(name?: string): MongoEntityStoreSetup {
    return new MongoEntityStoreSetup(name, (o, n) => new MongoEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentEntityStoreOptions<MongoStore>>>,
  ) {
    super('mongodb', name, options.store, MongoStore);
  }
}
