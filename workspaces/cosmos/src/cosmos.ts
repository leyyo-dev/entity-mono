import { DocumentCosmos } from '@leyyo/document-cosmos';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  type DocumentEntityStoreOptions,
} from '@leyyo/entity-document';

/** The setup of `CosmosEntityStore`: `.store(...)`, `.attach()`. */
export class CosmosEntityStoreSetup extends DocumentEntityStoreSetup<
  CosmosEntityStore,
  DocumentCosmos
> {}

/**
 * An entity store on Azure Cosmos DB (NoSQL API), over a store of `@leyyo/document-cosmos`:
 * `CosmosEntityStore.create().store('main').attach()` keeps the records of the repositories in the
 * document store `main`, also when `.store(...)` is left out.
 *
 * A transaction of Cosmos DB stays inside one partition key value, and a repository writes a
 * record with its unique keys, its trash record and its outbox event in one transaction, whose keys
 * do not all name the record's isolation. So every document of the store lives in one logical
 * partition: the document store must have no partitioner (its default `_`), at most 20 GB.
 */
export class CosmosEntityStore extends DocumentEntityStore<DocumentCosmos> {
  /** The setup of a Cosmos DB entity store. */
  static create(name?: string): CosmosEntityStoreSetup {
    return new CosmosEntityStoreSetup(name, (o, n) => new CosmosEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentEntityStoreOptions<DocumentCosmos>>>,
  ) {
    super('cosmos', name, options.store, DocumentCosmos);
  }
}
