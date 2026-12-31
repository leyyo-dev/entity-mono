import { createHash } from 'node:crypto';
import {
  DeveloperError,
  developerWarnings,
  logger,
  MultipleError,
  schemaSteps,
  tasks,
} from '@leyyo/core';
import { retryTool } from '@leyyo/util-retry';
import { filterCheck } from './filter-check.ts';
import { entityMeta, type EntityDefinition, type EntityField } from './meta.ts';
import type { Repo } from './repo.ts';
import { polymorphicParents } from './polymorphic-parents.ts';
import { repositories } from './repositories.ts';
import type { StoreCapabilities, StoreCollection, StoreIndex } from '@leyyo/record';
import { StoreChangedError } from '@leyyo/record';
import { StoreExistsError } from '@leyyo/record';
import { StoreMissingError } from '@leyyo/record';
import { storeCheck, type StoreScalar } from '@leyyo/record';
import { recordStores } from '@leyyo/record';
import { FQN } from './leyyo/namespace.ts';

/** A unique index of a repository's records, with the field it keeps unique. */
export interface EntityUniqueIndex {
  /** The `@Unique` field. */
  readonly field: string;
  /** Where its value is compared: the field, or the id of a ref (`brand.id`). */
  readonly path: string;
  /** The paths of its `with` fields, in their order, compared the same way. */
  readonly withPaths: readonly string[];
  readonly index: StoreIndex;
}

/** A collection the entities need, with its indexes. */
export interface EntitySchemaCollection {
  /** The record store, by name. */
  readonly store: string;
  /** The database of the store (`mongodb`, `postgres`, `memory`, ...). */
  readonly tech: string;
  /** The collection (a table, a container). */
  readonly collection: string;
  /** The entities whose records or events it holds, by FQN. */
  readonly entities: readonly string[];
  /** Its indexes, unique ones first. */
  readonly indexes: readonly StoreIndex[];
}

/**
 * A plain index on a value inside an internal field (`setInternal`), for `listInternal`:
 * `{ path: '_auth.moving', when: true }` indexes only the records where the value is `true`
 * (a partial index, which the SQL stores, MongoDB and Couchbase make; the others index all).
 */
export interface InternalPathIndex {
  /** The path, inside an internal field: `_auth.moving`. */
  readonly path: string;
  /** Only the records with this value are indexed: the rare state a query looks for. */
  readonly when?: StoreScalar;
}

/** Which stores `plan` and `apply` look at. */
export interface EntitySchemaOptions {
  /** The record stores, by name; every store a repository uses when missing. */
  readonly stores?: readonly string[];
  /**
   * Leaves out the repositories whose record store is not attached (yet), instead of failing with
   * `leyyo.record.store.not-found`: the passes of a start before its last one, since a later hook
   * may still attach the store.
   */
  readonly attachedOnly?: boolean;
  /**
   * `apply` only: leaves out every collection and index an `apply` of this process ensured
   * already, and returns only what it made now; the late passes of a start.
   */
  readonly onlyNew?: boolean;
}

/**
 * The collections and indexes of the entities: what every repository needs in its store, and
 * creating them. `leyyo run entity.schema` (a task of `@leyyo/core`) runs `apply`, with
 * `--dry-run` only prints the plan. At bootstrap `EntitySchemaHost` runs `apply` too when
 * `ENTITY_SCHEMA_ON_START` says so: by default in `development` and `test`, never by itself in
 * `staging` and `production`, where a deploy step runs the task.
 *
 * - The record collection of each repository: a unique index per `@Unique` field when the store
 *   enforces them (`capabilities.hasUniqueIndexes`; isolation, the field and its `with` fields,
 *   partial on "not trashed"), an index per filterable or sortable field (isolation first), one
 *   per related id the workers look records up by (`brand.id`), and for an entity with soft
 *   delete one for the purge (`updatedAt`, `id`, partial on the records marked deleted).
 *   Collections shared by several entities appear once.
 * - The outbox collection (`leyyo_broker_outbox`) by time and by record key, only where something writes events
 *   by what is declared and attached when the plan is made: a repository whose writes may leave an
 *   event (`repo.hasEvents`), or an outbox relay attached to the collection (`useOutbox`,
 *   `EntityOutbox.attach()` calls it). An application without any of them gets no outbox.
 * - A list index (`isList`) per path of `useListPaths` in every record collection: the list fields
 *   other packages query with `intersects` or `includes` (the record ACL of `@leyyo/security`).
 * - An index per path of `useInternalPaths` in every record collection (isolation first), partial
 *   on its `when` value: a single value inside an internal field another package looks up with
 *   `listInternal` (`_auth.moving` of a record ACL).
 * - Names are `ix_<collection>_<fields>` and `ux_<collection>_<fields>` (unique), snake_case;
 *   a name over 63 characters is cut and ends with a hash of the whole, so it stays stable.
 */
export interface EntitySchema {
  /**
   * What the repositories need, per store and collection, in the order of the repositories: those
   * made so far and those declared but not made yet (`repositories.makeDeclared` makes every lazy
   * `@Injectable` repository first), so an entity whose repository nothing asked for still gets
   * its collection.
   * @throws {DeveloperError} `leyyo.record.store.not-found` for a store that is not attached,
   * `leyyo.entity.schema.index-name-clash` for two different indexes of one name.
   */
  plan(options?: EntitySchemaOptions): EntitySchemaCollection[];
  /**
   * Creates every collection of the plan and its indexes, unless they exist; returns what it
   * ensured. The stores are open (the bootstrap stage ran). One step after the other, except on a
   * store that takes concurrent `ensureIndex` calls (`capabilities.hasConcurrentIndexes`,
   * DynamoDB): it gets its collections one by one and then all their indexes at once.
   * @throws {StoreExistsError} When the records break a unique index; the index is not made.
   * @throws {MultipleError} When indexes made at once fail, also a single one: the others are
   * finished first, `failed` of its params names the failed ones (`<collection>.<index>`) and its
   * items are their errors. Running it again makes what is missing.
   */
  apply(options?: EntitySchemaOptions): Promise<EntitySchemaCollection[]>;
  /**
   * The unique indexes of a repository's records, whether or not its store has unique indexes;
   * the repository maps a broken one to `UniqueConflictError` of its field.
   */
  uniques(repo: Repo): readonly EntityUniqueIndex[];
  /**
   * Applies the plan at bootstrap in a run of `leyyo run entity.schema` or `leyyo run core.schema`
   * (with its step `entity`) that changes the schema, with the stores of `--store`: before the
   * bootstrap hooks of other packages read their collections (the key ring of `@leyyo/protect`
   * reads `leyyo_entity_protection_keys` in `ProtectionHost.load`), so on an empty schema the deploy step makes
   * what they need. The task then makes only what a later bootstrap hook attached or made, and
   * prints what both ensured; a store still not attached fails it there. Does nothing in any other
   * process and with `--dry-run`. `EntitySchemaHost` calls it; never call it yourself.
   * @throws {DeveloperError} `leyyo.entity.schema.invalid-argument`, and the errors of `apply`.
   */
  applyEarly(): Promise<void>;
  /** The plan as lines of text: per store, its collections, per collection its indexes. */
  format(plan: readonly EntitySchemaCollection[]): string;
  /**
   * Adds list fields that a package queries on the records of every repository with
   * `intersects` or `includes` (the token lists of the record ACL of `@leyyo/security`:
   * `_auth.allowTokens`, `_auth.denyTokens`, `_auth.inheritLineage`, `_auth.lineage`): `plan` gives
   * each record collection a list index (`StoreIndex.isList`) per path. Once per owner, at startup,
   * before `entity.schema` runs.
   * @throws {DeveloperError} `leyyo.entity.schema.list-paths-set` when the owner added its paths
   * already, `leyyo.record.store.invalid-path` for a path that is not a record path.
   */
  useListPaths(owner: string, paths: readonly string[]): void;
  /**
   * Adds single values inside internal fields that a package looks up on the records of every
   * repository with `listInternal`: `plan` gives each record collection an index per path,
   * isolation first, partial on `when` when given (`{ path: '_auth.moving', when: true }`). Once
   * per owner, at startup, before `entity.schema` runs.
   * @throws {DeveloperError} `leyyo.entity.schema.internal-paths-set` when the owner added its paths
   * already, `leyyo.entity.schema.not-internal` for a path outside an internal field,
   * `leyyo.record.store.invalid-path` for a path that is not a record path.
   */
  useInternalPaths(owner: string, paths: readonly (string | InternalPathIndex)[]): void;
  /**
   * An outbox relay sends the events of an outbox collection of a record store: `plan` gives the
   * collection and its indexes also when no repository is known to write events (the events only a
   * call brings: `events` of a write, `ctx.notify`). `EntityOutbox.attach()` of
   * `@leyyo/entity/outbox` calls it; calling it again for the same collection changes nothing.
   */
  useOutbox(store: string, collection: string): void;
  /** Whether an outbox relay of this process sends from the collection (`useOutbox`). */
  hasOutbox(store: string, collection: string): boolean;
  /**
   * A start that makes the schema begins: `apply` runs in passes (bootstrap, ready, verify), each
   * for what was attached or made since the pass before. `EntitySchemaHost` calls it; never call
   * it yourself.
   */
  beginStart(): void;
  /** Whether a start that makes the schema began and its last pass has not run. */
  readonly isStarting: boolean;
  /**
   * The last pass of the start ran: a record collection first used from now on that no `apply`
   * ensured is warned of (`warnLate`). `EntitySchemaHost` calls it.
   */
  endStart(): void;
  /**
   * Warns, once the start that made the schema ended, of a repository whose record collection no
   * `apply` of this process ensured: its record store was attached, or the repository made, while
   * the application runs, so the start made nothing for it (the developer warning
   * `leyyo.entity.schema.late.source`). Nothing in a process whose start makes no schema
   * (`staging`, `production`, a task). The repository calls it at its first use of a store.
   */
  warnLate(repo: Repo): void;
  /**
   * Forgets the paths of `useListPaths` and `useInternalPaths`, the outboxes of `useOutbox` and
   * what `applyEarly` applied. Only for tests.
   */
  $testReset(): void;
}

/** The task of `leyyo run`. */
const TASK = 'entity.schema';
/** The task of every schema step, `entity` among them (`schemaSteps` of `@leyyo/core`). */
const CORE_TASK = 'core.schema';
/** The longest index name every store takes (PostgreSQL: 63). */
const MAX_NAME = 63;
/** "Not trashed": the condition of every unique index. */
const LIVE = { path: '_trashId', op: 'undefined' } as const;

const log = logger.named(FQN.of('EntitySchema'));

/** Further tries of one step of `entitySchema.apply` when the store fails. */
const SCHEMA_RETRIES = 5;

/**
 * What a step never tries again: a developer error, and the answers of the store that another try
 * would give again (a unique index broken by existing records, a changed or missing record).
 */
const ANSWERS = [DeveloperError, StoreExistsError, StoreChangedError, StoreMissingError] as const;

/**
 * What `apply` asks a store: with a `@leyyo/record` that does not know the capability yet, no store
 * has it.
 */
type IndexCapabilities = StoreCapabilities & { readonly hasConcurrentIndexes?: boolean };

/** A collection `apply` works on, with the indexes it makes there. */
interface Applying {
  readonly item: EntitySchemaCollection;
  readonly key: string;
  readonly collection: StoreCollection;
}

/** A collection being planned. */
interface Planned {
  readonly store: string;
  readonly tech: string;
  readonly collection: string;
  readonly entities: string[];
  readonly indexes: Map<string, StoreIndex>;
}

class EntitySchemaImpl implements EntitySchema {
  // The list paths of `useListPaths`, by owner.
  private readonly _lists = new Map<string, readonly string[]>();
  // The internal paths of `useInternalPaths`, by owner.
  private readonly _internals = new Map<string, readonly InternalPathIndex[]>();
  // The outbox collections of `useOutbox`, as `[store, collection]` by `<store>\u0000<collection>`.
  private readonly _outboxes = new Map<string, readonly [string, string]>();
  // What `applyEarly` applied, by the stores of the task, until the task takes it.
  private _early: { readonly key: string; readonly applied: EntitySchemaCollection[] } | undefined;
  // What `apply` ensured in this process: `<store>\u0000<collection>`, with `\u0000<index>` for an index.
  private readonly _made = new Set<string>();
  // The start that makes the schema: begun, ended, or none (a task, staging, production, a test).
  private _start: 'none' | 'running' | 'ended' = 'none';

  useInternalPaths(owner: string, paths: readonly (string | InternalPathIndex)[]): void {
    if (this._internals.has(owner)) {
      throw new DeveloperError(
        'leyyo.entity.schema.internal-paths-set',
        `The internal paths of ${owner} are set already`,
        {
          owner,
          hint: 'A package adds the internal values it looks up once, at startup; a second call would hide which paths it meant.',
          fix: `Call entitySchema.useInternalPaths('${owner}', [...]) once, with every path.`,
        },
      );
    }
    const given = paths.map((p) => (typeof p === 'string' ? { path: p } : p));
    for (const { path } of given) {
      storeCheck.path(path);
      if (!/^_[a-z][A-Za-z0-9]*\./.test(path) || /^_(revision|schema|trashId)\./.test(path)) {
        throw new DeveloperError(
          'leyyo.entity.schema.not-internal',
          `${path} is not a value inside an internal field`,
          {
            owner,
            path,
            hint: 'useInternalPaths indexes values inside the fields another package writes with setInternal (_auth...); the fields of an entity get their indexes from @Filterable and @Sortable.',
            fix: "Give a path inside the package's own field, e.g. '_auth.moving'.",
          },
        );
      }
    }
    this._internals.set(owner, given);
  }

  useListPaths(owner: string, paths: readonly string[]): void {
    if (this._lists.has(owner)) {
      throw new DeveloperError(
        'leyyo.entity.schema.list-paths-set',
        `The list paths of ${owner} are set already`,
        {
          owner,
          hint: 'A package adds the list fields it queries once, at startup; a second call would hide which paths it meant.',
          fix: `Call entitySchema.useListPaths('${owner}', [...]) once, with every path.`,
        },
      );
    }
    paths.forEach((p) => storeCheck.path(p));
    this._lists.set(owner, [...paths]);
  }

  useOutbox(store: string, collection: string): void {
    this._outboxes.set(`${store}\u0000${collection}`, [store, collection]);
  }

  hasOutbox(store: string, collection: string): boolean {
    return this._outboxes.has(`${store}\u0000${collection}`);
  }

  beginStart(): void {
    this._start = 'running';
  }

  get isStarting(): boolean {
    return this._start === 'running';
  }

  endStart(): void {
    this._start = 'ended';
  }

  warnLate(repo: Repo): void {
    if (this._start !== 'ended') {
      return;
    }
    const { store: name, collection } = repo.storage;
    if (this._made.has(`${name}\u0000${collection}`)) {
      return;
    }
    const tech = recordStores.find(name)?.tech ?? 'unknown';
    developerWarnings.warn(
      'leyyo.entity.schema.late.source',
      `The collection ${collection} of ${repo.definition.fqn} on the record store ${name} (${tech}) was not made at the start: the store was attached, or the repository made, after it`,
      {
        entity: repo.definition.fqn,
        store: name,
        driver: tech,
        collection,
        hint: 'The start makes the collections and indexes (ENTITY_SCHEMA_ON_START, SCHEMA_ON_START) of the repositories and record stores it finds at bootstrap, in its ready hooks and at verify; what comes while the application runs gets none, and on a store that makes nothing by itself the first write meets a missing table.',
        fix: `Call await entitySchema.apply({ stores: ['${name}'], onlyNew: true }) after the attach, or attach the record store and make the repository in a bootstrap or ready hook, where the start makes their schema.`,
      },
    );
  }

  $testReset(): void {
    this._lists.clear();
    this._internals.clear();
    this._outboxes.clear();
    this._early = undefined;
    this._made.clear();
    this._start = 'none';
  }

  plan(options: EntitySchemaOptions = {}): EntitySchemaCollection[] {
    repositories.makeDeclared();
    const planned = new Map<string, Planned>();
    for (const repo of repositories.list()) {
      const storage = repo.storage;
      if (options.stores !== undefined && !options.stores.includes(storage.store)) {
        continue;
      }
      if (options.attachedOnly === true && recordStores.find(storage.store) === undefined) {
        continue;
      }
      const store = recordStores.get(storage.store);
      const def = repo.definition;
      const at = (collection: string): Planned => {
        const key = `${store.name}\u0000${collection}`;
        let found = planned.get(key);
        if (found === undefined) {
          found = {
            store: store.name,
            tech: store.tech,
            collection,
            entities: [],
            indexes: new Map(),
          };
          planned.set(key, found);
        }
        if (!found.entities.includes(def.fqn)) {
          found.entities.push(def.fqn);
        }
        return found;
      };
      const records = at(storage.collection);
      if (store.capabilities.hasUniqueIndexes) {
        this.uniques(repo).forEach((u) => {
          this._add(records, u.index);
        });
      }
      this._records(def, storage.collection).forEach((index) => {
        this._add(records, index);
      });
      // No outbox for a repository nothing is known to write events of (prd.11).
      if (repo.hasEvents || this._outboxes.has(`${store.name}\u0000${storage.outboxCollection}`)) {
        this._outbox(at(storage.outboxCollection));
      }
    }
    // An outbox a relay sends from, also when no repository above shares it.
    for (const [key, [name, collection]] of this._outboxes) {
      if (planned.has(key) || (options.stores !== undefined && !options.stores.includes(name))) {
        continue;
      }
      const store = recordStores.find(name);
      if (store === undefined) {
        continue;
      }
      const found: Planned = {
        store: store.name,
        tech: store.tech,
        collection,
        entities: [],
        indexes: new Map(),
      };
      planned.set(key, found);
      this._outbox(found);
    }
    // Grouped by store, in the order the stores first appear; collections keep their order.
    const stores = [...new Set([...planned.values()].map((p) => p.store))];
    return [...planned.values()]
      .sort((a, b) => stores.indexOf(a.store) - stores.indexOf(b.store))
      .map((p) => ({
        store: p.store,
        tech: p.tech,
        collection: p.collection,
        entities: p.entities,
        indexes: [...p.indexes.values()].sort(
          (a, b) => Number(b.unique === true) - Number(a.unique === true),
        ),
      }));
  }

  /** The indexes of an outbox collection: by time, and by record key for the relay. */
  private _outbox(planned: Planned): void {
    this._add(planned, this._index(planned.collection, ['createdAt', 'revision', 'seq']));
    // The relay reads the unsent events of the records it takes by key (`EntityOutboxStore` of `@leyyo/entity/outbox`).
    this._add(planned, this._index(planned.collection, ['key', 'revision', 'seq']));
  }

  async apply(options: EntitySchemaOptions = {}): Promise<EntitySchemaCollection[]> {
    const applied: EntitySchemaCollection[] = [];
    // The plan is grouped by store already; the stores keep its order.
    for (const [name, items] of Map.groupBy(this.plan(options), (p) => p.store)) {
      const store = recordStores.get(name);
      const capabilities: IndexCapabilities = store.capabilities;
      const waiting: Applying[] = [];
      for (const planned of items) {
        const key = `${planned.store}\u0000${planned.collection}`;
        const isNew = !this._made.has(key);
        const item: EntitySchemaCollection =
          options.onlyNew === true
            ? {
                ...planned,
                indexes: planned.indexes.filter((i) => !this._made.has(`${key}\u0000${i.name}`)),
              }
            : planned;
        if (options.onlyNew === true && !isNew && item.indexes.length === 0) {
          continue;
        }
        const collection = store.collection(item.collection);
        if (options.onlyNew !== true || isNew) {
          // With the indexes that follow: DynamoDB makes them with the table, not in turn after it.
          await this._ensure(item, 'collection', () => collection.ensureCollection(item.indexes));
          this._made.add(key);
        }
        const applying: Applying = { item, key, collection };
        if (capabilities.hasConcurrentIndexes === true) {
          waiting.push(applying);
        } else {
          for (const index of item.indexes) {
            await this._ensureIndex(applying, index);
          }
          this._logEnsured(item);
        }
        applied.push(item);
      }
      await this._ensureTogether(name, waiting);
    }
    return applied;
  }

  /**
   * Makes the indexes of a store's collections all at once; one that fails does not stop the others.
   * @throws {MultipleError} Of the failed ones, after every other is made.
   */
  private async _ensureTogether(store: string, list: readonly Applying[]): Promise<void> {
    const failed: string[] = [];
    const errors: unknown[] = [];
    await Promise.all(
      list.map(async (applying) => {
        const { indexes, collection } = applying.item;
        const results = await Promise.allSettled(
          indexes.map((index) => this._ensureIndex(applying, index)),
        );
        results.forEach((result, at) => {
          if (result.status === 'rejected') {
            failed.push(`${collection}.${indexes[at]?.name ?? ''}`);
            errors.push(result.reason);
          }
        });
        if (results.every((r) => r.status === 'fulfilled')) {
          this._logEnsured(applying.item);
        }
      }),
    );
    if (errors.length > 0) {
      throw MultipleError.of(
        errors,
        `Indexes of the record store ${store} could not be made: ${failed.join(', ')}`,
        {
          store,
          failed,
          hint: 'The other indexes of the store are made; an index that is ready is left alone by the next run, and one that was created but not finished goes on.',
          fix: 'Solve the errors of the items, then make the schema again (leyyo run entity.schema, or the next start where it makes the schema).',
        },
      );
    }
  }

  /** One index of a collection, remembered once it is made. */
  private async _ensureIndex(applying: Applying, index: StoreIndex): Promise<void> {
    const { item, key, collection } = applying;
    await this._ensure(item, index.name, () => collection.ensureIndex(index));
    this._made.add(`${key}\u0000${index.name}`);
  }

  private _logEnsured(item: EntitySchemaCollection): void {
    log.info('collection ensured', {
      store: item.store,
      collection: item.collection,
      indexes: item.indexes.map((i) => i.name),
    });
  }

  async applyEarly(): Promise<void> {
    const request = tasks.requested;
    let options: EntitySchemaOptions;
    if (request?.name === TASK) {
      const given = this._args(request.args);
      if (given.isDryRun) {
        return;
      }
      options = given.options;
    } else if (request?.name === CORE_TASK) {
      // core.schema checks its own arguments when it runs; here only whether it applies `entity`.
      const steps = request.args.flatMap((arg, at) =>
        arg === '--step'
          ? [request.args[at + 1] ?? '']
          : arg.startsWith('--step=')
            ? [arg.slice('--step='.length)]
            : [],
      );
      if (request.args.includes('--dry-run') || (steps.length > 0 && !steps.includes('entity'))) {
        return;
      }
      options = {};
    } else {
      return;
    }
    // A store a later bootstrap hook attaches is left to the task (`finish`).
    const applied = await this.apply({ ...options, attachedOnly: true });
    this._early = { key: this._key(options), applied };
  }

  /**
   * Applies the plan in the task: all of it, or, after `applyEarly` for the same options, only
   * what a later bootstrap hook attached or made (record-39). Returns what both ensured.
   * @throws {DeveloperError} `leyyo.record.store.not-found` for a store still not attached.
   */
  async finish(options: EntitySchemaOptions): Promise<EntitySchemaCollection[]> {
    const early = this._early;
    if (early?.key !== this._key(options)) {
      return this.apply(options);
    }
    this._early = undefined;
    return [...early.applied, ...(await this.apply({ ...options, onlyNew: true }))];
  }

  private _key(options: EntitySchemaOptions): string {
    return JSON.stringify([...(options.stores ?? [])].sort());
  }

  /**
   * Runs one step of `apply`, again on a failure of the store: a server still settling what was
   * just made answers wrongly for a moment (Couchbase's `bucket_not_found` for an index of a scope
   * made a few seconds before), and one failed step would end the whole start. Up to
   * `SCHEMA_RETRIES` more tries, waiting 1 s doubled up to 15 s. A developer error and a definite
   * answer of the store (`ANSWERS`: a unique index that records break) are thrown at once.
   */
  private _ensure(
    item: EntitySchemaCollection,
    step: string,
    work: () => Promise<void>,
  ): Promise<void> {
    return retryTool.run(work, {
      times: SCHEMA_RETRIES,
      delayMs: 1000,
      maxDelayMs: 15_000,
      isRetryable: (e) => !ANSWERS.some((c) => e instanceof c),
      onRetry: ({ attempt, error, delayMs }) => {
        log.warn('a schema step failed; it is tried again', error, {
          store: item.store,
          collection: item.collection,
          step,
          attempt,
          delayMs,
        });
      },
    });
  }

  uniques(repo: Repo): readonly EntityUniqueIndex[] {
    const def = repo.definition;
    const collection = repo.storage.collection;
    const iso = this._isolation(def);
    return [...def.fields.values()].flatMap((field): EntityUniqueIndex[] => {
      if (field.unique === undefined) {
        return [];
      }
      const withPaths = field.unique.with.map((n) => {
        const other = def.fields.get(n);
        return other === undefined ? n : this._path(other);
      });
      // A `with` field may be an isolation field already.
      const fields = new Set([...iso, this._path(field), ...withPaths]);
      return [
        {
          field: field.name,
          path: this._path(field),
          withPaths,
          index: { ...this._index(collection, [...fields], true), where: [LIVE] },
        },
      ];
    });
  }

  format(plan: readonly EntitySchemaCollection[]): string {
    if (plan.length === 0) {
      return 'No collections: no repository is declared.\n';
    }
    const lines: string[] = [];
    let store: string | undefined;
    for (const item of plan) {
      if (item.store !== store) {
        store = item.store;
        lines.push(`store ${item.store} (${item.tech})`);
      }
      lines.push(`  collection ${item.collection}  [${item.entities.join(', ')}]`);
      const width = Math.max(0, ...item.indexes.map((i) => i.name.length));
      for (const index of item.indexes) {
        const where = (index.where ?? []).map(
          (c) => `${c.path} ${c.op}${c.values === undefined ? '' : ` ${JSON.stringify(c.values)}`}`,
        );
        lines.push(
          `    ${index.name.padEnd(width)}  ${index.unique === true ? 'unique ' : ''}${index.isList === true ? 'list ' : ''}(${index.fields.join(', ')})${
            where.length === 0 ? '' : ` where ${where.join(' and ')}`
          }`,
        );
      }
    }
    return `${lines.join('\n')}\n`;
  }

  /**
   * The task: `--dry-run` prints the plan, otherwise applies it and prints what it ensured;
   * `--store <name>` (repeated) limits it to those stores.
   * @throws {DeveloperError} `leyyo.entity.schema.invalid-argument`.
   */
  async run(args: readonly string[]): Promise<void> {
    const { isDryRun, options } = this._args(args);
    if (isDryRun) {
      process.stdout.write(
        `entity.schema --dry-run: nothing changed\n${this.format(this.plan(options))}`,
      );
      return;
    }
    const applied = await this.finish(options);
    process.stdout.write(`entity.schema: ensured\n${this.format(applied)}`);
  }

  /**
   * The arguments of the task.
   * @throws {DeveloperError} `leyyo.entity.schema.invalid-argument`.
   */
  private _args(args: readonly string[]): {
    readonly isDryRun: boolean;
    readonly options: EntitySchemaOptions;
  } {
    let isDryRun = false;
    const stores: string[] = [];
    for (let at = 0; at < args.length; at++) {
      const arg = args[at] ?? '';
      if (arg === '--dry-run') {
        isDryRun = true;
      } else if (arg === '--store' && (args[at + 1] ?? '') !== '') {
        stores.push(args[at + 1] ?? '');
        at++;
      } else if (arg.startsWith('--store=') && arg.length > '--store='.length) {
        stores.push(arg.slice('--store='.length));
      } else {
        throw new DeveloperError(
          'leyyo.entity.schema.invalid-argument',
          `entity.schema does not take ${arg === '' ? 'an empty argument' : arg}`,
          {
            argument: arg,
            hint: 'entity.schema takes --dry-run (print the plan only) and --store <name> (only that record store, repeatable).',
            fix: 'Run leyyo run entity.schema --dry-run to see the plan, then leyyo run entity.schema to apply it.',
          },
        );
      }
    }
    return { isDryRun, options: stores.length === 0 ? {} : { stores } };
  }

  /**
   * The ordinary indexes of a record collection: per filterable or sortable field and per nested
   * ref whose hops are all filterable (isolation first), per related id a worker looks up and the purge of marked records; the isolation alone
   * when nothing else starts with it.
   */
  private _records(def: EntityDefinition, collection: string): StoreIndex[] {
    const iso = this._isolation(def);
    const out: StoreIndex[] = [];
    for (const field of def.fields.values()) {
      const path = this._path(field);
      const isListed = field.flags.isFilterable || field.flags.isSortable;
      if (!isListed || !this._hasSingleValue(def, field) || iso.includes(path)) {
        continue;
      }
      out.push(this._index(collection, [...iso, path]));
    }
    // A nested ref a caller filters by (`brand.country.id`): every hop of its path is
    // `@Filterable`, the owner's field and each field of the refs on the way (entity-633).
    for (const p of entityMeta.graph().paths) {
      const isFiltered = p.hops.every(
        (h) => entityMeta.of(h.owner).fields.get(h.field)?.flags.isFilterable === true,
      );
      if (p.owner === def.cls && p.hops.length > 1 && !p.isMany && isFiltered) {
        out.push(this._index(collection, [...iso, `${p.path}.id`]));
      }
    }
    if (iso.length > 0 && out.length === 0) {
      out.push(this._index(collection, iso));
    }
    // The owners the workers update, mark or cascade, and those a delete is refused for (only by
    // their own ref, never a nested one), across isolations.
    for (const p of entityMeta.graph().paths) {
      const isAsked = p.onDelete === 'restrict' ? p.hops.length === 1 : p.onDelete !== 'keep';
      if (p.owner === def.cls && !p.isMany && (p.isCurrent || isAsked)) {
        out.push(this._index(collection, [`${p.path}.id`]));
      }
    }
    // The children of a polymorphic parent, by its URN: a list of them and the cascade, across
    // isolations (a global parent has children in every isolation).
    for (const field of polymorphicParents.fieldsOf(def)) {
      out.push(this._index(collection, [field.name]));
    }
    if (def.hasSoftDelete) {
      // The purge (`purgeTrash`): the records marked deleted by the time of their mark, across
      // isolations, partial on the marked ones so the live records never weigh on it. No index
      // on `_trashId` alone: since recovery left (prd.11.5) nothing looks a record up by it.
      out.push({
        ...this._index(collection, ['updatedAt', 'id']),
        where: [{ path: '_trashId', op: 'not-undefined' }],
      });
    }
    // The lists other packages query on every record (the record ACL), over their elements.
    for (const path of new Set([...this._lists.values()].flat())) {
      out.push({ ...this._index(collection, [path]), isList: true });
    }
    // The single internal values other packages look up, partial on the value they look for.
    for (const { path, when } of [...this._internals.values()].flat()) {
      const index = this._index(collection, [...iso, path]);
      out.push(
        when === undefined ? index : { ...index, where: [{ path, op: 'eq', values: [when] }] },
      );
    }
    return out;
  }

  /** The paths of the isolation values in a record. */
  private _isolation(def: EntityDefinition): string[] {
    return def.isolation.map((name) => `${name}.id`);
  }

  /** Where a field's value is compared: the id of a ref, else the field (a parent's URN too). */
  private _path(field: EntityField): string {
    const isRef =
      field.relation !== undefined ||
      field.enum !== undefined ||
      (field.polymorphic !== undefined && field.polymorphic.role !== 'parent');
    return isRef && !this._isMany(field) ? `${field.name}.id` : field.name;
  }

  /**
   * Whether a field has one value to index: not a list, a text per language or an object. An
   * ordinary index holds the whole value, which databases limit (about 2.7 KB in a B-tree of
   * PostgreSQL), so a larger object would refuse the write (entity-t1170); the filters and sorts of
   * its fields (`ext.code`) never read it.
   */
  private _hasSingleValue(def: EntityDefinition, field: EntityField): boolean {
    if (this._isMany(field) || field.flags.isI18n) {
      return false;
    }
    if (
      field.relation !== undefined ||
      field.enum !== undefined ||
      field.polymorphic !== undefined
    ) {
      return true;
    }
    const type = filterCheck.typeOf(def.cls, field.name);
    return type !== 'object' && type !== 'array';
  }

  private _isMany(field: EntityField): boolean {
    return (
      field.relation?.isMany === true ||
      field.enum?.isMany === true ||
      field.polymorphic?.isMany === true
    );
  }

  /** An index with its name: `ix_` or `ux_`, the collection and the fields in snake_case. */
  private _index(collection: string, fields: readonly string[], isUnique = false): StoreIndex {
    const words = [collection, ...fields].map((f) =>
      f
        .split('.')
        .map((s) =>
          s
            .replace(/^_+/, '')
            .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
            .replace(/[^A-Za-z0-9_]/g, '_'),
        )
        .join('_')
        .toLowerCase(),
    );
    let name = `${isUnique ? 'ux' : 'ix'}_${words.join('_')}`;
    if (name.length > MAX_NAME) {
      const hash = createHash('sha256').update(name).digest('hex').slice(0, 8);
      name = `${name.slice(0, MAX_NAME - hash.length - 1)}_${hash}`;
    }
    return { name, fields: [...fields], ...(isUnique ? { unique: true } : {}) };
  }

  /**
   * Adds an index to a collection once.
   * @throws {DeveloperError} `leyyo.entity.schema.index-name-clash`.
   */
  private _add(planned: Planned, index: StoreIndex): void {
    const found = planned.indexes.get(index.name);
    if (found === undefined) {
      planned.indexes.set(index.name, index);
      return;
    }
    if (JSON.stringify(found) !== JSON.stringify(index)) {
      throw new DeveloperError(
        'leyyo.entity.schema.index-name-clash',
        `Two different indexes of ${planned.collection} are named ${index.name}`,
        {
          store: planned.store,
          collection: planned.collection,
          name: index.name,
          fields: [found.fields, index.fields],
          hint: 'Index names come from the collection and the fields in snake_case, so fields that differ only in case or separators (fooBar, foo_bar) get one name.',
          fix: 'Rename one of the fields, or keep the entities that clash in collections of their own (the collection option of the repository).',
        },
      );
    }
  }
}

const impl = new EntitySchemaImpl();

/** The collections and indexes of the entities, and the task `entity.schema`. */
export const entitySchema: EntitySchema = impl;

// The step `entity` of `leyyo run core.schema`, the one deploy step of every package's schema.
schemaSteps.add({
  name: 'entity',
  plan: () =>
    impl
      .format(impl.plan())
      .split('\n')
      .filter((line) => line !== ''),
  apply: async () => {
    await impl.finish({});
  },
});

// `leyyo run entity.schema [--dry-run] [--store <name>]`, the entity step alone (`--store`
// limits it); defined once, when the package loads.
if (tasks.find(TASK) === undefined) {
  tasks.define({
    name: TASK,
    description: 'Creates the collections and indexes of the entities',
    run: (args) => impl.run(args),
  });
}
