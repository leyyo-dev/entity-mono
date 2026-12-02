import type { StoreRecordCapabilities } from '@leyyo/entity';
import { DocumentMongodb } from '@leyyo/document-mongodb';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  type DocumentEntityStoreOptions,
} from '@leyyo/entity-document';

/** The setup of `MongoEntityStore`: `.store(...)`, `.attach()`. */
export class MongoEntityStoreSetup extends DocumentEntityStoreSetup<
  MongoEntityStore,
  DocumentMongodb
> {}

/**
 * An entity store on MongoDB, over a store of `@leyyo/document-mongodb`:
 * `MongoEntityStore.create().store('main').attach()` keeps the records of the repositories in the
 * document store `main`, also when `.store(...)` is left out.
 */
export class MongoEntityStore extends DocumentEntityStore<DocumentMongodb> {
  /** The setup of a MongoDB entity store. */
  static create(name?: string): MongoEntityStoreSetup {
    return new MongoEntityStoreSetup(name, (o, n) => new MongoEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentEntityStoreOptions<DocumentMongodb>>>,
  ) {
    super('mongodb', name, options.store, DocumentMongodb, options.hasIsolationKeys);
  }

  /** Claims by CAS and sweeps; the clock is the server's (`localTime` of `hello`). */
  override get recordCapabilities(): StoreRecordCapabilities {
    return { claimDue: 'fallback', expire: 'fallback', clock: 'native' };
  }

  protected override async readClock(): Promise<number> {
    const answer = await this.native.native.db('admin').command({ hello: 1 });
    return new Date(answer['localTime'] as string | number | Date).getTime();
  }
}
