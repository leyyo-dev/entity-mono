import type { StoreRecordCapabilities } from '@leyyo/entity';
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

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentEntityStoreOptions<DocumentCouchbase>>>,
  ) {
    super('couchbase', name, options.store, DocumentCouchbase, options.hasIsolationKeys);
  }

  /** Claims by CAS and sweeps; the clock is the query service's (`NOW_MILLIS()`). */
  override get recordCapabilities(): StoreRecordCapabilities {
    return { claimDue: 'fallback', expire: 'fallback', clock: 'native' };
  }

  protected override async readClock(): Promise<number> {
    const result = await this.native.native.query('SELECT RAW NOW_MILLIS()');
    return Number(result.rows[0]);
  }
}
