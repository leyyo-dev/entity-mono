import { BaseError, container, DeveloperError, Token, type ErrorParams } from '@leyyo/core';
import type { DocumentCollection } from '@leyyo/document';
import {
  DocumentChangedError,
  DocumentExistsError,
  DocumentMissingError,
  DocumentBase,
  DocumentUnavailableError,
  documents,
  type DocumentTransaction,
} from '@leyyo/document';
import {
  EntityStore,
  EntityStoreSetup,
  StoreChangedError,
  StoreCollection,
  StoreExistsError,
  StoreMissingError,
  StoreUnavailableError,
  type StoreCapabilities,
  type StoreGroupQuery,
  type StoreGroupResult,
  type StoreIndex,
  type StorePatch,
  type StoreQuery,
  type StoreRecord,
  type StoreTransaction,
  type StoreValue,
  type StoreWhere,
  type StoreWriteOptions,
} from '@leyyo/entity';

/**
 * A class of document stores, to check what a name or a token resolves to; its constructor may be
 * protected, as the constructors of stores are.
 */
export interface DocumentStoreClass<D extends DocumentBase> {
  readonly prototype: D;
}

/** How the document store of an adapter is given: its name, a DI token or itself (`prv.6.3`). */
export type DocumentStoreRef<D extends DocumentBase> = string | Token<D> | D;

/** Options a document adapter's setup collects, by setup method. */
export interface DocumentEntityStoreOptions<D extends DocumentBase> {
  readonly store?: DocumentStoreRef<D>;
  readonly hasIsolationKeys?: boolean;
}

/** The setup of a document adapter: `.store(...)`, `.isolationKeys(...)`, `.attach()`. */
export class DocumentEntityStoreSetup<
  S extends DocumentEntityStore<D>,
  D extends DocumentBase,
> extends EntityStoreSetup<S, DocumentEntityStoreOptions<D>> {
  /**
   * The document store of `@leyyo/document-*` the records live in, by its name, a DI token or
   * itself; `main` when left out.
   */
  store(store: DocumentStoreRef<D>): this {
    return this.set('store', store);
  }

  /**
   * Whether every key a repository writes starts with the isolation (`hasIsolationKeys` of
   * `EntityStore`); off by default, so the key layout stays as it is. A Cosmos DB store
   * partitioned per isolation needs it (see `@leyyo/entity-cosmos`); turning it on for a store that
   * has records needs a data move.
   */
  isolationKeys(isOn: boolean): this {
    return this.set('hasIsolationKeys', isOn);
  }
}

/**
 * An entity store on a document store of `@leyyo/document`: every call goes to the document store,
 * whose queries, transactions and indexes have the same meaning; its errors come out as the errors
 * of `@leyyo/entity`. The database adapters (`@leyyo/entity-couchbase`, `-mongodb`, `-firestore`,
 * `-dynamodb`) extend it with their store class. It connects the document store when it is not
 * connected and never closes it: the document store belongs to its own host.
 */
export abstract class DocumentEntityStore<
  D extends DocumentBase = DocumentBase,
> extends EntityStore<D> {
  private readonly _given: DocumentStoreRef<D> | undefined;
  private readonly _kind: DocumentStoreClass<D>;
  private _resolved: D | undefined;

  /**
   * Takes the database, the name, the document store given to the setup, its class and whether
   * keys start with the isolation.
   */
  protected constructor(
    tech: string,
    name: string | undefined,
    given: DocumentStoreRef<D> | undefined,
    kind: DocumentStoreClass<D>,
    hasIsolationKeys = false,
  ) {
    super(tech, name, hasIsolationKeys);
    this._given = given;
    this._kind = kind;
  }

  /**
   * The document store.
   * @throws {DeveloperError} `leyyo.entity.document.not-connected` before `connect`.
   */
  get native(): D {
    if (this._resolved === undefined) {
      throw new DeveloperError(
        'leyyo.entity.document.not-connected',
        `The document store of the entity store ${this.name} is there once the entity store is connected`,
        {
          store: this.name,
          hint: 'The entity store finds its document store at connect, which the host runs at bootstrap.',
          fix: 'Read native after bootstrap (in a handler or an @OnBootstrap step that runs after the stores), not in a constructor.',
        },
      );
    }
    return this._resolved;
  }

  /** Whether the entity store is connected and its document store open. */
  get isConnected(): boolean {
    return this._resolved?.isConnected === true;
  }

  /** What the document store supports. */
  get capabilities(): StoreCapabilities {
    const { hasUniqueIndexes, hasTransactions } = (this._resolved ?? this._resolve()).capabilities;
    return { hasUniqueIndexes, hasTransactions };
  }

  /**
   * Connects the document store when it is not connected.
   * @throws {DeveloperError} `leyyo.document.not-found` and `leyyo.entity.document.wrong-store`.
   * @throws {StoreUnavailableError} When it cannot be reached.
   */
  async connect(): Promise<void> {
    if (this.isConnected) {
      return;
    }
    const store = this._resolve();
    if (!store.isConnected) {
      await this._mapped({ op: 'connect' }, () => store.connect());
    }
    this._resolved = store;
  }

  /** Lets the document store go; it stays open for its other users and closes with its host. */
  close(): Promise<void> {
    this._resolved = undefined;
    return Promise.resolve();
  }

  /**
   * @throws {DeveloperError} `leyyo.entity.store.invalid-collection`.
   */
  collection(name: string): DocumentStoreCollection {
    return new DocumentStoreCollection(this, name);
  }

  /** Runs a call of the document store; its errors come out as errors of `@leyyo/entity`. */
  async mapped<T>(params: ErrorParams, call: () => Promise<T>): Promise<T> {
    return this._mapped(params, call);
  }

  protected async sendPing(): Promise<void> {
    await this._mapped({ op: 'ping' }, () => this.native.ping());
  }

  /**
   * Runs the work in a transaction of the document store. An error of the work's own (not an
   * error of a store, e.g. a `TypeError`) comes out as it was thrown, also when the document store
   * wrapped it.
   */
  protected async runTransaction<T>(work: (tx: StoreTransaction) => Promise<T>): Promise<T> {
    let own: { readonly error: unknown } | undefined;
    try {
      return await this._mapped({ op: 'transaction' }, () =>
        this.native.transaction(async (tx) => {
          try {
            return await work(new DocumentStoreTransaction(tx));
          } catch (e) {
            if (!(e instanceof BaseError)) {
              own = { error: e };
            }
            throw e;
          }
        }),
      );
    } catch (e) {
      const error = own?.error;
      if (
        own !== undefined &&
        (e === error || (e instanceof BaseError && e.$causes.includes(error as Error)))
      ) {
        throw error;
      }
      throw e;
    }
  }

  /**
   * The document store given by its name, a DI token or itself.
   * @throws {DeveloperError} `leyyo.entity.document.wrong-store` for a store of another kind.
   */
  private _resolve(): D {
    const given = this._given;
    const store: unknown =
      given === undefined || typeof given === 'string'
        ? documents.get(given)
        : given instanceof Token
          ? container.get(given)
          : given;
    if (
      !(store instanceof DocumentBase) ||
      !Object.prototype.isPrototypeOf.call(this._kind.prototype, store)
    ) {
      throw new DeveloperError(
        'leyyo.entity.document.wrong-store',
        `The document store of the entity store ${this.name} is not of the kind ${this.tech}`,
        {
          store: this.name,
          tech: this.tech,
          hint: 'Each entity store adapter works on the document store of its own driver (MongoEntityStore on DocumentMongodb, ...).',
          fix: "Point .store(...) at a document connection of the same driver: DocumentMongodb.create('main') with MongoEntityStore.create().store('main').",
        },
      );
    }
    return store as D;
  }

  private async _mapped<T>(params: ErrorParams, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      throw documentErrors.map(e, { store: this.name, ...params });
    }
  }
}

/** Turns the errors of `@leyyo/document` into the errors of `@leyyo/entity`. */
class DocumentErrors {
  /** The entity error of a document error, with its params and the document error as cause. */
  map(e: unknown, params: ErrorParams): unknown {
    if (!(e instanceof BaseError)) {
      return e;
    }
    const own = { ...params, ...e.params };
    if (e instanceof DocumentExistsError) {
      return StoreExistsError.from(e, own);
    }
    if (e instanceof DocumentChangedError) {
      return StoreChangedError.from(e, own);
    }
    if (e instanceof DocumentMissingError) {
      return StoreMissingError.from(e, own);
    }
    if (e instanceof DocumentUnavailableError) {
      return StoreUnavailableError.from(e, own);
    }
    return e;
  }
}

const documentErrors = new DocumentErrors();

/** A transaction of the document store, taking the collections of the entity store. */
class DocumentStoreTransaction implements StoreTransaction {
  private readonly _tx: DocumentTransaction;

  constructor(tx: DocumentTransaction) {
    this._tx = tx;
  }

  get(collection: StoreCollection, key: string): Promise<StoreRecord | undefined> {
    return this._tx.get(this._native(collection), key);
  }

  insert(collection: StoreCollection, key: string, value: StoreValue): Promise<void> {
    return this._tx.insert(this._native(collection), key, value);
  }

  replace(collection: StoreCollection, record: StoreRecord, value: StoreValue): Promise<void> {
    return this._tx.replace(this._native(collection), record, value);
  }

  remove(collection: StoreCollection, record: StoreRecord): Promise<void> {
    return this._tx.remove(this._native(collection), record);
  }

  private _native(collection: StoreCollection): DocumentCollection {
    return (collection as DocumentStoreCollection).native;
  }
}

/**
 * A collection of a document adapter: the collection of the same name in the document store. The
 * queries of `@leyyo/entity` and `@leyyo/document` are the same, so they pass as they are.
 */
export class DocumentStoreCollection extends StoreCollection<DocumentCollection> {
  private readonly _store: DocumentEntityStore;

  /**
   * Takes the store and the name.
   * @throws {DeveloperError} `leyyo.entity.store.invalid-collection`.
   */
  constructor(store: DocumentEntityStore, name: string) {
    super(store, name);
    this._store = store;
  }

  /** The collection of the document store. */
  get native(): DocumentCollection {
    return this._store.native.collection(this.name);
  }

  protected readOne(key: string): Promise<StoreRecord | undefined> {
    return this._call(key, () => this.native.get(key));
  }

  protected readMany(keys: readonly string[]): Promise<(StoreRecord | undefined)[]> {
    return this._call(undefined, () => this.native.getMany(keys));
  }

  protected checkExists(key: string): Promise<boolean> {
    return this._call(key, () => this.native.exists(key));
  }

  protected writeNew(key: string, value: StoreValue): Promise<string | undefined> {
    return this._call(key, () => this.native.insert(key, value));
  }

  protected writeReplace(
    key: string,
    value: StoreValue,
    options: StoreWriteOptions,
  ): Promise<string | undefined> {
    return this._call(key, () => this.native.replace(key, value, options));
  }

  protected writeUpsert(key: string, value: StoreValue): Promise<string | undefined> {
    return this._call(key, () => this.native.upsert(key, value));
  }

  protected writePatch(
    key: string,
    patch: StorePatch,
    options: StoreWriteOptions,
  ): Promise<string | undefined> {
    return this._call(key, () => this.native.patch(key, patch, options));
  }

  protected writeRemove(key: string, options: StoreWriteOptions): Promise<void> {
    return this._call(key, () => this.native.remove(key, options));
  }

  protected writeIncrement(key: string, delta: number, initial: number): Promise<number> {
    return this._call(key, () => this.native.increment(key, { delta, initial }));
  }

  /** `@leyyo/document` pushes `select` down to every driver. */
  protected override readonly selectsNatively: boolean = true;

  protected readQuery(query: StoreQuery): Promise<StoreRecord[]> {
    return this._call(undefined, () => this.native.find(query));
  }

  protected readCount(where: readonly StoreWhere[], isConsistent: boolean): Promise<number> {
    return this._call(undefined, () => this.native.count(where, { isConsistent }));
  }

  protected readGroups(query: StoreGroupQuery): Promise<StoreGroupResult> {
    return this._call(undefined, () => this.native.aggregate(query));
  }

  protected writeCollection(): Promise<void> {
    return this._call(undefined, () => this.native.ensureCollection());
  }

  protected writeIndex(index: StoreIndex): Promise<void> {
    return this._call(undefined, () => this.native.ensureIndex(index));
  }

  private _call<T>(key: string | undefined, call: () => Promise<T>): Promise<T> {
    return this._store.mapped(
      { collection: this.name, ...(key === undefined ? {} : { key }) },
      call,
    );
  }
}
