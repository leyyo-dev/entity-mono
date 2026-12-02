import type { StoreRecordCapabilities, StoreSchemaState } from '@leyyo/entity';
import { DocumentMongodb } from '@leyyo/document-mongodb';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  DocumentStoreCollection,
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

  /**
   * @throws {DeveloperError} `leyyo.entity.store.invalid-collection`.
   */
  override collection(name: string): MongoStoreCollection {
    return new MongoStoreCollection(this, name);
  }

  protected override async readClock(): Promise<number> {
    const answer = await this.native.native.db('admin').command({ hello: 1 });
    return new Date(answer['localTime'] as string | number | Date).getTime();
  }
}

/** A collection of `MongoEntityStore`, which tells what exists of it (`inspect`). */
export class MongoStoreCollection extends DocumentStoreCollection {
  private readonly _mongo: MongoEntityStore;

  /**
   * Takes the store and the name.
   * @throws {DeveloperError} `leyyo.entity.store.invalid-collection`.
   */
  constructor(store: MongoEntityStore, name: string) {
    super(store, name);
    this._mongo = store;
  }

  /**
   * The collection by `listCollections` and its indexes by `listIndexes` (with `_id_`); MongoDB
   * makes a collection on the first write too, but not its indexes.
   */
  protected override readSchema(): Promise<StoreSchemaState> {
    return this._mongo.mapped({ collection: this.name, op: 'inspect' }, async () => {
      const db = this._mongo.native.connected.db;
      const found = await db.listCollections({ name: this.name }, { nameOnly: true }).toArray();
      if (found.length === 0) {
        return { hasCollection: false, indexes: [] };
      }
      const indexes: readonly { readonly name?: unknown }[] = await db
        .collection(this.name)
        .listIndexes()
        .toArray();
      return { hasCollection: true, indexes: indexes.map((i) => String(i.name)) };
    });
  }
}
