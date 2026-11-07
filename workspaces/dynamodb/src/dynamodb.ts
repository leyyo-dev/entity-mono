import { DynamoStore } from '@leyyo/document-dynamodb';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  type DocumentEntityStoreOptions,
} from '@leyyo/entity-document';

/** The setup of `DynamoEntityStore`: `.store(...)`, `.attach()`. */
export class DynamoEntityStoreSetup extends DocumentEntityStoreSetup<
  DynamoEntityStore,
  DynamoStore
> {}

/**
 * An entity store on DynamoDB, over a store of `@leyyo/document-dynamodb`:
 * `DynamoEntityStore.create().store('main').attach()` keeps the records of the repositories in the
 * document store `main`; `default` when `.store(...)` is left out.
 */
export class DynamoEntityStore extends DocumentEntityStore<DynamoStore> {
  /** The setup of a DynamoDB entity store. */
  static create(name?: string): DynamoEntityStoreSetup {
    return new DynamoEntityStoreSetup(name, (o, n) => new DynamoEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentEntityStoreOptions<DynamoStore>>>,
  ) {
    super('dynamodb', name, options.store, DynamoStore);
  }
}
