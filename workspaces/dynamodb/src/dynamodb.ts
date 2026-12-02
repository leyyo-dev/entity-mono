import type { StoreRecordCapabilities } from '@leyyo/entity';
import { DocumentDynamodb } from '@leyyo/document-dynamodb';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  type DocumentEntityStoreOptions,
} from '@leyyo/entity-document';

/** The setup of `DynamoEntityStore`: `.store(...)`, `.attach()`. */
export class DynamoEntityStoreSetup extends DocumentEntityStoreSetup<
  DynamoEntityStore,
  DocumentDynamodb
> {}

/**
 * An entity store on DynamoDB, over a store of `@leyyo/document-dynamodb`:
 * `DynamoEntityStore.create().store('main').attach()` keeps the records of the repositories in the
 * document store `main`, also when `.store(...)` is left out.
 */
export class DynamoEntityStore extends DocumentEntityStore<DocumentDynamodb> {
  /** The setup of a DynamoDB entity store. */
  static create(name?: string): DynamoEntityStoreSetup {
    return new DynamoEntityStoreSetup(name, (o, n) => new DynamoEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentEntityStoreOptions<DocumentDynamodb>>>,
  ) {
    super('dynamodb', name, options.store, DocumentDynamodb, options.hasIsolationKeys);
  }

  /**
   * Claims by CAS and sweeps. DynamoDB gives no server time, not even of a write, so the clock
   * falls back to the process clock: the pods need synchronized clocks (NTP, as on AWS), and a
   * lease should be longer than their skew.
   */
  override get recordCapabilities(): StoreRecordCapabilities {
    return { claimDue: 'fallback', expire: 'fallback', clock: 'fallback' };
  }

  protected override readClock(): Promise<number> {
    return Promise.resolve(Date.now());
  }
}
