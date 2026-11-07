import { CouchbaseStore } from '@leyyo/document-couchbase';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  type DocumentEntityStoreOptions,
} from '@leyyo/entity-document';

/** The setup of `CouchbaseEntityStore`: `.store(...)`, `.attach()`. */
export class CouchbaseEntityStoreSetup extends DocumentEntityStoreSetup<
  CouchbaseEntityStore,
  CouchbaseStore
> {}

/**
 * An entity store on Couchbase, over a store of `@leyyo/document-couchbase`:
 * `CouchbaseEntityStore.create().store('main').attach()` keeps the records of the repositories in the
 * document store `main`; `default` when `.store(...)` is left out.
 */
export class CouchbaseEntityStore extends DocumentEntityStore<CouchbaseStore> {
  /** The setup of a Couchbase entity store. */
  static create(name?: string): CouchbaseEntityStoreSetup {
    return new CouchbaseEntityStoreSetup(name, (o, n) => new CouchbaseEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentEntityStoreOptions<CouchbaseStore>>>,
  ) {
    super('couchbase', name, options.store, CouchbaseStore);
  }
}
