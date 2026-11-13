import { DocumentCouchbase } from '@leyyo/document-couchbase';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  type DocumentEntityStoreOptions,
} from '@leyyo/entity-document';

/** The setup of `CouchbaseEntityStore`: `.store(...)`, `.attach()`. */
export class CouchbaseEntityStoreSetup extends DocumentEntityStoreSetup<
  CouchbaseEntityStore,
  DocumentCouchbase
> {}

/**
 * An entity store on Couchbase, over a store of `@leyyo/document-couchbase`:
 * `CouchbaseEntityStore.create().store('main').attach()` keeps the records of the repositories in the
 * document store `main`, also when `.store(...)` is left out.
 */
export class CouchbaseEntityStore extends DocumentEntityStore<DocumentCouchbase> {
  /** The setup of a Couchbase entity store. */
  static create(name?: string): CouchbaseEntityStoreSetup {
    return new CouchbaseEntityStoreSetup(name, (o, n) => new CouchbaseEntityStore(n, o));
  }

  /**
   * No list indexes yet: a Couchbase index over list elements is `DISTINCT ARRAY t FOR t IN path
   * END`, which `DocumentIndex` of `@leyyo/document` cannot express, and the `intersects` query of
   * `@leyyo/document-couchbase` iterates the values, not the list, so no array index would serve it.
   */
  override readonly hasListIndexes: boolean = false;

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentEntityStoreOptions<DocumentCouchbase>>>,
  ) {
    super('couchbase', name, options.store, DocumentCouchbase, options.hasIsolationKeys);
  }
}
