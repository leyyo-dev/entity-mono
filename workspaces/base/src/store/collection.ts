import { BaseError, DeveloperError } from '@leyyo/core';
import { StoreFailedError } from './errors/store-failed.error.ts';
import { StoreUnavailableError } from './errors/store-unavailable.error.ts';
import { storeMatcher } from './matcher.ts';
import {
  storeCheck,
  type StoreCondition,
  type StoreGroupQuery,
  type StoreGroupResult,
  type StoreQuery,
  type StoreWhere,
} from './query.ts';
import type { EntityStore } from './store.ts';

/** The body of a stored record: a JSON object. */
export type StoreValue = Record<string, unknown>;

/** A record as read: its key, its body and the CAS that guards the next write. */
export interface StoreRecord {
  readonly key: string;
  readonly value: StoreValue;
  /** Changes on every write; `replace`, `patch` and `remove` refuse a stale one. */
  readonly cas?: string;
}

/** Guards a write: it fails with `StoreChangedError` when the record's CAS differs. */
export interface StoreWriteOptions {
  readonly cas?: string;
}

/** Fields to write and to remove in one `patch`; paths are dotted. */
export interface StorePatch {
  readonly set?: Readonly<Record<string, unknown>>;
  readonly unset?: readonly string[];
}

/** A counter step: `delta` is added; a missing counter starts at `initial`. */
export interface StoreIncrement {
  readonly delta?: number;
  readonly initial?: number;
}

/** A secondary index: its fields in order and, for a partial one, its conditions. */
export interface StoreIndex {
  readonly name: string;
  readonly fields: readonly string[];
  readonly where?: readonly StoreCondition[];
  /**
   * No two records (that match `where`) have the same values of the fields; a record missing one
   * of them is left out. A write that breaks it fails with `StoreExistsError`, the index in its
   * params. Only stores with `hasUniqueIndexes` take it.
   */
  readonly unique?: boolean;
  /**
   * The one field holds a list, and the index is over its elements (a multikey or inverted index),
   * for `intersects` and `includes`: a GIN index on PostgreSQL, a multi-valued index on MySQL, a
   * multivalue index on Oracle, a multikey index on MongoDB, an array index (`DISTINCT ARRAY`) on
   * Couchbase. A store that cannot index elements (SQL Server) or indexes them by itself
   * (Firestore, Cosmos DB) makes nothing.
   * Never unique, never partial.
   */
  readonly isList?: boolean;
}

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const MAX_KEY_BYTES = 250;

/**
 * A collection (a table) of an entity store. Adapters extend it and implement the protected
 * methods, answering every query themselves; the public methods check keys, values and queries and
 * turn unknown failures into `StoreFailedError`. Adapters throw `StoreExistsError`,
 * `StoreChangedError`, `StoreMissingError` and `StoreUnavailableError` themselves.
 */
export abstract class StoreCollection<N = unknown> {
  /** The name of the collection in its store; snake_case. */
  readonly name: string;
  /** The store it belongs to. */
  readonly store: EntityStore;

  /**
   * Takes the store and the name.
   * @throws {DeveloperError} `leyyo.entity.store.invalid-collection`.
   */
  protected constructor(store: EntityStore, name: string) {
    if (!NAME.test(name)) {
      throw new DeveloperError(
        'leyyo.entity.store.invalid-collection',
        `A collection name is letters, digits and underscores, starting with a letter: ${name}`,
        {
          name,
          hint: 'Collection names become table and collection names in every store; snake_case works in all of them without quoting.',
          fix: "Use a snake_case name in the repository options: { collection: 'order_items' }.",
        },
      );
    }
    this.store = store;
    this.name = name;
  }

  /** The object of the adapter's library (a collection, a table name, ...). */
  abstract get native(): N;

  /** The record of the key, or `undefined`. */
  async get(key: string): Promise<StoreRecord | undefined> {
    this._key(key);
    return this._guarded('get', () => this.readOne(key));
  }

  /** The records of the keys, in their order; `undefined` for each missing one. */
  async getMany(keys: readonly string[]): Promise<(StoreRecord | undefined)[]> {
    keys.forEach((k) => {
      this._key(k);
    });
    if (keys.length === 0) {
      return [];
    }
    return this._guarded('getMany', () => this.readMany(keys));
  }

  /** Whether a record of the key exists. */
  async exists(key: string): Promise<boolean> {
    this._key(key);
    return this._guarded('exists', () => this.checkExists(key));
  }

  /**
   * Writes a new record; returns its CAS.
   * @throws {StoreExistsError} When the key is taken.
   */
  async insert(key: string, value: StoreValue): Promise<string | undefined> {
    this._key(key);
    this._value(value);
    return this._guarded('insert', () => this.writeNew(key, value));
  }

  /**
   * Replaces a record; returns its new CAS.
   * @throws {StoreMissingError} When there is none.
   * @throws {StoreChangedError} When `cas` is given and differs.
   */
  async replace(
    key: string,
    value: StoreValue,
    options: StoreWriteOptions = {},
  ): Promise<string | undefined> {
    this._key(key);
    this._value(value);
    return this._guarded('replace', () => this.writeReplace(key, value, options));
  }

  /** Writes a record whether or not it exists; returns its CAS. */
  async upsert(key: string, value: StoreValue): Promise<string | undefined> {
    this._key(key);
    this._value(value);
    return this._guarded('upsert', () => this.writeUpsert(key, value));
  }

  /**
   * Writes and removes fields of a record; a field to remove that is missing is fine. Returns the
   * new CAS.
   * @throws {StoreMissingError} When there is no record.
   * @throws {StoreChangedError} When `cas` is given and differs.
   */
  async patch(
    key: string,
    patch: StorePatch,
    options: StoreWriteOptions = {},
  ): Promise<string | undefined> {
    this._key(key);
    Object.keys(patch.set ?? {}).forEach((p) => storeCheck.path(p));
    (patch.unset ?? []).forEach((p) => storeCheck.path(p));
    return this._guarded('patch', () => this.writePatch(key, patch, options));
  }

  /**
   * Removes a record.
   * @throws {StoreMissingError} When there is none.
   * @throws {StoreChangedError} When `cas` is given and differs.
   */
  async remove(key: string, options: StoreWriteOptions = {}): Promise<void> {
    this._key(key);
    await this._guarded('remove', () => this.writeRemove(key, options));
  }

  /**
   * Adds to a counter atomically and returns the new value; for numeric ids.
   * @throws {DeveloperError} `leyyo.entity.store.invalid-increment`.
   */
  async increment(key: string, step: StoreIncrement = {}): Promise<number> {
    this._key(key);
    const delta = step.delta ?? 1;
    const initial = step.initial ?? 1;
    if (![delta, initial].every((n) => Number.isSafeInteger(n) && n >= 0) || delta === 0) {
      throw new DeveloperError(
        'leyyo.entity.store.invalid-increment',
        'A counter step is a positive integer and its start a non-negative one',
        {
          collection: this.name,
          delta,
          initial,
          hint: 'A counter only grows (it makes numeric ids), so it moves by a positive step from a non-negative start.',
          fix: 'Call increment(key, { delta: 1, initial: 1 }) or leave both out (1 and 1).',
        },
      );
    }
    return this._guarded('increment', () => this.writeIncrement(key, delta, initial));
  }

  /**
   * The records that match the query; with `select`, only those paths of each record (pushed
   * down where the driver can, `canSelectNatively`, else left out here after reading).
   */
  async find(query: StoreQuery = {}): Promise<StoreRecord[]> {
    storeCheck.query(query);
    const records = await this._guarded('find', () => this.readQuery(query));
    const select = query.select;
    return select === undefined || this.canSelectNatively
      ? records
      : records.map((r) => ({ ...r, value: storeMatcher.project(r.value, select) }));
  }

  /** How many records match the conditions. */
  async count(
    where: readonly StoreWhere[] = [],
    options: Pick<StoreQuery, 'isConsistent'> = {},
  ): Promise<number> {
    storeCheck.query({ where });
    return this._guarded('count', () => this.readCount(where, options.isConsistent === true));
  }

  /**
   * The groups of the records that match: their keys, their values and how many there are.
   * @throws {DeveloperError} `leyyo.entity.store.invalid-group` and the errors of `find`'s checks.
   */
  async aggregate(query: StoreGroupQuery): Promise<StoreGroupResult> {
    storeCheck.group(query);
    return this._guarded('aggregate', () => this.readGroups(query));
  }

  /**
   * Creates the collection (a table, a container) unless it exists; run by a command
   * (`leyyo run entity.schema`), never on connect. A store without such objects does nothing.
   */
  async ensureCollection(): Promise<void> {
    await this._guarded('ensureCollection', () => this.writeCollection());
  }

  /**
   * Creates the index unless it exists; run by a command, never on connect.
   * @throws {DeveloperError} `leyyo.entity.store.invalid-index`,
   * `leyyo.entity.store.invalid-list-index`, `leyyo.entity.store.no-unique-indexes`.
   * @throws {StoreExistsError} When a unique index finds records that break it.
   */
  async ensureIndex(index: StoreIndex): Promise<void> {
    if (!NAME.test(index.name) || index.fields.length === 0) {
      throw new DeveloperError(
        'leyyo.entity.store.invalid-index',
        `The index ${index.name} of ${this.name} has a valid name and at least one field`,
        {
          collection: this.name,
          name: index.name,
          hint: 'Index names become object names in every store (snake_case), and an index without a field indexes nothing.',
          fix: "Give a snake_case name and the indexed paths: ensureIndex({ name: 'ix_orders_status', fields: ['status'] }).",
        },
      );
    }
    index.fields.forEach((f) => storeCheck.path(f));
    storeCheck.query({ where: index.where ?? [] });
    if (
      index.isList === true &&
      (index.fields.length !== 1 || index.unique === true || (index.where ?? []).length > 0)
    ) {
      throw new DeveloperError(
        'leyyo.entity.store.invalid-list-index',
        `The list index ${index.name} of ${this.name} has one field, is not unique and has no conditions`,
        {
          collection: this.name,
          name: index.name,
          fields: index.fields,
          hint: 'An index over the elements of a list takes one list field; stores index no other fields, no uniqueness and no conditions with it.',
          fix: "Give the list field alone: ensureIndex({ name: 'ix_items_tags', fields: ['tags'], isList: true }).",
        },
      );
    }
    if (index.unique === true && !this.store.capabilities.hasUniqueIndexes) {
      throw new DeveloperError(
        'leyyo.entity.store.no-unique-indexes',
        `The entity store ${this.store.name} (${this.store.tech}) enforces no unique indexes`,
        {
          store: this.store.name,
          tech: this.store.tech,
          name: index.name,
          hint: 'A unique index here would not be enforced by the store; repositories keep unique values with their own unique keys.',
          fix: 'Drop unique: true from the index (use @Unique() on the entity field), or use a store whose driver enforces unique indexes.',
        },
      );
    }
    await this._guarded('ensureIndex', () => this.writeIndex(index));
  }

  /** Reads a record. */
  protected abstract readOne(key: string): Promise<StoreRecord | undefined>;
  /** Reads records in the order of the keys. */
  protected abstract readMany(keys: readonly string[]): Promise<(StoreRecord | undefined)[]>;
  /** Checks a key. */
  protected abstract checkExists(key: string): Promise<boolean>;
  /** Inserts; throws `StoreExistsError`. */
  protected abstract writeNew(key: string, value: StoreValue): Promise<string | undefined>;
  /** Replaces; throws `StoreMissingError` and `StoreChangedError`. */
  protected abstract writeReplace(
    key: string,
    value: StoreValue,
    options: StoreWriteOptions,
  ): Promise<string | undefined>;
  /** Upserts. */
  protected abstract writeUpsert(key: string, value: StoreValue): Promise<string | undefined>;
  /** Patches; throws `StoreMissingError` and `StoreChangedError`. */
  protected abstract writePatch(
    key: string,
    patch: StorePatch,
    options: StoreWriteOptions,
  ): Promise<string | undefined>;
  /** Removes; throws `StoreMissingError` and `StoreChangedError`. */
  protected abstract writeRemove(key: string, options: StoreWriteOptions): Promise<void>;
  /** Increments a counter. */
  protected abstract writeIncrement(key: string, delta: number, initial: number): Promise<number>;
  /**
   * Whether `readQuery` applies `StoreQuery.select` itself (in the database); else the base
   * leaves the other paths out after reading. `false` by default.
   */
  protected readonly canSelectNatively: boolean = false;

  /** Runs a checked query. */
  protected abstract readQuery(query: StoreQuery): Promise<StoreRecord[]>;
  /** Counts with checked conditions. */
  protected abstract readCount(
    where: readonly StoreWhere[],
    isConsistent: boolean,
  ): Promise<number>;
  /** Groups with a checked query. */
  protected abstract readGroups(query: StoreGroupQuery): Promise<StoreGroupResult>;
  /** Creates the collection unless it exists. */
  protected abstract writeCollection(): Promise<void>;
  /** Creates a checked index unless it exists. */
  protected abstract writeIndex(index: StoreIndex): Promise<void>;

  private _key(key: string): void {
    if (key === '' || Buffer.byteLength(key) > MAX_KEY_BYTES) {
      throw new DeveloperError(
        'leyyo.entity.store.invalid-key',
        `A record key is not empty and at most ${String(MAX_KEY_BYTES)} bytes`,
        {
          collection: this.name,
          key,
          hint: 'Every store limits the length of a document key; an empty key names no record.',
          fix: 'Check the id before the call (an empty route param); keep ids and isolation values short, a UUID fits.',
        },
      );
    }
  }

  private _value(value: StoreValue): void {
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new DeveloperError(
        'leyyo.entity.store.invalid-value',
        `A record of ${this.name} is a JSON object`,
        {
          collection: this.name,
          hint: 'Stores keep each record as one document with named fields, never an array or a plain value.',
          fix: 'Write an object: insert(key, { name: ... }); wrap a list in a field: { items: [...] }.',
        },
      );
    }
  }

  private async _guarded<T>(op: string, call: () => Promise<T>): Promise<T> {
    if (!this.store.isConnected) {
      throw new StoreUnavailableError({ store: this.store.name, collection: this.name, op });
    }
    try {
      return await call();
    } catch (e) {
      if (e instanceof BaseError) {
        throw e;
      }
      throw StoreFailedError.from(e, { store: this.store.name, collection: this.name, op });
    }
  }
}
