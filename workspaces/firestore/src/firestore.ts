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
}
