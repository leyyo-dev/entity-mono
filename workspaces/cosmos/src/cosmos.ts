import type { StoreRecordCapabilities } from '@leyyo/entity';
import {
  COSMOS_DEFAULT_PARTITION,
  DocumentCosmos,
  type CosmosPartitioner,
} from '@leyyo/document-cosmos';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  type DocumentEntityStoreOptions,
} from '@leyyo/entity-document';

/** The setup of `CosmosEntityStore`: `.store(...)`, `.isolationKeys(...)`, `.attach()`. */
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
 * record with its unique keys, its trash record and its outbox event in one transaction. By
 * default not all of those keys name the record's isolation, so every document of the store lives
 * in one logical partition: the document store has no partitioner (its default `_`), at most 20 GB.
 * With `.isolationKeys(true)` every key starts with the isolation, and the document store takes
 * `cosmosEntityPartitions.partitioner`: one logical partition per first isolation value (a tenant),
 * `_` for global entities.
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
    super('cosmos', name, options.store, DocumentCosmos, options.hasIsolationKeys);
  }

  /** Claims by CAS and sweeps; the clock is the account's (`GetCurrentTimestamp()`). */
  override get recordCapabilities(): StoreRecordCapabilities {
    return { claimDue: 'fallback', expire: 'fallback', clock: 'native' };
  }

  protected override async readClock(): Promise<number> {
    const { resources } = await this.native.connected.container.items
      .query<number>('SELECT VALUE GetCurrentTimestamp()')
      .fetchAll();
    return Number(resources[0]);
  }
}

/**
 * The partition key values of an entity store with `.isolationKeys(true)`, for the document
 * store: `DocumentCosmos.create('main').native({ partitioner: cosmosEntityPartitions.partitioner })`.
 */
export interface CosmosEntityPartitions {
  /**
   * The partitioner of `DocumentCosmos`: the first segment of the key (`t1` of `t1::42`,
   * `t1::unique::code::foo`, `t1::counter`), which is the first isolation value, `_` for a global
   * entity; the whole key when it has no `::`.
   */
  readonly partitioner: CosmosPartitioner;
  /** The partition key value of a key, as `partitioner` gives it. */
  of(key: string): string;
}

class CosmosEntityPartitionsImpl implements CosmosEntityPartitions {
  readonly partitioner: CosmosPartitioner = (_collection, key) => this.of(key);

  of(key: string): string {
    const first = key.split('::')[0] ?? '';
    return first === '' ? COSMOS_DEFAULT_PARTITION : first;
  }
}

/** The partition key values of an entity store with `.isolationKeys(true)`. */
export const cosmosEntityPartitions: CosmosEntityPartitions = new CosmosEntityPartitionsImpl();
