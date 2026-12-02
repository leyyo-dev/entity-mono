import { randomUUID } from 'node:crypto';
import { config, DeveloperError, schemaSteps } from '@leyyo/core';
import {
  ENTITY_DEFAULT_NAME,
  entityStores,
  STORE_MAX_CLAIM,
  StoreChangedError,
  StoreExistsError,
  StoreMissingError,
  type EntityStore,
  type StoreClaimPaths,
  type StoreCollection,
  type StoreCondition,
  type StoreOrder,
  type StoreRecord,
  type StoreValue,
  type StoreWhere,
} from '@leyyo/entity';
import { RecordsConfig } from './config/records.config.ts';
import { RecordConflictError } from './errors/record-conflict.error.ts';
import { recordSchema } from './record-schema.ts';

/** An index of a record collection: its short name, its fields in order and its conditions. */
export interface RecordIndex {
  /** snake_case; the index is named `ix_{table}_{name}`. */
  readonly name: string;
  readonly fields: readonly string[];
  /** No two records have the same values; only stores with unique indexes take it. */
  readonly unique?: boolean;
  /** A partial index: only the records that match. */
  readonly where?: readonly StoreCondition[];
}

/** What a record collection is: where it lives, its name, its indexes, its TTL and its claims. */
export interface RecordCollectionOptions {
  /** The feature, snake_case: `delayed`. */
  readonly namespace: string;
  /** The collection of the feature, snake_case: `jobs`. The table is `leyyo_delayed_jobs`. */
  readonly name: string;
  /** The entity store, by name (kebab-case); `main` when left out. */
  readonly store?: string;
  /** The indexes; queries and claims may only use their fields. */
  readonly indexes?: readonly RecordIndex[];
  /**
   * The field holding the time a record expires, in milliseconds since the epoch: an expired
   * record reads as missing at once, and `expire` removes it. Indexed as `ttl`.
   */
  readonly ttl?: string;
  /** The fields `claimDue` reads and writes; the due field is indexed as `due`. */
  readonly claims?: StoreClaimPaths;
  /**
   * How long the offset between the process clock and the store's clock is used before it is read
   * again, in milliseconds; 10 s by default, `0` reads the store's clock on every call.
   */
  readonly clockRefreshMs?: number;
  /**
   * The feature's own setting of whether `start()` makes the table and its indexes, read when
   * `start()` runs and handed to `schemaSteps.isOnStart(own)` of `@leyyo/core`: e.g.
   * `() => config.get(DelayedSchemaConfig).onStart` (`DELAYED_SCHEMA_ON_START`). `undefined` (or
   * no function) falls back to `SCHEMA_ON_START`, else on in `development` and `test` only.
   */
  readonly schemaOnStart?: () => boolean | undefined;
}

/** A record as read or written: its key, its body and the revision that guards the next write. */
export interface SystemRecord<T extends StoreValue = StoreValue> {
  readonly key: string;
  readonly value: T;
  readonly revision: string;
}

/** What `insertIfAbsent` did: inserted the record, or found one there. */
export interface RecordInsert<T extends StoreValue = StoreValue> {
  readonly isInserted: boolean;
  /** The inserted record, or the one that was there. */
  readonly record: SystemRecord<T>;
}

/** A query of a record collection: conditions and order on indexed fields, and a limit. */
export interface RecordQuery {
  readonly where?: readonly StoreCondition[];
  readonly orderBy?: readonly StoreOrder[];
  /** 1 to `RECORD_MAX_LIMIT`. */
  readonly limit: number;
}

/** A claim of the due records. */
export interface RecordClaimOptions {
  /** At most this many, 1 to `RECORD_MAX_LIMIT`. */
  readonly limit: number;
  /** How long the claim holds, in milliseconds. */
  readonly leaseMs: number;
  /** The claimer's token; a new UUID when left out. */
  readonly token?: string;
  /** Further conditions on indexed fields (`state` is `pending`). */
  readonly where?: readonly StoreCondition[];
}

/** How a record collection starts (`RecordCollection.start`). */
export interface RecordStartOptions {
  /**
   * Whether the start checks that the table or collection and its indexes exist, after making them
   * where `schemaSteps.isOnStart()` of `@leyyo/core` says so; on by default. Off only when the
   * caller makes them right after (`ensure`), as a store with `shouldCreateCollections` does: then
   * the start neither makes nor checks them.
   */
  readonly shouldCheck?: boolean;
}

/** The most records one query or claim reads. */
export const RECORD_MAX_LIMIT = STORE_MAX_CLAIM;

/**
 * The longest name of a table, a collection or an index the layer makes: 63, PostgreSQL's limit,
 * the shortest of the databases (MySQL 64, SQL Server and Oracle 128, MongoDB, Couchbase and
 * DynamoDB over 200).
 */
export const RECORD_MAX_NAME = 63;

const SNAKE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
/** The name of an entity store, as `@leyyo/entity` takes it. */
const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const PREFIX = /^([a-z][a-z0-9_]*_)?$/;
const DEFAULT_PREFIX = 'leyyo_';
const DEFAULT_CLOCK_REFRESH_MS = 10_000;
const INSERT_TRIES = 3;

/**
 * A collection of system records (jobs, deliveries, leases, idempotency keys) on an entity store,
 * without the meanings of an entity: no cache, events, outbox, history, trash or isolation. Writes
 * go by revision (compare-and-set); claims, expiry and the clock are capabilities of the store.
 *
 * ```ts
 * const jobs = RecordCollection.define<Job>({
 *   namespace: 'delayed', name: 'jobs', ttl: 'expiresAt',
 *   claims: { due: 'dueAt', token: 'claim', until: 'claimUntil' },
 *   indexes: [{ name: 'state', fields: ['state'] }],
 * });
 * await jobs.start(); // at bootstrap, after the store connects
 * ```
 *
 * Every collection joins the schema step `records.{namespace}.{store}` of `@leyyo/core` when it is
 * defined (`records.delayed.main`), so `leyyo run core.schema` makes its table and indexes, and
 * `start` makes them first where `schemaSteps.isOnStart()` says so (development and tests).
 */
export class RecordCollection<T extends StoreValue = StoreValue> {
  /** The options it was defined with. */
  readonly options: RecordCollectionOptions;
  private readonly _indexes: readonly RecordIndex[];
  private readonly _indexed: ReadonlySet<string>;
  private _collection: StoreCollection | undefined;
  private _offsetMs = 0;
  private _clockReadAt: number | undefined;

  /**
   * Defines a record collection and adds it to the schema step of its namespace and entity store,
   * `records.{namespace}.{store}` (`schemaSteps` of `@leyyo/core`); a collection of the same
   * namespace, name and store defined again replaces the one in the step, so it is added once. It
   * reads nothing and opens nothing until it is used.
   * @throws {DeveloperError} `leyyo.entity.records.invalid-name`,
   * `leyyo.entity.records.invalid-index`, `leyyo.entity.records.invalid-store`.
   */
  static define<T extends StoreValue = StoreValue>(
    options: RecordCollectionOptions,
  ): RecordCollection<T> {
    return new RecordCollection<T>(options);
  }

  protected constructor(options: RecordCollectionOptions) {
    this.options = options;
    this._indexes = [
      ...(options.indexes ?? []),
      ...(options.ttl === undefined ? [] : [{ name: 'ttl', fields: [options.ttl] }]),
      ...(options.claims === undefined ? [] : [{ name: 'due', fields: [options.claims.due] }]),
    ];
    this._indexed = new Set(this._indexes.flatMap((i) => i.fields));
    this._names(DEFAULT_PREFIX);
    const names = this._indexes.map((i) => i.name);
    if (new Set(names).size !== names.length) {
      throw new DeveloperError(
        'leyyo.entity.records.invalid-index',
        `The indexes of ${this._label} have different names`,
        {
          collection: this._label,
          names,
          hint: 'ttl and due are taken by the indexes of the TTL field and the due field.',
          fix: 'Give each index its own snake_case name.',
        },
      );
    }
    const store = options.store ?? ENTITY_DEFAULT_NAME;
    if (!KEBAB.test(store)) {
      throw new DeveloperError(
        'leyyo.entity.records.invalid-store',
        `The entity store of ${this._label} is named in kebab-case: ${store}`,
        {
          collection: this._label,
          store,
          hint: 'Entity stores are attached under kebab-case names; the store also names the schema step of the collection (records.{namespace}.{store}).',
          fix: "Give the name the store was attached under, e.g. store: 'main', or leave it out for main.",
        },
      );
    }
    recordSchema.add(this, store);
  }

  /**
   * The name of the table or collection: the prefix (`LEYYO_TABLE_PREFIX`, `leyyo_` by default),
   * the namespace and the name: `leyyo_delayed_jobs`.
   * @throws {DeveloperError} `leyyo.entity.records.invalid-prefix`,
   * `leyyo.entity.records.invalid-name`.
   */
  get table(): string {
    const prefix = config.get(RecordsConfig).tablePrefix;
    if (!PREFIX.test(prefix)) {
      throw new DeveloperError(
        'leyyo.entity.records.invalid-prefix',
        `The table prefix is snake_case ending with _, or empty: ${prefix}`,
        {
          prefix,
          hint: 'The prefix starts the name of every system table and collection; names are snake_case on every database.',
          fix: 'Set LEYYO_TABLE_PREFIX to a value like acme_, or leave it out for leyyo_.',
        },
      );
    }
    return this._names(prefix).table;
  }

  /**
   * What `ensure` makes, as one line of the schema step's plan: the table with the prefix of the
   * loaded config and its indexes with their fields,
   * `collection leyyo_delayed_jobs, index ix_leyyo_delayed_jobs_due (dueAt)`; a unique index reads
   * `unique index`, a partial one ends with `partial`.
   * @throws {DeveloperError} The errors of `table`.
   */
  plan(): string {
    const table = this.table;
    return [
      `collection ${table}`,
      ...this._indexes.map(
        (i) =>
          `${i.unique === true ? 'unique ' : ''}index ix_${table}_${i.name} (${i.fields.join(', ')})${i.where === undefined ? '' : ' partial'}`,
      ),
    ].join(', ');
  }

  /** The entity store, once started. */
  get store(): EntityStore {
    return this._ready().store;
  }

  /** The collection of the entity store, once started. */
  get collection(): StoreCollection {
    return this._ready();
  }

  /**
   * Finds the entity store and checks that it gives what the collection needs: the clock with a
   * TTL or claims, `expire` with a TTL, `claimDue` with claims. Then, unless `shouldCheck` is
   * `false`, makes the table and its indexes where `schemaSteps.isOnStart()` of `@leyyo/core` says
   * so (the feature's own `schemaOnStart`, else `SCHEMA_ON_START`; by default in `development` and
   * `test`, never in `staging`,
   * `production` or a run of `leyyo run`), with the retry of the schema step, and checks that the table or collection and its indexes exist (`StoreCollection.inspect`),
   * so a service started before `leyyo run core.schema` stops here instead of at its first write;
   * a store that cannot tell (the memory store, see the README) is not checked. Call it at
   * bootstrap, after the store connects; the first call of any other method finds the store too,
   * without the check.
   * @throws {DeveloperError} `leyyo.entity.records.missing-collection`,
   * `leyyo.entity.store.not-found`, `leyyo.entity.store.no-capability` and the errors of `table`.
   */
  async start(options: RecordStartOptions = {}): Promise<void> {
    const collection = this._ready();
    if (options.shouldCheck === false) {
      return;
    }
    if (schemaSteps.isOnStart(this.options.schemaOnStart?.())) {
      await recordSchema.ensure(this);
    }
    const state = await collection.inspect();
    if (state === undefined) {
      return;
    }
    const table = this.table;
    const made = new Set(state.indexes.map((i) => i.toLowerCase()));
    const indexes = this._indexes
      .map((i) => `ix_${table}_${i.name}`)
      .filter((n) => !made.has(n.toLowerCase()));
    if (state.hasCollection && indexes.length === 0) {
      return;
    }
    const store = collection.store;
    throw new DeveloperError(
      'leyyo.entity.records.missing-collection',
      state.hasCollection
        ? `The indexes ${indexes.join(', ')} of ${table} are missing in the entity store ${store.name} (${store.tech})`
        : `The table or collection ${table} of ${this._label} is missing in the entity store ${store.name} (${store.tech})`,
      {
        collection: this._label,
        table,
        store: store.name,
        tech: store.tech,
        hasCollection: state.hasCollection,
        indexes,
        hint: 'System tables and their indexes are made by the schema command, never on connect; without them the first write fails on the database.',
        fix: `Run leyyo run core.schema (its step ${recordSchema.stepName(this.options.namespace, store.name)}) against this database before starting the service, or set SCHEMA_ON_START=true, or open the feature's store with shouldCreateCollections: true (development and tests).`,
      },
    );
  }

  /**
   * Creates the table or collection and its indexes unless they exist, once; run by the schema step
   * of the collection (`leyyo run core.schema`, with retries) or at the start of a development run,
   * never on every connect.
   */
  async ensure(): Promise<void> {
    const collection = this._ready();
    await collection.ensureCollection();
    const table = this.table;
    for (const index of this._indexes) {
      await collection.ensureIndex({
        name: `ix_${table}_${index.name}`,
        fields: index.fields,
        ...(index.unique === true ? { unique: true } : {}),
        ...(index.where === undefined ? {} : { where: index.where }),
      });
    }
  }

  /** The record of the key, or `undefined` (also when it expired). */
  async get(key: string): Promise<SystemRecord<T> | undefined> {
    const found = await this._ready().get(key);
    if (found === undefined || (await this._isExpired(found.value))) {
      return undefined;
    }
    return this._record(found);
  }

  /**
   * Inserts the record unless one of the key is there: `isInserted` and the new record, or the one
   * that was there. An expired record there is removed first, under its revision.
   * @throws {StoreExistsError} When a unique index of the value is taken by another record.
   */
  async insertIfAbsent(key: string, value: T): Promise<RecordInsert<T>> {
    const collection = this._ready();
    for (let attempt = 1; ; attempt++) {
      try {
        const cas = await collection.insert(key, value);
        return { isInserted: true, record: { key, value, revision: cas ?? '' } };
      } catch (e) {
        if (!(e instanceof StoreExistsError) || e.params['index'] !== undefined) {
          throw e;
        }
        if (attempt >= INSERT_TRIES) {
          throw e;
        }
      }
      const found = await collection.get(key);
      if (found === undefined) {
        continue;
      }
      if (!(await this._isExpired(found.value))) {
        return { isInserted: false, record: this._record(found) };
      }
      await this._removeQuietly(collection, found);
    }
  }

  /**
   * Replaces the record at the revision it was read at; returns it with its new revision.
   * @throws {RecordConflictError} When the record is at another revision, or gone.
   */
  async update(key: string, value: T, revision: string): Promise<SystemRecord<T>> {
    const collection = this._ready();
    const cas = await this._conflicts(key, () => collection.replace(key, value, { cas: revision }));
    return { key, value, revision: cas ?? '' };
  }

  /**
   * Removes the record at the revision it was read at.
   * @throws {RecordConflictError} When the record is at another revision, or gone.
   */
  async remove(key: string, revision: string): Promise<void> {
    const collection = this._ready();
    await this._conflicts(key, () => collection.remove(key, { cas: revision }));
  }

  /**
   * The records that match, on indexed fields only, without the expired ones.
   * @throws {DeveloperError} `leyyo.entity.records.not-indexed`, `leyyo.entity.records.invalid-limit`.
   */
  async find(query: RecordQuery): Promise<SystemRecord<T>[]> {
    this._limit(query.limit);
    const where = query.where ?? [];
    this._onIndexes([...where.map((c) => c.path), ...(query.orderBy ?? []).map((o) => o.path)]);
    const live = await this._live();
    const found = await this._ready().find({
      where: [...where, ...live],
      ...(query.orderBy === undefined ? {} : { orderBy: query.orderBy }),
      limit: query.limit,
      isConsistent: true,
    });
    return found.map((r) => this._record(r));
  }

  /**
   * Claims up to `limit` due records for `leaseMs`: atomically, so no record goes to two claimers
   * at once; each comes back with the token and the until written, and its new revision. A claim
   * that ran out may be claimed again.
   * @throws {DeveloperError} `leyyo.entity.records.no-claims`, `leyyo.entity.records.not-indexed`,
   * `leyyo.entity.records.invalid-limit`, `leyyo.entity.store.invalid-claim`.
   */
  async claimDue(options: RecordClaimOptions): Promise<SystemRecord<T>[]> {
    const paths = this.options.claims;
    if (paths === undefined) {
      throw new DeveloperError(
        'leyyo.entity.records.no-claims',
        `The record collection ${this._label} has no claims`,
        {
          collection: this._label,
          hint: 'claimDue reads the due field and writes the token and until fields the collection names.',
          fix: "Define the collection with claims: { due: 'dueAt', token: 'claim', until: 'claimUntil' }.",
        },
      );
    }
    this._limit(options.limit);
    const where = options.where ?? [];
    this._onIndexes(where.map((c) => c.path));
    const now = await this.now();
    const live = this.options.ttl === undefined ? [] : this._liveAt(this.options.ttl, now);
    const found = await this._ready().claimDue({
      paths,
      where: [...where, ...live],
      now,
      token: options.token ?? randomUUID(),
      until: now + options.leaseMs,
      limit: options.limit,
    });
    return found.map((r) => this._record(r));
  }

  /**
   * Removes the expired records; how many went (`-1` when the store does not say).
   * @throws {DeveloperError} `leyyo.entity.records.no-ttl`.
   */
  async expire(): Promise<number> {
    const ttl = this.options.ttl;
    if (ttl === undefined) {
      throw new DeveloperError(
        'leyyo.entity.records.no-ttl',
        `The record collection ${this._label} has no TTL`,
        {
          collection: this._label,
          hint: 'expire removes the records whose TTL field passed; the collection names none.',
          fix: "Define the collection with ttl: 'expiresAt'.",
        },
      );
    }
    const collection = this._ready();
    return collection.expire(ttl, await this.now());
  }

  /**
   * The store's clock in milliseconds since the epoch, from the offset to the process clock read
   * at most `clockRefreshMs` ago (the store's clock read halfway through the call).
   */
  async now(): Promise<number> {
    const store = this._ready().store;
    const refreshMs = this.options.clockRefreshMs ?? DEFAULT_CLOCK_REFRESH_MS;
    const before = Date.now();
    if (
      refreshMs > 0 &&
      this._clockReadAt !== undefined &&
      before - this._clockReadAt < refreshMs
    ) {
      return before + this._offsetMs;
    }
    const at = await store.now();
    const after = Date.now();
    this._offsetMs = at - Math.round((before + after) / 2);
    this._clockReadAt = after;
    return at;
  }

  private get _label(): string {
    return `${this.options.namespace}.${this.options.name}`;
  }

  /** The table and index names with a prefix, checked for their form and length. */
  private _names(prefix: string): { readonly table: string } {
    const { namespace, name } = this.options;
    const table = `${prefix}${namespace}_${name}`;
    const indexes = this._indexes.map((i) => `ix_${table}_${i.name}`);
    const parts = [namespace, name, ...this._indexes.map((i) => i.name)];
    const long = [table, ...indexes].filter((n) => n.length > RECORD_MAX_NAME);
    if (!parts.every((p) => SNAKE.test(p)) || long.length > 0) {
      throw new DeveloperError(
        'leyyo.entity.records.invalid-name',
        `The names of the record collection ${namespace}.${name} are snake_case and at most ${String(RECORD_MAX_NAME)} characters with the prefix`,
        {
          namespace,
          name,
          prefix,
          long,
          hint: 'Tables, collections and indexes are named {prefix}{namespace}_{name} and ix_{table}_{index}; the shortest limit of the databases is 63 characters (PostgreSQL).',
          fix: "Use short snake_case names: { namespace: 'delayed', name: 'jobs' } makes leyyo_delayed_jobs.",
        },
      );
    }
    return { table };
  }

  /** The collection of the store, found and checked on first use. */
  private _ready(): StoreCollection {
    if (this._collection === undefined) {
      const store = entityStores.get(this.options.store);
      if (this.options.ttl !== undefined || this.options.claims !== undefined) {
        store.need('clock');
      }
      if (this.options.ttl !== undefined) {
        store.need('expire');
      }
      if (this.options.claims !== undefined) {
        store.need('claimDue');
      }
      this._collection = store.collection(this.table);
    }
    return this._collection;
  }

  private _record(found: StoreRecord): SystemRecord<T> {
    return { key: found.key, value: found.value as T, revision: found.cas ?? '' };
  }

  /** Whether the TTL field of a body passed. */
  private async _isExpired(value: StoreValue): Promise<boolean> {
    const ttl = this.options.ttl;
    if (ttl === undefined) {
      return false;
    }
    const at = this._at(value, ttl);
    return typeof at === 'number' && at <= (await this.now());
  }

  /** The conditions of a record that has not expired, or none without a TTL. */
  private async _live(): Promise<StoreWhere[]> {
    const ttl = this.options.ttl;
    return ttl === undefined ? [] : this._liveAt(ttl, await this.now());
  }

  private _liveAt(ttl: string, now: number): StoreWhere[] {
    return [
      {
        or: [
          [{ path: ttl, op: 'undefined' }],
          [{ path: ttl, op: 'null' }],
          [{ path: ttl, op: 'gt', values: [now] }],
        ],
      },
    ];
  }

  private _at(value: StoreValue, path: string): unknown {
    let current: unknown = value;
    for (const segment of path.split('.')) {
      if (typeof current !== 'object' || current === null) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[segment];
    }
    return current;
  }

  private async _removeQuietly(collection: StoreCollection, found: StoreRecord): Promise<void> {
    try {
      await collection.remove(found.key, found.cas === undefined ? {} : { cas: found.cas });
    } catch (e) {
      if (!(e instanceof StoreChangedError || e instanceof StoreMissingError)) {
        throw e;
      }
    }
  }

  private async _conflicts<R>(key: string, call: () => Promise<R>): Promise<R> {
    try {
      return await call();
    } catch (e) {
      if (e instanceof StoreChangedError || e instanceof StoreMissingError) {
        throw RecordConflictError.from(e, { key, collection: this.table });
      }
      throw e;
    }
  }

  private _limit(limit: number): void {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > RECORD_MAX_LIMIT) {
      throw new DeveloperError(
        'leyyo.entity.records.invalid-limit',
        `A query of ${this._label} reads 1 to ${String(RECORD_MAX_LIMIT)} records`,
        {
          collection: this._label,
          limit,
          hint: 'System records are read in bounded batches, so one call never reads a whole table.',
          fix: 'Give a limit, e.g. { limit: 100 }, and read the next batch after handling this one.',
        },
      );
    }
  }

  private _onIndexes(paths: readonly string[]): void {
    const missing = paths.filter((p) => !this._indexed.has(p));
    if (missing.length > 0) {
      throw new DeveloperError(
        'leyyo.entity.records.not-indexed',
        `${this._label} is queried by fields of no index: ${missing.join(', ')}`,
        {
          collection: this._label,
          fields: missing,
          hint: 'A query of system records runs on an index on every database, so it never scans the table.',
          fix: "Add an index with the fields to the collection: indexes: [{ name: 'state', fields: ['state'] }].",
        },
      );
    }
  }
}
