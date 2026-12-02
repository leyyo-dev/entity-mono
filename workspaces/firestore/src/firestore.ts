import type { StoreRecordCapabilities } from '@leyyo/entity';
import { DocumentFirestore } from '@leyyo/document-firestore';
import {
  DocumentEntityStore,
  DocumentEntityStoreSetup,
  type DocumentEntityStoreOptions,
} from '@leyyo/entity-document';

/** The setup of `FirestoreEntityStore`: `.store(...)`, `.attach()`. */
export class FirestoreEntityStoreSetup extends DocumentEntityStoreSetup<
  FirestoreEntityStore,
  DocumentFirestore
> {}

/**
 * An entity store on Firestore, over a store of `@leyyo/document-firestore`:
 * `FirestoreEntityStore.create().store('main').attach()` keeps the records of the repositories in the
 * document store `main`, also when `.store(...)` is left out.
 */
export class FirestoreEntityStore extends DocumentEntityStore<DocumentFirestore> {
  /** The setup of a Firestore entity store. */
  static create(name?: string): FirestoreEntityStoreSetup {
    return new FirestoreEntityStoreSetup(name, (o, n) => new FirestoreEntityStore(n, o));
  }

  protected constructor(
    name: string | undefined,
    options: Readonly<Partial<DocumentEntityStoreOptions<DocumentFirestore>>>,
  ) {
    super('firestore', name, options.store, DocumentFirestore, options.hasIsolationKeys);
  }

  /**
   * Claims by CAS and sweeps. Firestore has no clock to read, so the clock falls back to the
   * server time of a write: the `writeTime` of a write to `leyyo_clock/clock` (a write per read).
   */
  override get recordCapabilities(): StoreRecordCapabilities {
    return { claimDue: 'fallback', expire: 'fallback', clock: 'fallback' };
  }

  protected override async readClock(): Promise<number> {
    const result = await this.native.native.collection('leyyo_clock').doc('clock').set({ at: 0 });
    return result.writeTime.toMillis();
  }
}
