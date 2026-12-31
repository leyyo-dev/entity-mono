import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  asl,
  BaseError,
  AUTH_SCHEME,
  callScope,
  connections,
  DeveloperError,
  developerWarnings,
  fieldGuard,
  fieldsOf,
  getFqn,
  logger,
  piiMasker,
  parseInput,
  PartialType,
  GatewayTimeoutError,
  permissionCheck,
  ServiceUnavailableError,
  TooManyRequestsError,
  settings,
  stereotypes,
  token,
  ValidationError,
  contractNames,
  valueDisplays,
  type AnyClass,
  type DtoClass,
  type ErrorParams,
  type TransitionMap,
  FieldIssueList,
  formatType,
  TypeMismatchError,
} from '@leyyo/core';
import { i18n } from '@leyyo/common-i18n';
import { cache, type CacheBase } from '@leyyo/cache';
import { uuidTool } from '@leyyo/util-uuid';
import { retryTool } from '@leyyo/util-retry';
import {
  RECORD_DEFAULT_NAME,
  StoreAbortedError,
  StoreChangedError,
  StoreExistsError,
  StoreMissingError,
  StoreRegexLimitError,
  recordStores,
  type StoreCollection,
  type StoreCondition,
  type StoreHaving,
  type StoreOrder,
  type StoreRecord,
  type RecordStore,
  type StoreTransaction,
  type StoreValue,
  type StoreScalar,
  type StoreWhere,
} from '@leyyo/record';
import {
  LookupKeyItems,
  type MoneyDimension,
  type UnitDimension,
  type FilterOp,
  type FilterRequest,
  type FilterWhere,
  type ListResponse,
  type DisplayLookup,
  type RecordIdentity,
  type ReportRequest,
  type ReportRow,
  type Stored,
  type StoredFields,
  type SysUser,
} from '@leyyo/entity-types';
import type { CascadeAction } from './cascade-action.ts';
import { entityContext } from './context.ts';
import { clients, users } from './sys-user-hooks.ts';
import { queryFilters, type QueryFilterAnswer, type QueryUse } from './query-filter.ts';
import { storeMatcher } from '@leyyo/record';
import { datePartsTool } from './date-parts.ts';
import { searchCopy, secretCopy } from './search-copy.ts';
import { mergePatch } from './merge-patch.ts';
import { jsonPatch, type JsonPatchOperation } from './json-patch.ts';
import { reportYaml } from './report-yaml.ts';
import './stereotypes.ts';
import type { EntityDocument } from './decorators.ts';
import { AcrossDeniedError } from './errors/across-denied.error.ts';
import { ExchangeRateMissingError } from './errors/exchange-rate-missing.error.ts';
import { FilterFieldError } from './errors/filter-field.error.ts';
import { InvalidFilterError } from './errors/invalid-filter.error.ts';
import { InvalidPageTokenError } from './errors/invalid-page-token.error.ts';
import { listPageToken } from './list-page-token.ts';
import { InvalidCodeError } from './errors/invalid-code.error.ts';
import { InvalidExchangeError } from './errors/invalid-exchange.error.ts';
import { InvalidUnitError } from './errors/invalid-unit.error.ts';
import { unitTable } from './unit-table.ts';
import { InvalidRefError } from './errors/invalid-ref.error.ts';
import { IsolationMissingError } from './errors/isolation-missing.error.ts';
import { FieldNotWritableError } from './errors/field-not-writable.error.ts';
import { nodeTakes } from './node-takes.ts';
import type { EraseWork } from './erase-plan.ts';
import type { ErasureLeft } from './erasure-left.ts';
import type { ErasureResult } from './erasure.ts';
import { recordHolds } from './record-hold.ts';
import { RecordHeldError } from './errors/record-held.error.ts';
import { RecordInUseError } from './errors/record-in-use.error.ts';
import { RecordNotFoundError } from './errors/record-not-found.error.ts';
import { RecordOutOfReachError } from './errors/record-out-of-reach.error.ts';
import { StateTransitionDeniedError } from './errors/state-transition-denied.error.ts';
import { RecordActionDeniedError } from './errors/record-action-denied.error.ts';
import { RawDeniedError } from './errors/raw-denied.error.ts';
import { RollupIsolationDeniedError } from './errors/rollup-isolation-denied.error.ts';
import { RollupIsolationMissingError } from './errors/rollup-isolation-missing.error.ts';
import { RelationNotFoundError } from './errors/relation-not-found.error.ts';
import { ReportSyntaxError } from './errors/report-syntax.error.ts';
import { lostClears, type LostClearSource } from './lost-clears.ts';
import { RevisionConflictError } from './errors/revision-conflict.error.ts';
import { BulkStalledError } from './errors/bulk-stalled.error.ts';
import { BulkUnreadableError } from './errors/bulk-unreadable.error.ts';
import { RecordBehindError } from './errors/record-behind.error.ts';
import { WorkerStoppedError } from './errors/worker-stopped.error.ts';
import { UniqueConflictError } from './errors/unique-conflict.error.ts';
import { UnknownFieldError } from './errors/unknown-field.error.ts';
import { ReservedIdError } from './errors/reserved-id.error.ts';
import { seedScope } from './seed-scope.ts';
import { filterCheck, type FilterFieldPolicy } from './filter-check.ts';
import type { EntityGraph, GraphPath } from './graph.ts';
import {
  entityMeta,
  type EntityDefinition,
  type EntityField,
  type EntityFieldPart,
  type RefFieldNode,
  type RefShape,
  type DerivedField,
  type RollupField,
} from './meta.ts';
import { entities, type EntitySearchDocument } from './search.ts';
import { entitySchema } from './entity-schema.ts';
import {
  entityReads,
  readCorrelation,
  type EntityRead,
  type EntityReadsData,
  type EntityReadsWriter,
} from './entity-reads.ts';
import { ignoresAudit } from './ignore-audit.ts';
import { entityNames } from './entity-names.ts';
import { entityParts, type PartsWrite } from './entity-parts.ts';
import { fieldPath } from './field-path.ts';
import { encryptedFields } from './encrypted-fields.ts';
import type { EntityNotification, NotificationRecipient } from './entity-notification.ts';
import { notifier } from './notifier.ts';
import { entityFiles } from './file-relations.ts';
import { polymorphicParents } from './polymorphic-parents.ts';
import type { EntityEvent } from './entity-event.ts';
import {
  ENTITY_OUTBOX_COLLECTION,
  ENTITY_TOPICS,
  type EntityEventData,
  type FileChange,
  type FilesEventData,
  type HistoryValue,
  type LifecycleEvent,
  type OutboxEvent,
  type RecordOutboxEvent,
} from './outbox.ts';
import {
  lookupCache,
  lookupSources,
  partsOf,
  sharedLookupCache,
  type LookupSource,
  type RollupRequest,
  type SharedLookups,
} from './relations.ts';
import { derivedCheck } from './derived-check.ts';
import { RelationSettings } from './relation.settings.ts';
import { EntityCacheSettings } from './entity-cache.settings.ts';
import { recordFeeds } from './record-feeds.ts';
import { markerFields } from './marker-fields.ts';
import { repositories, type RepositoriesImpl } from './repositories.ts';
import { entityTransactions, type EntityUnit } from './entity-transaction.ts';
import { TrashSettings } from './trash.settings.ts';
import { RevisionSettings } from './revision.settings.ts';
import type { EntityViewSpec } from './entity-view.ts';
import type {
  RecordBeforeHookContext,
  RecordHookContext,
  RecordHooks,
  RecordWriteHookContext,
} from './record-hooks.ts';
import { entityObservers } from './entity-observers.ts';
import { FQN } from './leyyo/namespace.ts';

/** The isolation values of a record, by name; empty for a global entity. */
export type EntityIsolation = Readonly<Record<string, string>>;

/** Which records `clearCache` clears; every record of the entity without both. */
export interface CacheClearScope {
  /** The isolation values, by name; all of them with `ids`. */
  readonly isolation?: EntityIsolation;
  /** The ids of the records; with them only these. */
  readonly ids?: readonly (string | number)[];
}

/** How a bulk job of the entity workers runs. */
export interface BulkOptions {
  /** Records per batch; 500 by default. */
  readonly batchSize?: number;
  /** The wait between batches, in milliseconds, so a large job stays light; none by default. */
  readonly pauseMs?: number;
  /**
   * Stops the job between two records once aborted, with `WorkerStoppedError`; what is done stays
   * done and the rest is left for a later run (`EntityWorker.stop`).
   */
  readonly signal?: AbortSignal;
  /**
   * Where a job that pages through its records (`encryptStored`, `reindex`) goes on and how far
   * it came: a job ended by its `signal` leaves the place of the last record it handled here, and
   * a later run given the same object reads on after it instead of from the first record. Kept
   * by the caller, in memory only; a job that finds its records by a condition its own writes
   * close (`purgeTrash`) needs no place and only counts here, so a run ended by its `signal` still
   * tells how many it did.
   */
  readonly progress?: BulkProgress;
}

/**
 * How far a paged bulk job came (`BulkOptions.progress`): made empty by the caller
 * (`{ count: 0 }`), written by the job.
 */
export interface BulkProgress {
  /** The condition of the records after the last one handled; none before the first. */
  after?: StoreWhere;
  /** How many records the runs with this progress changed so far. */
  count: number;
}

/** How a page of `listInternal` is cut, and what it does with a record that cannot be read. */
export interface InternalListWindow extends ListWindow {
  /**
   * Called with the error of each record that cannot be read; the page then comes without it. For
   * a job that goes on with the others and fails at its end; never for a question whose answer
   * would grant more without the record. Left out, such a record fails the page.
   */
  readonly onUnreadable?: (error: unknown) => void;
}

/** Whether a list leaves out the records that cannot be read; a function is told of each error. */
type Lenience = boolean | ((error: unknown) => void);

/** Where a repository keeps its records. */
export interface RepoOptions {
  /** The record store, by name; `main` when missing. */
  readonly store?: string;
  /** The collection of the records. */
  readonly collection: string;
  /** The collection of outbox events; `leyyo_broker_outbox` when missing (`EntityOutbox` of `@leyyo/entity/outbox` reads it). */
  readonly outboxCollection?: string;
  /** The cache connection, by name; no cache when missing. */
  readonly cache?: string;
  /** Short kebab-case name in cache keys and URNs; from the FQN when missing (`OrderLine` → `order-line`). */
  readonly name?: string;
  /**
   * How new ids are made: a UUID (default), a counter per isolation, or given by the caller.
   *
   * `uuid` makes a UUID version 7: it starts with the time, so new ids go into a B-tree index in
   * order (above all a clustered primary key, MySQL InnoDB) instead of splitting its pages, and
   * sort roughly by creation. Records made before (version 4 ids) keep their ids; both are UUIDs
   * of the same form, so reads, lookups and relations take either.
   * @see RFC 9562 5.7
   */
  readonly ids?: 'uuid' | 'counter' | 'given';
  /**
   * Lets the entity's FQN start with `leyyo.`, which applications never use: only for an entity a
   * leyyo package ships (the runs of `@leyyo/saga`). A broker refuses topics starting with
   * `leyyo.`, so such an entity writes no record events of its own: no lifecycle events, no trash,
   * no lookup fields, no relations to it.
   * @internal
   */
  readonly leyyoOwned?: boolean;
}

/** Where a repository keeps its records and its events, defaults filled in. */
export interface RepoStorage {
  /** The record store, by name. */
  readonly store: string;
  /** The collection of the records (with their unique key documents and id counters). */
  readonly collection: string;
  /** The collection of outbox events. */
  readonly outboxCollection: string;
}

/**
 * The window of a list: corrected to 1–100 records (20 when missing or not a number) and an offset
 * of 0–10000 (0 when missing or not a number), never refused.
 */
export interface ListWindow {
  readonly limit?: number;
  readonly offset?: number;
  /** Reads writes made just before; slower. */
  readonly isConsistent?: boolean;
  /**
   * What a search text looks at: `all` texts (a list, the default) or the `high` and `middle`
   * fields only (`suggest`, the lookup search).
   */
  readonly scope?: 'all' | 'suggest';
  /**
   * Only these dotted paths of each record, read from the store alone (`id` always comes too):
   * `['name', 'brand.id']`. A record of an older schema is read whole, upgraded, then cut, so the
   * paths are those of the current schema. For reads that need a few fields, like the lookups
   * (`lookupSelect`). `views` takes such records too: it fills the refs of the paths read and
   * answers the fields computed on read that were selected (a list with `fields`).
   */
  readonly select?: readonly string[];
  /**
   * `false` leaves the count out (`count=false`, the leyyo rule `pag.7.4`): the list reads one
   * record past its `limit` and answers `more` instead of `total` (`pagination: { limit, offset,
   * more }`), one query in place of two. For lists that page forward ("load more", an export) over
   * a large table, where counting every match costs more than the page itself. Counted when left
   * out.
   */
  readonly shouldCount?: boolean;
  /**
   * The page token of the page before (`pagination.nextPageToken` of its answer; Google AIP-158,
   * the leyyo rule `pag.7`): the page starts after its last record, by keyset over the sort and
   * the id (entity-36). Never counted (`more`, no `total`); the sort, the filters and the search
   * must be those the token was made for, and the offset `0`. For deep pages of large tables,
   * where an offset skips every record before it.
   */
  readonly pageToken?: string;
}

/** The rules of the actions for one call: see `repo.actionRules`. */
export interface ActionRules {
  /** Each action the caller holds on the type, with the answer of the query filter for it. */
  readonly rules: ReadonlyMap<string, QueryFilterAnswer>;
  /** The record paths those answers read. */
  readonly paths: readonly string[];
}

/** A condition of `listInternal` on a path inside an internal field. */
export interface InternalCondition {
  readonly path: string;
  readonly op: FilterOp;
  readonly values?: readonly StoreScalar[];
}

/** Options of `setInternal`. */
export interface SetInternalOptions {
  /** The revision the caller read; another one is `RevisionConflictError`. */
  readonly revision?: number;
}

/** Options of `trash` and `remove`. */
export interface DeleteOptions {
  /**
   * The revision the caller read; another one fails with `RevisionConflictError` and deletes
   * nothing (checked in the delete's transaction).
   */
  readonly revision?: number;
}

/** Which isolations `repo.across()` reads. */
export interface AcrossOptions {
  /**
   * The isolations to read, each by the names of the entity's isolation: a name left out takes
   * every value (`[{ tenant: 't1' }, { tenant: 't2' }]`, `[{ region: 'eu' }]`); every isolation when
   * missing, none when empty.
   * @throws {DeveloperError} `leyyo.entity.across-invalid-isolation` for a name the entity has not,
   * or a value that is empty or holds `::`.
   */
  readonly isolations?: readonly EntityIsolation[];
}

/**
 * A read-only view of a repository across isolations (`repo.across()`): the reads of the
 * repository over the records of every isolation the view takes, each record with its isolation
 * fields. Every call asks `permissionCheck` of `@leyyo/core` for the permission `across` of the
 * entity (`<entity FQN>:across`, no fallback: without a security hook it is refused) and is logged
 * (`info`) with the caller, the names of the isolations and how many ids (the ids and the values
 * only at `debug`). The query filter of the call still applies; trashed
 * records are not read; reads go to the store, past the cache. There are no writes.
 *
 * `isolation` of a read by id names the record's isolation; without it the ids are looked up in
 * every isolation of the view, which only ids of the form `uuid` allow (a counter or a given id
 * repeats in each isolation).
 */
export interface AcrossView<T extends EntityDocument, S extends T = Stored<T>> {
  /** The live record of the id in the view, or `undefined`. */
  find(id: string | number, isolation?: EntityIsolation): Promise<S | undefined>;
  /**
   * The live record of the id in the view.
   * @throws {RecordNotFoundError} When there is none.
   */
  get(id: string | number, isolation?: EntityIsolation): Promise<S>;
  /** The live records of the ids in the view, in their order; `undefined` for each missing one. */
  getMany(
    ids: readonly (string | number)[],
    isolation?: EntityIsolation,
  ): Promise<(S | undefined)[]>;
  /** Whether a live record of the id is in the view. */
  exists(id: string | number, isolation?: EntityIsolation): Promise<boolean>;
  /**
   * A page of the live records of the view that match the filter, like `repo.list`; a search
   * text (`query`) is refused, since a search answers in one isolation.
   * @throws {InvalidFilterError}, {FilterFieldError} as `repo.list`, and for a `query`.
   */
  list(request?: FilterRequest, window?: ListWindow): Promise<ListResponse<S>>;
  /** The lookups of the ids in the view, in their order; missing ones are left out. */
  lookups(ids: readonly (string | number)[], isolation?: EntityIsolation): Promise<DisplayLookup[]>;
}

/**
 * A record as the reads and writes of `Repo<E>` give it: `Stored` of the entity class, its system
 * fields typed. A repository without a class type (`Repo`, documents of any shape) gives them as
 * optional, so a cast written before (`doc as { id: string }`) still compiles.
 */
export type StoredRecord<
  E extends object,
  T extends EntityDocument = E & EntityDocument,
> = string extends keyof E ? T & Partial<StoredFields> : Stored<T>;

/** Options of `insert`. */
export interface InsertOptions {
  /**
   * Events of the caller, written to the outbox in the transaction of the write and keyed by the
   * record's URN (`RecordOutboxEvent`); the store needs transactions.
   * @throws {DeveloperError} `leyyo.entity.invalid-event-topic` for a topic a broker refuses.
   */
  readonly events?: readonly RecordOutboxEvent[];
  /**
   * Work of the caller in the transaction of the write, after the record and its events: an area
   * writes its own records with the record, all or none, by joining the transaction
   * (`(tx) => jobs.join(tx).insertIfAbsent(key, job)` of a `RecordCollection` on the same record
   * store). It runs again with each try of an unconditional `update`, in a new transaction, and
   * also when the change leaves every stored value as it is. A collection of another store is a
   * `DeveloperError` (`leyyo.record.foreign-transaction`).
   */
  readonly alongside?: (tx: StoreTransaction) => Promise<void>;
}

/** Options of `update` and `replace`. */
export interface UpdateOptions extends InsertOptions {
  /** The revision the caller read; a different one fails with `RevisionConflictError`. */
  readonly revision?: number;
  /** Fields to remove. */
  readonly unset?: readonly string[];
}

/** One try of a change (`_updateOnce`): `isErasure` for the write of `erasePerson`. */
interface UpdateCall extends UpdateOptions {
  /**
   * No caller's rules, and no old values in its events. The rest of an update holds: derived fields,
   * unique keys, files, refs and hooks follow.
   */
  readonly isErasure?: boolean;
}

interface UniqueEntry {
  readonly field: string;
  readonly key: string;
  /** The value of the cache link: the text, with the texts of the `with` fields. */
  readonly value: string;
}

/** An enum ref of a view, with the values its texts are found by. */
interface EnumSlot {
  readonly keys: readonly string[];
  readonly ref: EntityDocument;
}

/** A ref found in a view, waiting for the lookup of its source, an entity by FQN. */
interface Slot {
  readonly entity: string;
  readonly ref: EntityDocument;
}

/** A related value going in: the field, its item, and the entity it names. */
interface RelatedItem {
  readonly field: EntityField;
  readonly entity: string;
  /** The id or the code as sent. */
  readonly value: string | number;
}

/** The reads of one tick for one isolation, read together. */
interface ReadBatch {
  readonly ids: Set<string>;
  readonly result: Promise<ReadonlyMap<string, ReadRecord>>;
}

/** A column of a report: a field read from the records of a grouped relation. */
interface ReportColumn {
  readonly name: string;
  /** The grouped relation it is read below. */
  readonly group: string;
  readonly target: AnyClass;
  /** The fields from the related record on: relations, then the field. */
  readonly rest: readonly string[];
}

/** One step of a path to a ref: the field, and whether it holds a list. */
interface PathHop {
  readonly field: string;
  readonly isMany: boolean;
}

/** What a bulk job did with one record: changed it, left it for good, or met a concurrent write. */
type BulkStep = 'done' | 'skip' | 'retry';

/** What one try of `insert` wrote, for the work after its write. */
interface InsertedRecord {
  readonly iso: readonly string[];
  readonly id: string;
  readonly doc: EntityDocument;
  readonly uniques: readonly UniqueEntry[];
  readonly isGivenId: boolean;
}

/** A clear of the cache that failed while it was unavailable, kept to be done again. */
interface LostClear {
  readonly iso: readonly string[];
  readonly id: string;
  /** The revision the record's key is retired with; `undefined`: the key is removed. */
  readonly revision: number | undefined;
  /** Links of unique values to remove with the record's reference. */
  readonly links: readonly string[];
  /** Whether the record's keys are to clear. */
  readonly isRecord: boolean;
  /** Whether the record's key in the shared lookup cache is to retire. */
  readonly isLookup: boolean;
}

/** How a write of a fed record went: written, changed meanwhile, or gone. */
type FedWrite = 'done' | 'changed' | 'missing';

/**
 * An outbox event before it is written: the write gives it its `createdAt`, its `revision` and its
 * place in the write (`seq`, see `_emitter`).
 */
type OutboxDraft = Omit<OutboxEvent, 'createdAt' | 'revision' | 'seq'>;

/** Writes the events of one write of a record, in order (see `_emitter`). */
type EventEmitter = (draft: OutboxDraft | undefined) => Promise<void>;

/**
 * The lifecycle events of an entity that leyyo itself reads in this process, by what is declared:
 * the delete events (a relation to it marks or cascades, a polymorphic parent may name it), or
 * every event (a stored rollup counts it).
 */
interface DerivedNeeds {
  readonly hasDeletes: boolean;
  readonly hasAll: boolean;
}

/** The lifecycle events of a deletion: what marks, cascades and feeds act on. */
const DELETE_LIFECYCLE: readonly LifecycleEvent[] = ['record-trashed', 'record-removed'];

/** Every lifecycle event. */
const LIFECYCLE_EVENTS: readonly LifecycleEvent[] = [
  'record-created',
  'record-updated',
  ...DELETE_LIFECYCLE,
];

/** An exchange field as stored. */
type StoredExchange = MoneyDimension & { readonly values: Record<string, number> };

/**
 * What the caller of a call may see, for its filters, sorts and reports (`_viewer`): a path of the
 * entity, and a field of a class it reaches.
 */
interface CallerViewer {
  /** Whether every step of a path (`brand.name`, `tags[].id`) is a field the caller sees. */
  isVisible(path: string): boolean;
  /** Whether the caller sees a field of a class. */
  sees(cls: AnyClass, field: string): boolean;
}

/** What a caller's delete is checked for, on the record its transaction read. */
interface DeleteCall {
  /** The verb the state of the record must allow (`actionsOf`). */
  readonly action?: string;
  /** The revision the caller read. */
  readonly expected?: number | undefined;
  /** The relation that refuses it (`_restrictedBy`). */
  readonly restriction?: Restriction;
  /** The revision `_restrictedBy` read the record at; at another one it is asked again. */
  readonly asked?: number;
  /** The erasure of a person removes it: the event carries no value it held. */
  readonly isErasure?: boolean;
}

/** A relation with `onDelete: 'restrict'`, seen from the record it names. */
interface Restriction {
  /** The repository of the records that hold the relation. */
  readonly owner: Repo;
  readonly field: string;
  readonly isMany: boolean;
  /** The field holds the URN of its polymorphic parent, not a ref. */
  readonly isParent: boolean;
}

/** A trash or a remove that was written, for its cache and its `after*` hooks. */
interface HookedWrite {
  readonly revision: number;
  readonly uniques: UniqueEntry[];
  readonly record: EntityDocument;
  readonly isSystem: boolean;
}

/** The failures of a write that say the record is not what the call read before. */
const READ_AGAIN = [
  RevisionConflictError,
  UniqueConflictError,
  RecordNotFoundError,
  StoreAbortedError,
  StoreChangedError,
];

const SYSTEM = ['id', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];
/**
 * The kinds of a call a caller makes from outside the service, as `fieldGuard.authorizeWrite` of
 * `@leyyo/core` tells a caller from the system; an authenticated call (an event with a token) is a
 * caller too.
 */
const CALLER_KINDS: readonly string[] = ['http', 'graphql', 'ws', 'grpc', 'mqtt'];
/** The permission that opens the record markers (`@Owner`, `@Parent`, ...) to a caller. */
const SET_MARKER = 'set-marker';
/** The `_` fields the repository writes itself; `setInternal` never touches them. */
const OWN_INTERNAL = ['_revision', '_schema', '_trashId', '_blind'];
/** What every write changes by itself; a `record-updated` never names them among its fields. */
const WRITE_MARKS = ['updatedAt', 'updatedBy', '_revision', '_schema'];
const INTERNAL = /^_[a-z][A-Za-z0-9]*$/;
/** A path inside an internal field (`_auth.allowTokens`), for `listInternal`. */
const INTERNAL_PATH = /^_[a-z][A-Za-z0-9]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
/** The operators of `listInternal`: those of tokens and ids. */
const INTERNAL_OPS: readonly string[] = [
  'eq',
  'in',
  'includes',
  'intersects',
  'not-intersects',
  'empty-array',
  'null',
  'undefined',
];
/** A filter path through list elements: `tags[].id`, `lines[].parts[].sku`; never ending in `[]`. */
const LIST_PATH = /^[A-Za-z_$][\w$]*(\[\])?(\.[A-Za-z_$][\w$]*(\[\])?)*$/;
const ALWAYS_LISTABLE = ['id', 'createdAt', 'updatedAt'];
/** The most paths of one `fields` (the leyyo rule `pag.2.5`). */
const MAX_SELECT = 50;
/** The parts of `createdBy` / `updatedBy` (`SysUser`) every list may filter on, as texts. */
const SYS_USER_PATHS: ReadonlySet<string> = new Set(
  ['createdBy', 'updatedBy'].flatMap((by) =>
    ['user', 'client', 'actor', 'kind', 'source'].map((part) => `${by}.${part}`),
  ),
);
const NEGATIVE = '!';
/** What the keys of a global entity start with in a store with `hasIsolationKeys`. */
const GLOBAL_KEY = '_';
const TTL = 600;
const NEGATIVE_TTL = 300;
/** The most records a bulk job leaves aside (`skip`) before it stops with `BulkStalledError`. */
const BULK_SKIPPED_MAX = 1000;

/** The ids of the records an erasure left that its report names, per cause. */
const ERASURE_IDS_MAX = 100;
/** How often a paged job reads and handles again a record written meanwhile. */
const PAGE_RETRIES = 5;
/** The window of a list or a report (`g:pag.2.7`): out of range is corrected, never refused. */
const LIMIT = { min: 1, max: 100, default: 20, maxOffset: 10_000 };
/** The most ids a search answers (`g:pag.2.7`). */
const SEARCH_IDS_MAX = 1000;
/** The longest search text sent. */
const SEARCH_QUERY_MAX = 200;

/** The form of a UUID id. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The form of an integer or bigint id sent as a text. */
const INTEGER = /^-?\d+$/;
/** The request memo of the records read in one call (`asl.memo`). */
const MEMO = token<Map<string, EntityDocument | undefined>>('leyyo.entity.memo');
/** The records whose read is kept already in the call. */
const READ_SEEN = token<Set<string>>('leyyo.entity.readSeen');

const log = logger.named(FQN.of('Repo'));
/** The stored rollups warned about for having no source, once each per process. */
const UNSOURCED_ROLLUPS = new Set<string>();
const registry = repositories as RepositoriesImpl;

/** The errors of a stored record that cannot be opened or upgraded, told from those of the store. */
const UNREADABLE = new WeakSet<object>();

/** A record of a joined read that failed alone: the callers that asked for it get its error. */
class FailedRecord {
  constructor(readonly error: unknown) {}
}

/** What a read gives for an id: its record, `undefined` for none, or its own failure. */
type ReadRecord = EntityDocument | FailedRecord | undefined;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The text of a unique value: a ref counts by its id. */
const scalar = (v: unknown): string => {
  const raw = isObject(v) && v['id'] !== undefined ? v['id'] : v;
  if (typeof raw === 'string') {
    return raw;
  }
  return ['number', 'boolean', 'bigint'].includes(typeof raw) ? String(raw) : JSON.stringify(raw);
};

/**
 * The forms an id known only as a text (an event, a key, a call of another service) may be stored
 * in: the text, and the number when the text is one (`ids: 'counter'`, a given number). A store
 * compares a value with its own type only, so a condition on the text alone misses `{ id: 1 }`.
 */
const idForms = (id: string): StoreScalar[] => {
  const number = Number(id);
  return Number.isFinite(number) && String(number) === id ? [id, number] : [id];
};

/** The condition that the id at `path` of a ref is `id`, in the form it is stored in (`idForms`). */
const idIs = (path: string, id: string): StoreCondition => {
  const values = idForms(id);
  return { path, op: values.length === 1 ? 'eq' : 'in', values };
};

const kebab = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();

/**
 * The repository of an entity: reads through the cache (cache-aside, negative entries, one store
 * read per key at a time), writes with system fields, refs, unique keys and revisions, and keeps
 * every read and write inside the caller's isolation and away from trashed records.
 *
 * ```ts
 * @Injectable()
 * class ProductRepo extends Repo<Product> {
 *   constructor() { super(Product, { collection: 'products', cache: 'main' }); }
 * }
 * ```
 */
export abstract class Repo<
  E extends object = EntityDocument,
  // The record as the repository handles it: the entity class with its fields as a document. A
  // decorated class has no index signature, so `Repo<Bike>` takes it as it is; never given.
  T extends EntityDocument = E & EntityDocument,
> {
  /** The entity class. */
  readonly cls: AnyClass;
  /** Short name in cache keys and URNs. */
  readonly name: string;
  private readonly _options: RepoOptions;
  /** The entity's `@Field`s, each optional: what `_typed` checks a write against; made once. */
  private _inputDto: DtoClass | undefined;
  private readonly _flights = new Map<string, Promise<ReadRecord>>();
  /** The records `pick` cut, with their `select`: they answer only the computed fields asked for. */
  private readonly _picked = new WeakMap<object, readonly string[]>();
  /** The relations stored rollups may count by (`_rollupVias`). */
  private _rollupViaCache: readonly string[] | undefined;
  /** The names of the `@InEvent` fields (`_inEventNames`). */
  private _inEventCache: readonly string[] | undefined;
  /** The lifecycle events leyyo itself reads of this entity (`_derivedNeeds`), per `repositories.count`. */
  private _derivedNeedCache: { readonly count: number; readonly needs: DerivedNeeds } | undefined;
  /** The relations that refuse a delete of this entity (`_restrictions`), per `repositories.count`. */
  private _restrictionCache:
    { readonly count: number; readonly owners: readonly Restriction[] } | undefined;
  /** Whether the protection of the history values was checked (`_assertHistory`). */
  private _isHistoryChecked = false;
  /** The names of the entity's fields (`_fieldNames`). */
  private _fieldNameSet: ReadonlySet<string> | undefined;
  /**
   * The clears of the cache that failed while it was unavailable, by record key, oldest first; done
   * again once the cache answers (`_replay`), at the latest by `lostClears`.
   */
  private readonly _lost = new Map<string, LostClear>();
  /** How many clears of committed writes run or wait now, by the key of the record. */
  private readonly _clearing = new Map<string, number>();
  /** How many lost clears were dropped past `EntityCacheSettings.lostMax` since the last replay. */
  private _lostDropped = 0;
  private _replayedAt = 0;
  private _replaying: Promise<void> | undefined;
  /** The lost clears for `lostClears`, which does them again when the repository is idle. */
  private _lostSource: LostClearSource | undefined;
  /** The fields with `@Transitions` and their maps (`_transitions`). */
  private _transitionMaps: ReadonlyMap<string, TransitionMap> | undefined;
  // The reads waiting for the end of the tick, by isolation.
  private readonly _batches = new Map<string, ReadBatch>();
  private _isVerified = false;
  private _checkedStore: RecordStore | undefined;
  // The store whose outbox collection was found for the events a call brings (`_needOutbox`).
  private _outboxStore: RecordStore | undefined;
  private _usedCache: CacheBase | undefined;
  // The keys a running transaction inserts, with the field each one claims.
  private readonly _claims = new WeakMap<StoreTransaction, Map<string, string>>();
  private _graphCache: EntityGraph | undefined;
  /** The repository itself and the observers of its entity (`_hooks`), found at the first write. */
  private _hookList: readonly RecordHooks<T>[] | undefined;
  // The unique indexes of the records: name to field, and field to the paths of its values.
  private _uniqueIndexes: ReadonlyMap<string, string> | undefined;
  private _uniquePaths: ReadonlyMap<string, readonly string[]> | undefined;

  /**
   * Registers the repository of the entity.
   * @throws {DeveloperError} `leyyo.entity.not-entity`, `leyyo.entity.duplicate-repository`,
   * `leyyo.entity.invalid-topic-fqn` (`entityNames.assertTopics`);
   * `leyyo.entity.code-needs-id-form` for a code field (`@Unique({ isCode: true })`) when the ids
   * are given: a given id has no form a code could be told apart from.
   */
  protected constructor(cls: AnyClass, options: RepoOptions) {
    const def = entityMeta.of(cls);
    if (def.code !== undefined && options.ids === 'given') {
      throw new DeveloperError(
        'leyyo.entity.code-needs-id-form',
        `${def.fqn}.${def.code}: a code needs ids of a form (uuid or counter) to be told apart from them`,
        {
          entity: def.fqn,
          field: def.code,
          hint: 'A related value with the form of an id is read as an id, else as a code; given ids have no form to tell them apart.',
          fix: `Use ids: 'uuid' (default) or ids: 'counter' in the repository options, or drop isCode from the @Unique of ${def.code}.`,
        },
      );
    }
    entityNames.assertTopics(def.fqn, options.leyyoOwned === true);
    this.cls = cls;
    this._options = options;
    this.name = options.name ?? kebab(def.fqn.split('.').pop() ?? cls.name);
    registry.add(cls, this);
    stereotypes.$leyyo.mark(this.constructor, 'repository');
  }

  /** The definition of the entity. */
  get definition(): EntityDefinition {
    return entityMeta.of(this.cls);
  }

  /**
   * The fields whose values never go to a copy outside the record (a search document, a mirror):
   * the `@Encrypted` and `@Secret` ones, and the `@Pii` ones that are no `@Search` fields.
   */
  get privateFields(): ReadonlySet<string> {
    return encryptedFields.privateOf(this.cls, this.definition);
  }

  /** Where the records and events are kept; `entitySchema` plans from it. */
  get storage(): RepoStorage {
    const o = this._options;
    return {
      store: o.store ?? RECORD_DEFAULT_NAME,
      collection: o.collection,
      outboxCollection: o.outboxCollection ?? ENTITY_OUTBOX_COLLECTION,
    };
  }

  // region reads

  /**
   * The live record of the id, or `undefined`. Reads of the same tick are joined into one
   * `getMany`, and the call's memo keeps what was read for the rest of the call.
   */
  async find(id: string | number): Promise<StoredRecord<E, T> | undefined> {
    const found = await this._findLive(id);
    this._noteRecords([found]);
    return this._stored(found);
  }

  /** `find` without a trace of the read. */
  private async _findLive(id: string | number): Promise<T | undefined> {
    const iso = this._iso();
    const filter = await this._filter('read');
    return this._readable(filter, await this._load(iso, String(id)));
  }

  /**
   * The record of the id as the store holds it, for an admin or support view: every field, the
   * repository's own (`_auth`, `_schema`, `_trashId`) and personal or secret values included,
   * encrypted values as their payloads, relations as their refs, an older schema not upgraded,
   * a trashed record too. Read from the store, past the cache. A sensitive read: it needs the
   * permission `raw` of the entity (`<entity FQN>:raw`, no fallback: without a security hook it is
   * refused), the query filter of the call (`read`) still applies, and every call is logged
   * (`info`) with the caller and the id, never the values.
   * @throws {RawDeniedError}, {RecordNotFoundError}
   */
  async raw(id: string | number): Promise<EntityDocument> {
    const fqn = this.definition.fqn;
    if (!permissionCheck.has('raw', fqn, { fallback: false })) {
      throw new RawDeniedError({ entity: fqn, permission: `${fqn}:raw` });
    }
    this._checkId(id);
    const iso = this._iso();
    const filter = await this._filter('read');
    const record = await this._recordAt(this._docKey(iso, String(id)));
    if (record === undefined || this._readable(filter, this._live(record.value)) === undefined) {
      throw new RecordNotFoundError({ entity: fqn, id });
    }
    log.info('a record is read as stored', { entity: fqn, id, caller: this._user() });
    this._noteRead({ kind: 'raw', ids: [String(id)], permission: `${fqn}:raw` });
    return structuredClone<EntityDocument>(record.value);
  }

  /**
   * The live record of the id.
   * @throws {RecordNotFoundError} When there is none.
   */
  async get(id: string | number): Promise<StoredRecord<E, T>> {
    return this._stored(this._found(await this.find(id), id));
  }

  /**
   * The live records of the ids, in their order; `undefined` for each missing one. One read of the
   * cache and one of the store (in parts of `RelationSettings.partSize`) for every id that the
   * call's memo does not hold; reads of the same tick are joined. A record that cannot be read (an
   * `@Encrypted` field that does not open, an upgrade that throws) is `undefined` too, and logged
   * with its id; `get` throws its error.
   */
  async getMany(ids: readonly (string | number)[]): Promise<(StoredRecord<E, T> | undefined)[]> {
    const filter = await this._filter('read');
    const found = await this._getMany(ids, true);
    const shown = found.map((d) => this._readable(filter, d));
    this._noteRecords(shown);
    return shown.map((d) => this._stored(d));
  }

  /**
   * `getMany` without the query filter, for what other records show of their targets: relations of
   * writes, lookups and refs. Never for what a caller asks by id (`getMany` is). With
   * `isLenient` a record that cannot be read is left out and logged, else its error is thrown.
   */
  private async _getMany(
    ids: readonly (string | number)[],
    isLenient = false,
  ): Promise<(T | undefined)[]> {
    const iso = this._iso();
    const keys = ids.map(String);
    const broken = isLenient ? new Map<string, unknown>() : undefined;
    const found = await this._fetch(iso, keys, broken);
    this._logUnreadable(broken);
    return keys.map((id) => found.get(id) as T | undefined);
  }

  /** Whether a live record of the id exists. */
  async exists(id: string | number): Promise<boolean> {
    return (await this._findLive(id)) !== undefined;
  }

  /**
   * The live record whose unique field has the value, or `undefined`. A field unique together
   * with other fields (`@Unique({ with: ['group'] })`) takes their values in `withValues`:
   * `findBy('slot', 's1', { group: 'g1' })`; a ref is given by its id or as `{ id }`.
   * @throws {DeveloperError} `leyyo.entity.not-unique` for a field that is not unique,
   * `leyyo.entity.unique-with-values` when `withValues` does not give exactly its `with` fields.
   */
  async findBy(
    field: string,
    value: unknown,
    withValues?: Readonly<Record<string, unknown>>,
  ): Promise<StoredRecord<E, T> | undefined> {
    const filter = await this._filter('read');
    const found = this._readable(filter, await this._findBy(field, value, withValues));
    this._noteRecords([found]);
    return this._stored(found);
  }

  /** `findBy` without the query filter. */
  private async _findBy(
    field: string,
    value: unknown,
    withValues: Readonly<Record<string, unknown>> = {},
  ): Promise<T | undefined> {
    const spec = this.definition.fields.get(field)?.unique;
    if (spec === undefined) {
      throw new DeveloperError(
        'leyyo.entity.not-unique',
        `findBy needs a unique field; ${this.definition.fqn}.${field} is not`,
        {
          entity: this.definition.fqn,
          field,
          hint: 'findBy reads one record through the unique key or index of the field, which only a @Unique field has.',
          fix: `Mark the field @Unique(), or use filter({ where: [...] }) to find records by ${field}.`,
        },
      );
    }
    const given = Object.keys(withValues);
    const isComplete =
      given.length === spec.with.length &&
      spec.with.every((n) => {
        const v = withValues[n];
        return v !== undefined && v !== null && v !== '';
      });
    if (!isComplete) {
      throw new DeveloperError(
        'leyyo.entity.unique-with-values',
        `findBy of ${this.definition.fqn}.${field} needs the values of ${spec.with.length === 0 ? 'no other fields' : spec.with.join(', ')}`,
        {
          entity: this.definition.fqn,
          field,
          with: spec.with,
          given,
          hint: 'A value unique together with other fields is found only with the values of all of them, and only of them.',
          fix:
            spec.with.length === 0
              ? `Call findBy('${field}', value) without withValues.`
              : `Give every field of with: findBy('${field}', value, { ${spec.with.map((n) => `${n}: ...`).join(', ')} }).`,
        },
      );
    }
    const iso = this._iso();
    const text = scalar(value);
    const withTexts = spec.with.map((n) => scalar(withValues[n]));
    const link = this._cacheKey(
      iso,
      `#${encodeURIComponent(field)}`,
      this._linkValue(text, withTexts),
    );
    // A record whose unique value and `with` values are the ones asked for.
    const isMatch = (doc: EntityDocument): boolean =>
      scalar(fieldPath.get(doc, field)) === text &&
      spec.with.every((n, at) => scalar(fieldPath.get(doc, n)) === withTexts[at]);
    // The link holds the full key of the record: one command reads both on Redis, and drops a
    // link whose record is gone. A link has no entry of "not found": a record added a moment ago,
    // on another pod too, is found at once. Inside a transaction no cache is read or filled: it
    // holds the record from before the writes made there, and what is read there may roll back.
    const isOpen = this._unit() !== undefined || entityTransactions.isJoined(this._store());
    const linked = isOpen ? undefined : await this._cacheFollow(link);
    if (linked !== undefined && linked !== NEGATIVE) {
      // A record that cannot be read leaves the link stale too: it is read from the store again.
      const cached = this._parseCached(link, linked);
      const isStale =
        cached !== undefined && this._isLost(this._cacheKey(iso, '@', String(cached['id'])));
      if (cached !== undefined && !isStale && isMatch(cached)) {
        this._memo()?.set(this._memoKey(iso, String(cached['id'])), cached);
        return structuredClone(cached) as T;
      }
      await this._cacheDelete([link]);
    }
    const id = this._hasUniqueIndexes()
      ? await this._idByIndex(iso, field, [value, ...spec.with.map((n) => withValues[n])])
      : await this._idByKey(iso, field, [text, ...withTexts]);
    const doc = id === undefined ? undefined : await this._load(iso, id);
    if (doc === undefined || !isMatch(doc)) {
      return undefined;
    }
    if (!isOpen) {
      await this._cacheLink(iso, String(doc['id']), [link]);
    }
    return doc;
  }

  /**
   * The live record whose unique field has the value; `withValues` as in `findBy`.
   * @throws {RecordNotFoundError} When there is none.
   */
  async getBy(
    field: string,
    value: unknown,
    withValues?: Readonly<Record<string, unknown>>,
  ): Promise<StoredRecord<E, T>> {
    return this._stored(this._found(await this.findBy(field, value, withValues), scalar(value)));
  }

  /**
   * A page of the live records that match the filter, with the paging really used. The filter may
   * come from a caller as it is: its parts, operators, values and names are checked first, the
   * operators and values against the `@Field` type of their field (`@Filterable`; `matches` takes a `*` `?` pattern of at most 100 characters, a regular expression only on a
   * field of `@Filterable({ isRegex: true })`).
   * @throws {InvalidFilterError} For a filter that is not well formed.
   * @throws {FilterFieldError} For a field that is not filterable or sortable, or a search text.
   */
  async list(
    request: FilterRequest = {},
    window: ListWindow = {},
  ): Promise<ListResponse<StoredRecord<E, T>>> {
    const page = await this._listOwn(request, window, true);
    this._noteList(request, page.items);
    return page as unknown as ListResponse<StoredRecord<E, T>>;
  }

  /** `list`, which leaves out the records that cannot be read only with `isLenient`. */
  private async _listOwn(
    request: FilterRequest,
    window: ListWindow,
    isLenient: boolean,
  ): Promise<ListResponse<T>> {
    filterCheck.request(this.definition.fqn, request, this._fieldPolicy());
    const iso = this._iso();
    return this._list(this._baseWhere(iso), request, window, iso, isLenient);
  }

  /**
   * A page of the live records whose internal fields (those another package writes with
   * `setInternal`, such as `_auth` of `@leyyo/security`) match the conditions: for a package that
   * keeps such a field, never for a caller's filter (the leyyo rule `pag.2.8`; `list` refuses every
   * `_` path). A record ACL finds the records under a parent with it
   * (`_auth.lineage includes [parent]`) and rewrites a subtree when a record moves (entity-80).
   * The isolation of the call and its query filter (`list`) apply as in `list`; `select` and the
   * paging of `window` too. A record that cannot be read fails the page, unlike in `list`: a
   * missing one may be the folder that denies the caller. `window.onUnreadable` takes its error
   * instead.
   * @throws {DeveloperError} `leyyo.entity.invalid-internal-filter` for a path that is not inside
   * an internal field of another package, or another operator than `eq`, `in`, `includes`,
   * `intersects`, `not-intersects`, `empty-array`, `null` or `undefined`.
   */
  async listInternal(
    where: readonly InternalCondition[],
    window: InternalListWindow = {},
  ): Promise<ListResponse<StoredRecord<E, T>>> {
    const def = this.definition;
    const conditions: StoreWhere[] = where.map((c) => {
      const root = c.path.split('.')[0] ?? c.path;
      if (
        !INTERNAL_PATH.test(c.path) ||
        OWN_INTERNAL.includes(root) ||
        !INTERNAL_OPS.includes(c.op)
      ) {
        throw new DeveloperError(
          'leyyo.entity.invalid-internal-filter',
          `${c.op} on ${c.path} is not a filter of an internal field`,
          {
            entity: def.fqn,
            path: c.path,
            op: c.op,
            hint: 'listInternal filters on the fields another package writes with setInternal (_auth...), with the operators of tokens and ids.',
            fix: `Filter inside the package's own field, e.g. { path: '_auth.lineage', op: 'includes', values: ['p1'] }; operators: ${INTERNAL_OPS.join(', ')}.`,
          },
        );
      }
      return { path: c.path, op: c.op, ...(c.values === undefined ? {} : { values: c.values }) };
    });
    const iso = this._iso();
    return (await this._list(
      [...this._baseWhere(iso), ...conditions],
      {},
      window,
      iso,
      window.onUnreadable ?? false,
    )) as unknown as ListResponse<StoredRecord<E, T>>;
  }

  /**
   * A read-only view of the repository across isolations: all of them, or those of `isolations`
   * (see `AcrossView`). Crossing the isolation is explicit, permission-checked and logged (design
   * section 8).
   * @throws {DeveloperError} `leyyo.entity.across-global` for an entity without isolation,
   * `leyyo.entity.across-invalid-isolation`.
   */
  across(options: AcrossOptions = {}): AcrossView<T, StoredRecord<E, T>> {
    const def = this.definition;
    if (def.isolation.length === 0) {
      throw new DeveloperError(
        'leyyo.entity.across-global',
        `${def.fqn} has no isolation to read across`,
        {
          entity: def.fqn,
          hint: 'across() reads the records of several isolations; the records of a global entity are read by its plain reads already.',
          fix: `Read ${def.fqn} with find, getMany or list of its repository.`,
        },
      );
    }
    const scope = this._acrossScope(options.isolations);
    const one = async (
      id: string | number,
      isolation?: EntityIsolation,
    ): Promise<StoredRecord<E, T> | undefined> =>
      this._stored((await this._acrossShown('find', scope, [id], isolation))[0]);
    return {
      find: one,
      get: async (id, isolation) => this._stored(this._found(await one(id, isolation), id)),
      getMany: async (ids, isolation) =>
        (await this._acrossShown('getMany', scope, ids, isolation)).map((d) => this._stored(d)),
      exists: async (id, isolation) =>
        (await this._acrossMany('find', scope, [id], isolation))[0] !== undefined,
      list: async (request = {}, window = {}) => {
        const page = await this._acrossList(scope, request, window);
        this._noteList(request, page.items, true);
        return page as unknown as ListResponse<StoredRecord<E, T>>;
      },
      lookups: async (ids, isolation) =>
        (await this._acrossMany('lookups', scope, ids, isolation)).flatMap((d) =>
          d === undefined ? [] : [this.lookup(d)],
        ),
    };
  }

  /**
   * The conditions of the isolations a view takes, joined with OR; `[]` for every isolation,
   * `'none'` for an empty list.
   * @throws {DeveloperError} `leyyo.entity.across-invalid-isolation`.
   */
  private _acrossScope(
    isolations: readonly EntityIsolation[] | undefined,
  ): readonly StoreWhere[] | 'none' {
    if (isolations === undefined) {
      return [];
    }
    if (isolations.length === 0) {
      return 'none';
    }
    const def = this.definition;
    const branches = isolations.map((isolation) =>
      Object.entries(isolation).map(([name, value]): StoreCondition => {
        if (!def.isolation.includes(name) || !this._isIsolationValue(value)) {
          throw new DeveloperError(
            'leyyo.entity.across-invalid-isolation',
            `${def.fqn} cannot be read across the isolation ${name}`,
            {
              entity: def.fqn,
              isolation: name,
              names: def.isolation,
              hint: 'The isolations of across() name isolations of the entity, each with a value that is not empty and has no ::.',
              fix: `Give values of ${def.isolation.join(', ')}: across({ isolations: [{ ${def.isolation[0] ?? 'tenant'}: 't1' }] }).`,
            },
          );
        }
        return { path: `${name}.id`, op: 'eq', values: [value] };
      }),
    );
    // A branch without names takes every isolation.
    if (branches.some((b) => b.length === 0)) {
      return [];
    }
    const [first, ...rest] = branches;
    return rest.length === 0 && first !== undefined ? first : [{ or: branches }];
  }

  /**
   * Asks for the permission `across` of the entity (no fallback) and logs the read: at `info` the
   * entity, the read, the caller, the names of the isolations and how many ids; the ids and the
   * isolation values only at `debug`, since a given id can be personal data (an email) that the
   * log does not know to mask (entity-799).
   * @throws {AcrossDeniedError} Without it.
   */
  private _acrossAllowed(
    read: string,
    scope: readonly StoreWhere[] | 'none',
    what: {
      readonly ids?: readonly string[];
      readonly isolation?: EntityIsolation;
      readonly fields?: readonly string[];
    },
  ): void {
    const fqn = this.definition.fqn;
    if (!permissionCheck.has('across', fqn, { fallback: false })) {
      throw new AcrossDeniedError({ entity: fqn, permission: `${fqn}:across` });
    }
    const { ids, isolation, fields } = what;
    log.info('records are read across isolations', {
      entity: fqn,
      read,
      caller: this._user(),
      isolations: scope === 'none' ? 'none' : scope.length === 0 ? 'all' : this._scopeNames(scope),
      ...(ids === undefined ? {} : { count: ids.length }),
      ...(isolation === undefined ? {} : { isolation: Object.keys(isolation) }),
      ...(fields === undefined ? {} : { fields }),
    });
    if (log.isEnabled('debug') && (ids !== undefined || (scope !== 'none' && scope.length > 0))) {
      log.debug('the ids and isolations read across isolations', {
        entity: fqn,
        read,
        ...(scope === 'none' || scope.length === 0 ? {} : { scope }),
        ...(ids === undefined ? {} : { ids }),
        ...(isolation === undefined ? {} : { isolation }),
      });
    }
  }

  /** The names of the isolations in the conditions of a view (`branch`), without their values. */
  private _scopeNames(scope: readonly StoreWhere[]): string[] {
    const names = new Set<string>();
    const walk = (where: readonly StoreWhere[]): void => {
      for (const w of where) {
        if ('or' in w) {
          for (const branch of w.or) {
            walk(Array.isArray(branch) ? branch : [branch]);
          }
        } else if ('path' in w) {
          names.add(w.path.replace(/\.id$/, ''));
        }
      }
    };
    walk(scope);
    return [...names].sort();
  }

  /** `_acrossMany` of records the caller sees: the read is kept for a reader of reads. */
  private async _acrossShown(
    read: string,
    scope: readonly StoreWhere[] | 'none',
    ids: readonly (string | number)[],
    isolation: EntityIsolation | undefined,
  ): Promise<(T | undefined)[]> {
    const found = await this._acrossMany(read, scope, ids, isolation);
    this._noteRecords(found, { isAcross: true, ...(isolation === undefined ? {} : { isolation }) });
    return found;
  }

  /** Whether a reader keeps the reads of this entity (`entities.hook({ reads })`). */
  private get _hasReads(): boolean {
    return this._options.leyyoOwned !== true && entities.$leyyo.hasReads(this.definition.fqn);
  }

  /** Keeps a read of records, once per record in a call: a handler may ask for one many times. */
  private _noteRecords(
    shown: readonly (T | undefined)[],
    place: { readonly isAcross?: true; readonly isolation?: EntityIsolation } = {},
  ): void {
    if (!this._hasReads) {
      return;
    }
    const seen =
      asl.isActive && asl.kind !== 'app' ? asl.memo(READ_SEEN, () => new Set()) : undefined;
    const ids: string[] = [];
    for (const doc of shown) {
      if (doc === undefined) {
        continue;
      }
      const id = scalar((doc as EntityDocument)['id']);
      const key = JSON.stringify([this.definition.fqn, place, id]);
      if (seen?.has(key) !== true) {
        seen?.add(key);
        ids.push(id);
      }
    }
    if (ids.length > 0) {
      this._noteRead({ kind: 'record', ids, ...place });
    }
  }

  /** Keeps a read of a page: the ids it showed and what it was filtered by, never the values. */
  private _noteList(request: FilterRequest, shown: readonly T[], isAcross = false): void {
    if (!this._hasReads) {
      return;
    }
    const fields = [
      ...(request.where ?? []).flatMap((c) => ('or' in c ? c.or : [c]).map((i) => i.name)),
      ...(request.orderBy ?? []).map((o) => o.name),
    ];
    this._noteRead({
      kind: 'list',
      // A page of selected fields may leave the id out.
      ids: shown.flatMap((d) => {
        const id = (d as EntityDocument)['id'];
        return id === undefined ? [] : [scalar(id)];
      }),
      ...(fields.length === 0 ? {} : { fields: [...new Set(fields)].sort() }),
      ...((request.query ?? '').trim() === '' ? {} : { hasSearch: true }),
      ...(isAcross ? { isAcross } : {}),
    });
  }

  /** Keeps a read, with who, when and from where, for the next write of reads. */
  private _noteRead(read: Omit<EntityRead, 'at' | 'by' | 'address' | 'correlationId'>): void {
    if (!this._hasReads) {
      return;
    }
    if (read.kind !== 'raw' && read.isAcross !== true && ignoresAudit(this.definition.cls)) {
      return;
    }
    const address = entityContext.address();
    const permission = read.permission ?? entityContext.permission();
    const isolation =
      read.isolation ??
      (read.isAcross === true || this.definition.isolation.length === 0
        ? undefined
        : this._isolationOf(this._iso()));
    entityReads.add(this._writeReads, this.definition.fqn, {
      ...read,
      at: new Date().toISOString(),
      by: this._user(),
      ...(address === undefined || address === '' ? {} : { address }),
      ...(permission === undefined || permission === '' ? {} : { permission }),
      ...(isolation === undefined ? {} : { isolation }),
      ...readCorrelation(),
    });
  }

  /** Writes reads as one event of the outbox; the reads of an entity stay in their order. */
  private readonly _writeReads: EntityReadsWriter = async (reads, lost) => {
    const { fqn } = this.definition;
    const data: EntityReadsData = { entity: fqn, reads, ...(lost === 0 ? {} : { lost }) };
    const event: OutboxEvent = {
      id: randomUUID(),
      topic: entityNames.readsTopic(fqn),
      key: fqn,
      data,
      dataVersion: 1,
      createdAt: new Date().toISOString(),
      revision: 0,
      seq: 0,
    };
    await this._outboxCollection().insert(
      this._eventKey([], event.id),
      event as unknown as EntityDocument,
    );
  };

  /** The records of the ids in a view, in their order; see `AcrossView`. */
  private async _acrossMany(
    read: string,
    scope: readonly StoreWhere[] | 'none',
    ids: readonly (string | number)[],
    isolation: EntityIsolation | undefined,
  ): Promise<(T | undefined)[]> {
    const def = this.definition;
    const keys = ids.map(String);
    this._acrossAllowed(read, scope, {
      ids: keys,
      ...(isolation === undefined ? {} : { isolation }),
    });
    if (isolation === undefined && (this._options.ids ?? 'uuid') !== 'uuid') {
      throw new DeveloperError(
        'leyyo.entity.across-needs-isolation',
        `${def.fqn} makes ids per isolation, so an id is read across isolations with its isolation`,
        {
          entity: def.fqn,
          hint: 'A counter or a given id may repeat in each isolation; only uuid ids name one record in all of them.',
          fix: `Give the record's isolation: across().find(id, { ${def.isolation.map((n) => `${n}: '...'`).join(', ')} }).`,
        },
      );
    }
    const filter = await this._filter('read');
    if (scope === 'none' || filter === 'none') {
      return keys.map(() => undefined);
    }
    // In the view and readable by the call.
    const isShown = (doc: T | undefined): doc is T =>
      doc !== undefined &&
      storeMatcher.matches(doc, scope) &&
      this._readable(filter, doc) !== undefined;
    if (isolation !== undefined) {
      // The record's isolation is known: its key is read, through the cache.
      const iso = this._isoIn(isolation);
      if (iso === undefined) {
        return keys.map(() => undefined);
      }
      const found = await this._fetch(iso, keys);
      return keys.map((id) => {
        const doc = found.get(id) as T | undefined;
        return isShown(doc) ? doc : undefined;
      });
    }
    // Ids of the form uuid: one query over the isolations of the view, past the cache.
    const wanted = [...new Set(keys.filter((id) => this._isId(id)))];
    const where: StoreWhere[] = [...this._liveWhere(), ...scope, ...(filter ?? [])];
    const col = this._collection();
    const byId = new Map<string, T>();
    for (const part of partsOf(wanted)) {
      const found = await col.find({
        where: [...where, { path: 'id', op: 'in', values: part }],
        limit: part.length,
        isConsistent: true,
      });
      for (const r of found) {
        const doc = this._live(r.value);
        const id = scalar(doc['id']);
        if (!byId.has(id)) {
          byId.set(id, doc);
        }
      }
    }
    return keys.map((id) => byId.get(id));
  }

  /** A page of a view; see `AcrossView.list`. */
  private async _acrossList(
    scope: readonly StoreWhere[] | 'none',
    request: FilterRequest,
    window: ListWindow,
  ): Promise<ListResponse<T>> {
    filterCheck.request(this.definition.fqn, request, this._fieldPolicy());
    this._acrossAllowed('list', scope, {
      fields: [
        ...new Set([
          ...(request.where ?? []).flatMap((c) => ('or' in c ? c.or : [c]).map((i) => i.name)),
          ...(request.orderBy ?? []).map((o) => o.name),
        ]),
      ],
    });
    if ((request.query ?? '').trim() !== '') {
      throw new FilterFieldError({ entity: this.definition.fqn, field: 'query', use: 'search' });
    }
    if (scope === 'none') {
      const { limit, offset } = this._window(window);
      return { items: [], pagination: { limit, offset, total: 0 } };
    }
    return this._list([...this._liveWhere(), ...scope], request, window, undefined, true);
  }

  /**
   * A page of the records under `base` (the isolation, or the scope of a view, and "not
   * trashed"); see `list`. `iso` is the caller's isolation, which a search text needs; `undefined`
   * across isolations, where the isolation fields are read with `select` too. `isLenient` as in
   * `_readFound`.
   */
  private async _list(
    base: StoreWhere[],
    request: FilterRequest,
    window: ListWindow,
    iso: readonly string[] | undefined,
    isLenient: Lenience,
  ): Promise<ListResponse<T>> {
    const where: StoreWhere[] = base;
    const query = (request.query ?? '').trim();
    const viewer = this._viewer();
    for (const c of request.where ?? []) {
      if ('or' in c) {
        where.push({
          or: c.or.map((i) => {
            this._checkListField(i.name, 'filter', viewer);
            return [this._conditionOf(i.name, i.op, i.values, iso)];
          }),
        });
      } else {
        this._checkListField(c.name, 'filter', viewer);
        where.push(this._conditionOf(c.name, c.op, c.values, iso));
      }
    }
    const asked: StoreOrder[] = (request.orderBy ?? []).map((o) => {
      this._checkListField(o.name, 'sort', viewer);
      return { path: o.name, direction: o.direction };
    });
    const { pageToken } = window;
    const sorted: StoreOrder[] = asked;
    const { limit, offset } = this._window(window);
    const fqn = this.definition.fqn;
    if (pageToken !== undefined) {
      if (offset !== 0) {
        throw new InvalidPageTokenError({ entity: fqn, problem: 'a page token takes no offset' });
      }
      if (query !== '' && sorted.length === 0) {
        throw new InvalidPageTokenError({
          entity: fqn,
          problem: 'a search ordered by relevance pages by offset; give it a sort',
        });
      }
    }
    // A page read by a token, or asked so, is not counted: `more` instead of `total`.
    const isCounted = pageToken === undefined && window.shouldCount !== false;
    // A search ordered by relevance keeps its own order; every other list ends with the id, so
    // a page token always points to one place (`pag.7.2`).
    const isRelevance = query !== '' && iso !== undefined && sorted.length === 0;
    // Across isolations an id that repeats in each of them (a counter, a given id) names no single
    // record: the isolation ids break its ties, or a token would pass the records that share the
    // id of its last one.
    const ties =
      iso === undefined && (this._options.ids ?? 'uuid') !== 'uuid'
        ? this.definition.isolation.map((n) => `${n}.id`)
        : [];
    const orderBy: StoreOrder[] = isRelevance ? sorted : listPageToken.orderOf(sorted, ties);
    const shape = listPageToken.shapeOf(request);
    const policy = this._fieldPolicy();
    /** Where the page starts: after the place of the token, else at the offset. */
    const start =
      pageToken === undefined
        ? { offset }
        : {
            after: listPageToken.decode(fqn, pageToken, orderBy, shape, (path) =>
              policy.typeOf(path),
            ),
          };
    /** The paging of an empty answer. */
    const none = isCounted ? { limit, offset, total: 0 } : { limit, offset, more: false };
    const isConsistent = window.isConsistent === true;
    // `_schema` comes too, so `_read` sees which records need an upgrade.
    // Across isolations a record's isolation comes too: its encrypted fields are opened with it.
    const isolationPaths = iso === undefined ? this.definition.isolation : [];
    // A field computed on read is no stored path: its sources are read in its place (entity-828).
    const readPaths = this._withSources(window.select);
    const select =
      readPaths === undefined
        ? {}
        : {
            select: [
              ...new Set([
                'id',
                '_schema',
                ...isolationPaths,
                ...readPaths,
                // The page token is made from the stored values of the sort.
                ...orderBy.map((o) => o.path),
              ]),
            ],
          };
    const filter = await this._filter('list');
    if (filter === 'none') {
      return { items: [], pagination: none };
    }
    where.push(...(filter ?? []));
    const col = this._collection();
    if (query !== '' && iso !== undefined) {
      const ids = await this._searchIds(iso, query, window.scope ?? 'all', viewer);
      if (ids.length === 0) {
        return { items: [], pagination: none };
      }
      where.push({ path: 'id', op: 'in', values: ids });
      if (orderBy.length === 0) {
        // The order of the search (relevance): every match is read, at most the search's 1000.
        const found = await this._regexLimited(() =>
          col.find({ where, limit: ids.length, isConsistent, ...select }),
        );
        const byId = new Map(found.map((r) => [scalar(r.value['id']), r]));
        const ordered = ids.flatMap((id) => {
          const record = byId.get(id);
          return record === undefined ? [] : [record];
        });
        // No page token: the order of relevance is no keyset; the search pages by offset.
        return {
          items: await this._readFound(ordered.slice(offset, offset + limit), readPaths, isLenient),
          pagination: isCounted
            ? { limit, offset, total: ordered.length }
            : { limit, offset, more: offset + limit < ordered.length },
        };
      }
    }
    // No token after a record with a list or an object in a sort key: `more` alone says more follow.
    const tokenAfter = (last: StoreRecord | undefined): { nextPageToken?: string } => {
      const token = last === undefined ? undefined : listPageToken.encode(orderBy, shape, last);
      return token === undefined ? {} : { nextPageToken: token };
    };
    if (!isCounted) {
      // One record past the page tells whether more follow; it is not read or answered.
      const found = await this._regexLimited(() =>
        col.find({ where, orderBy, limit: limit + 1, ...start, isConsistent, ...select }),
      );
      const more = found.length > limit;
      return {
        items: await this._readFound(found.slice(0, limit), readPaths, isLenient),
        pagination: { limit, offset, more, ...(more ? tokenAfter(found[limit - 1]) : {}) },
      };
    }
    const [records, total] = await this._regexLimited(() =>
      Promise.all([
        col.find({ where, orderBy, limit, offset, isConsistent, ...select }),
        col.count(where, { isConsistent }),
      ]),
    );
    // A counted list gives the token of its next page too, so a client may go on with tokens.
    const more = offset + records.length < total && records.length > 0;
    return {
      items: await this._readFound(records, readPaths, isLenient),
      pagination: { limit, offset, total, ...(more ? tokenAfter(records.at(-1)) : {}) },
    };
  }

  /**
   * Runs a read of a caller's filter; a regular expression the store stopped at its limit
   * (`StoreRegexLimitError`: MongoDB's match limit against a very long text) is the caller's
   * filter, so it is answered as `InvalidFilterError` (a 422), not as a failure of the store.
   * @throws {InvalidFilterError} When the store stopped a regular expression at its limit.
   */
  private async _regexLimited<R>(read: () => Promise<R>): Promise<R> {
    try {
      return await read();
    } catch (e) {
      if (e instanceof StoreRegexLimitError) {
        throw InvalidFilterError.from(e, {
          entity: this.definition.fqn,
          problem:
            'the store stopped a regular expression at its limit; use a narrower expression or filter by other fields first',
        });
      }
      throw e;
    }
  }

  /**
   * The rules of the actions for the active call (the leyyo rule `pag.4`), asked once per action,
   * not per record: the actions the caller holds on the entity type
   * (`permissionCheck.has(action, fqn)`), each with the answer of the query filter for it; and the
   * paths those answers read, which a cut list reads too (`select`). `actionsFor` applies them.
   */
  async actionRules(candidates: readonly string[]): Promise<ActionRules> {
    const def = this.definition;
    const held = [...new Set(candidates)].filter((a) => permissionCheck.has(a, def.fqn));
    const answers = await Promise.all(
      held.map(async (action) => {
        const answer = queryFilters.isSet
          ? await queryFilters.ask({ cls: this.cls, entity: def.fqn, use: 'write', action })
          : undefined;
        return [action, answer] as const;
      }),
    );
    const paths = new Set<string>();
    const walk = (where: readonly StoreWhere[], prefix: string): void => {
      for (const part of where) {
        if ('or' in part) {
          part.or.forEach((branch) => {
            walk(branch, prefix);
          });
        } else if ('any' in part) {
          paths.add(`${prefix}${part.any}`);
        } else {
          paths.add(`${prefix}${part.path}`);
        }
      }
    };
    for (const [, answer] of answers) {
      if (answer !== undefined && answer !== 'none') {
        walk(answer, '');
      }
    }
    return { rules: new Map(answers), paths: [...paths] };
  }

  /**
   * The actions of `actionRules` the caller may take on the record, in their order: those whose
   * rules it matches, narrowed by `actionsOf` (which may only take away).
   */
  actionsFor(doc: T, rules: ActionRules): string[] {
    const allowed = [...rules.rules].flatMap(([action, answer]) =>
      this._readable(answer, doc) === undefined ? [] : [action],
    );
    if (this.actionsOf === undefined || allowed.length === 0) {
      return allowed;
    }
    const kept = this.actionsOf(doc, allowed);
    return allowed.filter((a) => kept.includes(a));
  }

  /**
   * The paths a caller's `fields` asks for (the leyyo rule `pag.2`), for `select` of `list` and
   * `pick`; `undefined` is the whole record. `*` is the whole record; without `fields` a list takes
   * the `@InList` fields with `id` (the whole record when the entity has none) and a read by id the
   * whole record. A path is a field of the entity or a system field (`createdAt`, `createdBy`,
   * `createdBy.user`, ...), its parts joined with `.`, `[]` for each element of an array; no index.
   * @throws {FilterFieldError} For a path the entity does not have, an index, an empty path or more
   * than 50 paths (`use: 'select'`).
   */
  selectOf(fields: string | undefined, use: 'list' | 'one'): readonly string[] | undefined {
    const def = this.definition;
    if (fields === undefined) {
      if (use === 'one') {
        return undefined;
      }
      const listed = [...def.fields.values()].filter((f) => f.flags.isInList).map((f) => f.name);
      return listed.length === 0 ? undefined : ['id', ...listed.filter((n) => n !== 'id')];
    }
    if (fields.trim() === '*') {
      return undefined;
    }
    const paths = fields.split(',').map((p) => p.trim());
    const refuse = (field: string): never => {
      throw new FilterFieldError({ entity: def.fqn, field, use: 'select' });
    };
    if (paths.length > MAX_SELECT) {
      refuse(`${String(paths.length)} fields`);
    }
    // The fields of the entity: its `@Field`s and those of its own decorators.
    const declared = new Set([...fieldsOf(this.cls).map((f) => f.name), ...def.fields.keys()]);
    for (const path of paths) {
      // A name as a filter takes it: `$`, `-` and the like never reach a store path.
      if (!filterCheck.isName(path) || !LIST_PATH.test(path) || path.endsWith('[]')) {
        refuse(path.slice(0, 200));
      }
      const plain = path.replaceAll('[]', '');
      const root = plain.split('.')[0] ?? plain;
      const isSystem =
        plain === '_revision' ||
        SYSTEM.includes(plain) ||
        (SYSTEM.includes(root) && SYS_USER_PATHS.has(plain));
      if (!isSystem && (SYSTEM.includes(root) || !declared.has(root))) {
        refuse(path);
      }
    }
    return [...new Set(['id', ...paths])];
  }

  /**
   * The problems of a view of this entity (`@EntityView`, its settings or the hub's): every field
   * it reads must be one a list may read (`selectOf`), every field it sorts by one a list may sort
   * by (`@Sortable`); empty when the view is fine (entity-765).
   */
  checkView(view: EntityViewSpec): readonly string[] {
    const problems: string[] = [];
    try {
      this.selectOf(view.fields.join(','), 'list');
    } catch (e) {
      problems.push(
        `fields: ${e instanceof FilterFieldError ? String(e.params['field']) : 'unreadable'}`,
      );
    }
    for (const order of view.orderBy ?? []) {
      try {
        this._checkListField(order.name, 'sort');
      } catch {
        problems.push(`orderBy: ${order.name}`);
      }
    }
    return problems;
  }

  /**
   * The record cut to the paths of `select` (`selectOf`) and `id`; the whole record without it.
   * A field computed on read (`@Derived` with `when: 'read'`) that `select` names is computed
   * before the cut, from sources the cut may leave out (entity-828).
   */
  pick(doc: T, select: readonly string[] | undefined): T {
    if (select === undefined) {
      return doc;
    }
    const onRead = this._onRead().filter((f) => this._isSelected(f, select));
    const source = onRead.length === 0 ? doc : { ...doc };
    for (const field of onRead) {
      this._setOnRead(source, field, source);
    }
    const picked = storeMatcher.project(source, [...new Set(['id', ...select])]) as T;
    this._picked.set(picked, select);
    return picked;
  }

  /** The rollup fields computed while an answer is made (`@Rollup`, `when: 'read'`). */
  private _rollups(): readonly EntityField[] {
    return [...this.definition.fields.values()].filter((f) => f.rollup?.when === 'read');
  }

  /**
   * Fills the rollups of the views: per rollup field one report of the counted entity, grouped by
   * its `via` over the ids of the records that answer it (entity-829). A cut record (`pick`)
   * answers those its `select` names; a whole one `rollups`, every rollup without it. A record
   * no counted record points to gets `0` for `count`, `null` otherwise.
   */
  private async _fillRollups(
    views: readonly EntityDocument[],
    docs: readonly T[],
    rollups: readonly string[] | undefined,
  ): Promise<void> {
    const fields = this._rollups();
    if (fields.length === 0) {
      return;
    }
    const asked = new Map<string, number[]>();
    docs.forEach((d, index) => {
      const select = this._picked.get(d);
      for (const field of fields) {
        const isAsked =
          select === undefined
            ? (rollups?.includes(field.name) ?? true)
            : select.includes(field.name);
        if (isAsked) {
          asked.set(field.name, [...(asked.get(field.name) ?? []), index]);
        }
      }
    });
    await Promise.all(
      [...asked].map(async ([name, indexes]) => {
        const rollup = this.definition.fields.get(name)?.rollup;
        if (rollup === undefined) {
          return;
        }
        const counted = repositories.find(rollup.target);
        // As stored: a report refuses the text of a number id.
        const ids = [...new Set(indexes.map((i) => docs[i]?.['id'] as string | number))];
        const values =
          counted === undefined
            ? await this._remoteRollupValues(rollup, ids.map(String))
            : new Map<string, unknown>();
        for (let start = 0; counted !== undefined && start < ids.length; start += LIMIT.max) {
          const part = ids.slice(start, start + LIMIT.max);
          const page = await counted.report(
            {
              groupBy: [rollup.via],
              values: [
                {
                  as: 'value',
                  fn: rollup.fn,
                  ...(rollup.name === undefined ? {} : { name: rollup.name }),
                },
              ],
              where: [
                ...rollup.where.map((w) => ({ ...w })),
                { name: `${rollup.via}.id`, op: 'in', values: part },
              ],
            },
            { limit: part.length, offset: 0 },
          );
          for (const row of page.items) {
            const group = row[rollup.via];
            const id = isObject(group) ? group['id'] : undefined;
            if (typeof id === 'string' || typeof id === 'number') {
              values.set(String(id), row['value']);
            }
          }
        }
        for (const index of indexes) {
          const view = views[index];
          if (view !== undefined) {
            view[name] =
              values.get(String(docs[index]?.['id'])) ?? (rollup.fn === 'count' ? 0 : null);
          }
        }
      }),
    );
  }

  /** Whether `select` names the field, or an object a field of a part (`@EntityPart`) is in. */
  private _isSelected(field: EntityField, select: readonly string[]): boolean {
    return (
      select.includes(field.name) ||
      (field.part !== undefined && select.some((p) => field.name.startsWith(`${p}.`)))
    );
  }

  /** Writes the value of a field computed on read into an answer; nothing without a value. */
  private _setOnRead(out: EntityDocument, field: EntityField, doc: EntityDocument): void {
    const value = this._computeOnRead(field, doc);
    if (value !== undefined) {
      fieldPath.set(out, field.name, value);
    }
  }

  /** The fields computed on read (`@Derived` with `when: 'read'`), never stored. */
  private _onRead(): readonly EntityField[] {
    return [...this.definition.fields.values()].filter((f) => f.derived?.when === 'read');
  }

  /**
   * Computes the value of a derived field: from the record, or, for a field of a part, from the
   * part; `undefined` for a part the record does not have.
   */
  private _computeField(field: EntityField, derived: DerivedField, doc: EntityDocument): unknown {
    const { part } = field;
    if (part === undefined) {
      return this._compute(field.name, derived, doc);
    }
    const value = fieldPath.get(doc, part.path);
    return isObject(value)
      ? derivedCheck.run(
          {
            entity: getFqn(part.cls) ?? part.cls.name,
            field: part.name,
            from: derived.from.map((n) => n.slice(part.path.length + 1)),
            fields: new Set(fieldsOf(part.cls).map((f) => f.name)),
          },
          value,
          derived.compute,
        )
      : undefined;
  }

  /**
   * Computes a `@Derived` value, checking on a developer machine and in tests that it reads only
   * its `from` fields (`derivedCheck`, entity-870).
   */
  private _compute(name: string, derived: DerivedField, doc: EntityDocument): unknown {
    return derivedCheck.run(
      {
        entity: this.definition.fqn,
        field: name,
        from: derived.from,
        fields: this._fieldNames(),
      },
      doc,
      derived.compute,
    );
  }

  /** The names of the entity's fields, kept for `derivedCheck`. */
  private _fieldNames(): ReadonlySet<string> {
    this._fieldNameSet ??= new Set([
      ...fieldsOf(this.cls).map((f) => f.name),
      ...this.definition.fields.keys(),
    ]);
    return this._fieldNameSet;
  }

  /** The value of a field computed on read; a compute that throws leaves it out. */
  private _computeOnRead(field: EntityField, doc: EntityDocument): unknown {
    try {
      const derived = field.derived;
      return derived === undefined ? undefined : this._computeField(field, derived, doc);
    } catch (e) {
      // A mistake of the code (an undeclared from field) is not a failed value: it is told.
      if (e instanceof DeveloperError) {
        throw e;
      }
      log.warn('a field computed on read failed; it is left out of the answer', {
        entity: this.definition.fqn,
        field: field.name,
        error: e,
      });
      return undefined;
    }
  }

  /**
   * The paths a store read takes for `select`: those of a field computed on read replaced by its
   * sources (entity-828), a rollup left out (entity-829); `undefined` stays the whole record.
   */
  private _withSources(select: readonly string[] | undefined): readonly string[] | undefined {
    if (select === undefined) {
      return undefined;
    }
    // An object that is selected whole (a part) brings the sources of its fields along.
    const onRead = this._onRead().filter((f) => select.includes(f.name));
    const rollups = new Set(this._rollups().map((f) => f.name));
    if (onRead.length === 0 && !select.some((p) => rollups.has(p))) {
      return select;
    }
    const names = new Set([...onRead.map((f) => f.name), ...rollups]);
    return [
      ...new Set([
        ...select.filter((p) => !names.has(p)),
        ...onRead.flatMap((f) => f.derived?.from ?? []),
      ]),
    ];
  }

  /**
   * The conditions of a list for the records whose relation `name` is the record `id`, when the id
   * is known only as a text (a path, a query value): in the type the target's id is stored in,
   * since a filter refuses the text of a number id. A text that is no number is the id of no
   * record then: the conditions match nothing, as those of an unknown id.
   */
  idWhere(name: string, id: string): FilterWhere[] {
    const path = `${name}.id`;
    const type = filterCheck.typeOf(this.cls, path);
    const values =
      type === undefined
        ? idForms(id)
        : type === 'number'
          ? idForms(id).filter((v) => typeof v === 'number')
          : [id];
    return values.length === 0
      ? [
          { name: path, op: 'undefined' },
          { name: path, op: 'not-undefined' },
        ]
      : [{ name: path, op: values.length === 1 ? 'eq' : 'in', values }];
  }

  /**
   * The paths a lookup is made of (`id`, the lookup fields and the `from` fields of the computed
   * keys), for `list(..., { select })` and the reads of `lookups`.
   */
  lookupSelect(): readonly string[] {
    const { fields, computed } = this.definition.lookup;
    return [
      ...new Set([
        'id',
        ...Object.values(fields),
        ...Object.values(computed).flatMap((c) => c.from),
      ]),
    ];
  }

  /**
   * The records a query found, as the entity's documents: upgraded; with `select`, cut to its
   * paths and `id`, an older record read whole first so its upgrade sees every field. An encrypted
   * field that can't be opened is left out of its record and logged, so one bad record does not
   * fail the page; a read of the record itself still throws. A record whose upgrade throws is left
   * out and logged only with `isLenient`, for what is shown to a caller; a read that decides or
   * writes something throws, since a missing record may grant what it denies.
   */
  private async _readFound(
    records: readonly StoreRecord[],
    select: readonly string[] | undefined,
    isLenient: Lenience,
  ): Promise<T[]> {
    if (select === undefined) {
      return this._openedAll((open) =>
        this._upgradedAll(records, isLenient, (r) => this._upgrade(open(r.value))),
      );
    }
    const paths = [...new Set(['id', ...select])];
    const { schema } = this.definition;
    const col = this._collection();
    const isOlder = (r: StoreRecord): boolean =>
      schema !== undefined && ((r.value['_schema'] as number | undefined) ?? 1) !== schema;
    const whole = await Promise.all(
      records.map(async (r) => (isOlder(r) ? ((await col.get(r.key)) ?? r) : r)),
    );
    return this._openedAll((open) =>
      this._upgradedAll(records, isLenient, (r, at) => {
        const doc = open((whole[at] ?? r).value);
        return storeMatcher.project(isOlder(r) ? this._upgrade(doc) : doc, paths) as T;
      }),
    );
  }

  /**
   * The records of a list, each through `upgrade`; with `isLenient` one whose upgrade throws is
   * left out and logged with its id, so it never fails the page.
   */
  private _upgradedAll(
    records: readonly StoreRecord[],
    isLenient: Lenience,
    upgrade: (r: StoreRecord, at: number) => T,
  ): T[] {
    const broken = new Map<string, unknown>();
    const out = records.flatMap((r, at) => {
      try {
        return [upgrade(r, at)];
      } catch (e) {
        if (isLenient === false || !this._isUnreadable(e)) {
          throw e;
        }
        if (isLenient !== true) {
          isLenient(e);
        }
        broken.set(scalar(r.value['id']), e);
        return [];
      }
    });
    this._logUnreadable(broken);
    return out;
  }

  /**
   * Opens the records of one page with `open`, which leaves out the encrypted fields that can't be
   * opened, and logs those once for the page: never the value, nor the store key.
   */
  private _openedAll<R>(read: (open: (doc: EntityDocument) => EntityDocument) => R): R {
    if (!this._isEncrypted()) {
      return read((doc) => doc);
    }
    const ids = new Set<string>();
    const fields = new Set<string>();
    let error: Error | undefined;
    const out = read((doc) =>
      encryptedFields.open(
        this.definition,
        doc,
        () => this._iso(),
        (field, e) => {
          ids.add(scalar(doc['id']));
          fields.add(field);
          error ??= e;
        },
      ),
    );
    if (ids.size > 0) {
      log.error('encrypted fields cannot be read; they are left out', {
        entity: this.definition.fqn,
        ids: [...ids],
        fields: [...fields],
        error,
      });
    }
    return out;
  }

  /**
   * A report of the records: grouped by `groupBy` fields with `values` per group (see
   * `ReportRequest`), from a request or from YAML (`reportYaml`). Grouping and filtering take
   * filterable fields; a relation or an enum is grouped by its id and named in the rows like in
   * views. Isolation and "not trashed" are always added. The rows are paged like a list; a YAML's
   * `limit` and `offset` come before the window's. `shouldCount: false` answers `more` in place of
   * `total` (`count=false`, the leyyo rule `pag.7.4`); a report takes no page token.
   * The request may come from a caller as it is: it is checked like the filter of `list`.
   * @throws {ReportSyntaxError} For YAML that is not a report, or one of another entity.
   * @throws {InvalidFilterError} For a request that is not well formed.
   * @throws {FilterFieldError} For a field that does not allow it.
   */
  async report(
    input: string | ReportRequest,
    window: ListWindow = {},
  ): Promise<ListResponse<ReportRow>> {
    const def = this.definition;
    if (window.pageToken !== undefined) {
      throw new InvalidPageTokenError({ entity: def.fqn, problem: 'a report pages by offset' });
    }
    let request: ReportRequest;
    let paging: ListWindow = window;
    if (typeof input === 'string') {
      const query = reportYaml.parse(input);
      if (query.from !== undefined && query.from !== def.fqn) {
        throw new ReportSyntaxError({ problem: `from ${query.from} is not ${def.fqn}` });
      }
      request = query.request;
      paging = {
        ...window,
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        ...(query.offset === undefined ? {} : { offset: query.offset }),
      };
    } else {
      request = input;
    }
    filterCheck.report(def.fqn, request, this._fieldPolicy());
    const shape = this._ownShape();
    const nodeAt = (path: string): RefFieldNode | undefined => {
      const root = this._fieldAt(path)?.name;
      let node = root === undefined ? undefined : shape[root];
      const rest = root === undefined ? '' : path.slice(root.length + 1);
      for (const segment of rest === '' ? [] : rest.split('.')) {
        node = node?.shape[segment];
      }
      return node;
    };
    // A field below a grouped relation that the relation's ref does not hold is a column:
    // read from the related records, not grouped.
    const asked = request.groupBy ?? [];
    const columnOf = (name: string, isAsked = false): ReportColumn | undefined => {
      // A field of groupBy that the ref holds is a group; one asked as a column is read anyway.
      if (!isAsked && nodeAt(name) !== undefined) {
        return undefined;
      }
      const parts = name.split('.');
      for (let i = parts.length - 1; i > 0; i--) {
        const group = parts.slice(0, i).join('.');
        const target = nodeAt(group)?.target;
        if (target !== undefined && asked.includes(group)) {
          return { name, group, target, rest: parts.slice(i) };
        }
      }
      return undefined;
    };
    // The field rules of the caller (a security package): a hidden field is refused like one
    // that may not be listed, so a report never groups, sums or filters by it.
    const viewer = this._viewer();
    const columns = [
      ...(request.columns ?? []).map((n) => ({ n, isAsked: true })),
      ...asked.filter((n) => columnOf(n) !== undefined).map((n) => ({ n, isAsked: false })),
    ].map(({ n: name, isAsked }) => {
      const column = columnOf(name, isAsked);
      if (
        column === undefined ||
        !this._isColumn(column.target, column.rest) ||
        viewer?.isVisible(name) === false
      ) {
        throw new FilterFieldError({ entity: def.fqn, field: name, use: 'select' });
      }
      return column;
    });
    const groups = asked
      .filter((n) => columnOf(n) === undefined)
      .map((name) => {
        this._checkListField(name, 'group', viewer);
        const node = nodeAt(name);
        return { name, node, path: node === undefined ? name : `${name}.id` };
      });
    const values = (request.values ?? []).map((v) => {
      if (v.name !== undefined) {
        this._checkListField(v.name, 'filter', viewer);
      }
      return { as: v.as, fn: v.fn, ...(v.name === undefined ? {} : { path: v.name }) };
    });
    const aliases = new Set(values.map((v) => v.as));
    const where: StoreWhere[] = this._baseWhere(this._iso());
    const having: StoreHaving[] = [];
    for (const c of [...(request.where ?? []), ...(request.having ?? [])]) {
      const rest = c.values === undefined ? {} : { values: c.values };
      if (aliases.has(c.name)) {
        having.push({ as: c.name, op: c.op, ...rest });
      } else if ((request.having ?? []).includes(c)) {
        throw new FilterFieldError({ entity: def.fqn, field: c.name, use: 'having' });
      } else {
        this._checkListField(c.name, 'filter', viewer);
        where.push(this._conditionOf(c.name, c.op, c.values, this._iso()));
      }
    }
    const orderBy = (request.orderBy ?? []).map((o) => {
      const group = groups.find((g) => g.name === o.name);
      if (group === undefined && !aliases.has(o.name)) {
        throw new FilterFieldError({ entity: def.fqn, field: o.name, use: 'sort' });
      }
      return { by: group?.path ?? o.name, direction: o.direction };
    });
    if (groups.length === 0 && values.length === 0) {
      throw new InvalidFilterError({
        entity: def.fqn,
        problem: 'a report has a groupBy field or a value',
      });
    }
    const { limit, offset } = this._window(paging);
    // `count=false` (`pag.7.4`): `more` in place of `total`, as for a list (entity-943).
    const isCounted = paging.shouldCount !== false;
    const filter = await this._filter('report');
    if (filter === 'none') {
      return {
        items: [],
        pagination: isCounted ? { limit, offset, total: 0 } : { limit, offset, more: false },
      };
    }
    where.push(...(filter ?? []));
    if (this._hasReads) {
      const used = [
        ...asked,
        ...columns.map((c) => c.name),
        ...(request.values ?? []).flatMap((v) => (v.name === undefined ? [] : [v.name])),
        ...(request.where ?? []).map((c) => c.name),
      ];
      this._noteRead({ kind: 'report', ids: [], fields: [...new Set(used)].sort() });
    }
    const result = await this._regexLimited(() =>
      this._collection().aggregate({
        where,
        groupBy: groups.map((g) => g.path),
        values,
        having,
        orderBy,
        limit,
        offset,
        isConsistent: paging.isConsistent === true,
      }),
    );
    const slots: Slot[] = [];
    const enums: EnumSlot[] = [];
    const items = result.groups.map((group) => {
      const row: ReportRow = {};
      groups.forEach((g, i) => {
        const key = group.keys[i] ?? null;
        if (g.node === undefined || key === null) {
          row[g.name] = key;
          return;
        }
        // A relation or an enum is a ref of its id, named like in views.
        const ref: EntityDocument = { id: key };
        row[g.name] = ref;
        if (g.node.kind === 'enum') {
          if (g.node.keys !== undefined) {
            enums.push({ keys: g.node.keys, ref });
          }
        } else if (g.node.target !== undefined) {
          slots.push({ entity: entityMeta.of(g.node.target).fqn, ref });
        }
      });
      for (const v of values) {
        row[v.as] = group.values[v.as] ?? null;
      }
      return row;
    });
    await this._columns(items, columns);
    await this._fill(slots, enums);
    if (viewer !== undefined) {
      this._hideInGroups(items, groups, viewer);
    }
    return {
      items,
      pagination: isCounted
        ? { limit, offset, total: result.total }
        : { limit, offset, more: offset + result.groups.length < result.total },
    };
  }

  // endregion
  // region writes

  /**
   * Writes a new record: an id when it has none, the isolation, derived fields, refs, system
   * fields and unique keys. Returns the stored record.
   * @throws {UniqueConflictError} When the id or a unique value is taken.
   * @throws {ReservedIdError} When the id is a reserved UUID and no seed runs (`_newId`).
   * @throws {UnknownFieldError}, {InvalidRefError}, {RelationNotFoundError};
   * {ValidationError} when a value breaks the type or a rule of its `@Field`, or `beforeInsert`
   * reports field errors (one 422 with them all); the error of the
   * field rules (`FieldAccessDeniedError` of `@leyyo/security`, 403) when the caller may not set a
   * field (`fieldGuard.authorizeWrite` of `@leyyo/core`); {RecordOutOfReachError} when the query
   * filter of the call (`write`) would not let the caller act on the record as it is stored.
   *
   * The store's own abort of the write (`StoreAbortedError`: a deadlock, a serialization failure,
   * an aborted transaction) is tried again like `update`'s, a few times with a random wait
   * (`RevisionSettings`): the abort kept nothing, neither the record nor its unique keys nor the
   * events of its transaction, so the same insert runs again under the same id (made once, also a
   * counter's number). `beforeInsert` and the work `alongside` run again on each try, as
   * `beforeUpdate` does; `afterInsert` runs once, after the write that landed. Never inside
   * `repositories.transaction`; after the last try the `StoreAbortedError` comes out.
   */
  async insert(input: Partial<T>, options: InsertOptions = {}): Promise<StoredRecord<E, T>> {
    options.events?.forEach((e) => {
      entityNames.assertEventTopic(e.topic);
    });
    await this._needOutbox(options.events?.[0]?.topic);
    const given = (input as EntityDocument)['id'];
    // Made once: a try after an abort writes the same record, and a counter gives no second number.
    let made: string | number | undefined;
    const written = await this._retried(
      typeof given === 'string' || typeof given === 'number' ? given : undefined,
      true,
      'an insert met an abort of the store; it is tried again',
      () =>
        this._insertOnce(input, options, async (iso) => {
          made ??= await this._newId(iso, given);
          return made;
        }),
    );
    const { iso, id, doc } = written;
    await this._committed(iso, id, () =>
      this._retireInserted(iso, id, doc['_revision'] as number, written.uniques, written.isGivenId),
    );
    const afterCtx = this._afterContext(false);
    await this._after('afterInsert', id, (h) => h.afterInsert?.(doc as T, afterCtx));
    return this._stored(doc as T);
  }

  /**
   * One try of `insert`, up to the write: the checks, `beforeInsert`, and the record with its
   * unique keys and events in one insert or one transaction of the store. `newId` answers the id
   * of the record, the same on every try.
   */
  private async _insertOnce(
    input: Partial<T>,
    options: InsertOptions,
    newId: (iso: readonly string[]) => Promise<string | number>,
  ): Promise<InsertedRecord> {
    const def = this.definition;
    const iso = this._iso();
    const filter = await this._filter('write');
    const isGivenId = (this._options.ids ?? 'uuid') === 'given';
    const issues = new FieldIssueList();
    const doc = this._clean(input, issues);
    // The field rules of the caller (`@CanSet` and the like), before anything is written.
    fieldGuard.authorizeWrite(this.cls, undefined, doc);
    doc['id'] = await newId(iso);
    this._own(doc);
    def.isolation.forEach((name, i) => (doc[name] = { id: iso[i] }));
    this._derive(doc, undefined, Object.keys(doc));
    await this._exchange(doc, undefined, Object.keys(doc));
    this._units(doc, Object.keys(doc));
    const [beforeCtx, works] = this._beforeContext(false);
    const hookCtx: RecordWriteHookContext = { ...beforeCtx, issues, fields: Object.keys(doc) };
    await this._before((h) => h.beforeInsert?.(doc as T, hookCtx));
    issues.throwIfAny(() => this._issueParams());
    const alongside = this._joined(options.alongside, works);
    this._checkCode(doc, Object.keys(doc));
    await this._refs(doc, Object.keys(doc));
    await this._files(doc, Object.keys(doc), undefined);
    await this._checkParent(doc, undefined);
    const now = new Date().toISOString();
    const user = this._user();
    Object.assign(doc, {
      createdAt: now,
      createdBy: user,
      updatedAt: now,
      updatedBy: user,
      _revision: 1,
    });
    if (def.schema !== undefined) {
      doc['_schema'] = def.schema;
    }
    this._writeParts(doc);
    this._keepInReach(filter, doc);
    const id = String(doc['id']);
    const key = this._docKey(iso, id);
    const uniques = this._uniques(doc, iso);
    // Key documents only where the store has no unique indexes.
    const keyed = this._keyed(uniques);
    const col = this._collection();
    // Only when something reads it (`hasLifecycle`).
    const created = this._lifecycle('record-created', iso, doc, { isSystem: false });
    const written = this._isFed()
      ? this._event(ENTITY_TOPICS.recordWritten, iso, doc, {})
      : undefined;
    const own = this._ownEvents(doc, options.events);
    const files = this._filesEvent(
      iso,
      doc,
      entityFiles.changesOf(this.definition, undefined, doc),
    );
    // A given id may be cached as "not found" (removed, or named before it was there): every
    // pod and service forgets that (entity-26). A uuid or a counter id is never named before.
    const lookup = isGivenId ? this._lookupEvent(iso, doc) : undefined;
    const drafts = [created, written, files, lookup, ...own];
    if (keyed.length === 0 && alongside === undefined && this._isAlone(drafts)) {
      // The record is the whole write: one insert, no transaction opened for it.
      await col.insert(key, this._sealed(doc)).catch((e: unknown) => this._conflict(e, 'id'));
    } else {
      await this._transaction(async (tx) => {
        await this._claim(tx, col, key, this._sealed(doc), 'id');
        for (const u of keyed) {
          await this._claim(tx, col, u.key, { id }, u.field);
        }
        const emit = this._emitter(tx, iso, doc['_revision'] as number);
        for (const draft of drafts) {
          await emit(draft);
        }
        await alongside?.(tx);
      });
    }
    return { iso, id, doc, uniques, isGivenId };
  }

  /** The cache work of an insert: the record's key takes its revision, "not found" entries go. */
  private async _retireInserted(
    iso: readonly string[],
    id: string,
    revision: number,
    uniques: readonly UniqueEntry[],
    isGivenId: boolean,
  ): Promise<void> {
    this._forget(iso, id);
    const isLookupRetired =
      !isGivenId ||
      (await sharedLookupCache.retire(this.definition.fqn, entityNames.isolationKey(iso), id));
    // Retired, not deleted: a read that found nothing before the insert writes its "not found"
    // under revision 0, which the retired revision refuses (`cas.1.4`).
    const links = uniques.map((u) =>
      this._cacheKey(iso, `#${encodeURIComponent(u.field)}`, u.value),
    );
    const conn = this._cache();
    if (conn !== undefined) {
      const isDone = await this._cacheWrite(async () => {
        await conn.retire(this._cacheKey(iso, '@', id), revision, TTL);
        if (links.length > 0) {
          await conn.delete(links);
        }
      });
      if (!isDone) {
        this._lose({ iso, id, revision, links, isRecord: true, isLookup: !isLookupRetired });
      }
    } else if (!isLookupRetired) {
      this._lose({ iso, id, revision, links: [], isRecord: false, isLookup: true });
    }
  }

  /**
   * Changes fields of a live record; derived fields, refs and unique keys follow. Returns the
   * stored record. A change that leaves every stored value as it is writes nothing: the revision,
   * `updatedAt` and `updatedBy` stay, no event is written and `afterUpdate` is not called, unless
   * `options.events` asks for events.
   * @throws {RecordNotFoundError}, {RevisionConflictError}, {UniqueConflictError}, {UnknownFieldError},
   * {InvalidRefError}, {RelationNotFoundError}; the error of the field rules when the caller may
   * not set, change or clear a field (`fieldGuard.authorizeWrite` of `@leyyo/core`). A record the
   * query filter of the call (`write`) hides is not found; {RecordOutOfReachError} when the change
   * would take the record out of its reach; {RecordActionDeniedError} when the record's state does
   * not allow `update` (`actionsOf`).
   *
   * Without `options.revision` the write is unconditional: when another write came between its
   * read and its write, it reads the record again and tries again, a few times with a random wait
   * (`RevisionSettings`), so concurrent unconditional writes all land, the last one winning; a
   * conflict is thrown only after the last try. With `options.revision` a conflict is
   * `RevisionConflictError` at once: the caller decides what to do with a record it did not see.
   * The store's own abort of the write (a deadlock, a serialization failure, an aborted
   * transaction; `StoreAbortedError`) is tried again the same way, with or without a revision, and
   * comes out as the driver reported it after the last try.
   */
  async update(
    id: string | number,
    changes: Partial<T>,
    options: UpdateOptions = {},
  ): Promise<StoredRecord<E, T>> {
    this._refuseImmutable('update');
    return this._retried(
      id,
      options.revision !== undefined,
      'an unconditional update met another write; it is tried again',
      () => this._updateOnce(id, changes, options),
    );
  }

  /**
   * Changes a live record from its current value: `compute` gets the record as the store holds it
   * now and answers the changes, which are written only on that revision. When another write came
   * between, the record is read again and `compute` runs again on it, a few times with a random
   * wait (`RevisionSettings`), so a change worked out from the record (`{ stock: r.stock - 1 }`)
   * never writes over another one (entity-794). `update` without a revision writes the same
   * changes again on each try, so a value a caller worked out from an earlier read overwrites a
   * newer one: the last write wins. `compute` may run more than once; it answers `undefined` to
   * write nothing, and the record is returned as read. Returns the stored record.
   * @throws {RevisionConflictError} After the last try; and what `update` throws (not found,
   * unique, field rules, ...) and what `compute` throws, at once.
   */
  async change(
    id: string | number,
    compute: (
      current: StoredRecord<E, T>,
    ) => Partial<T> | undefined | Promise<Partial<T> | undefined>,
    options: Omit<UpdateOptions, 'revision'> = {},
  ): Promise<StoredRecord<E, T>> {
    this._refuseImmutable('update');
    return this._retried(
      id,
      false,
      'a change met another write; it is worked out again',
      async () => {
        const current = await this._current(id);
        const changes = await compute(this._stored(current as T));
        if (changes === undefined) {
          return this._stored(current as T);
        }
        return this._updateOnce(id, changes, {
          ...options,
          revision: current['_revision'] as number,
        });
      },
    );
  }

  /**
   * Applies a JSON Merge Patch (RFC 7396, `application/merge-patch+json`) to a live record: a
   * member with `null` clears its field, an object merges into the stored object member by member
   * (`null` inside it removes a member), and an array or a scalar replaces the value whole. A
   * relation is replaced whole too: a ref is named by its id, so `{ brand: { id: 'b2' } }` points to
   * another record and never keeps the name of the old one. The merged values then take the way of
   * `update`: types and field rules (`@Field`), the field access rules of the caller
   * (`fieldGuard.authorizeWrite`: a cleared field is a `clear`, so `@DenyClear` holds), immutable
   * and marked fields, transitions, hooks and refs. Like `change`, the patch is merged with the
   * record as the store holds it now and written only on that revision; another write in between
   * merges it again, a few times (`RevisionSettings`). With `options.revision` it is written only on
   * that revision (`RevisionConflictError` at once otherwise).
   *
   * A cleared field is removed from the record when its type takes `undefined` (`note?: string`),
   * stored as `null` when its type takes only `null` (`note!: string | null`), and refused when it
   * takes neither (`name!: string`: a `TypeMismatchError` in the 422). A cleared field the entity
   * does not declare follows `unknownFields`: removed (`preserve`), ignored (`strip`) or refused
   * (`reject`, `UnknownFieldError`).
   * @throws {ValidationError} When a required field is cleared or a merged value breaks its type;
   * {UnknownFieldError}; and what `update` throws.
   * @see RFC 7396
   */
  async merge(
    id: string | number,
    patch: Readonly<Record<string, unknown>>,
    options: Omit<UpdateOptions, 'unset'> = {},
  ): Promise<StoredRecord<E, T>> {
    this._refuseImmutable('update');
    const once = async (): Promise<StoredRecord<E, T>> => {
      const current = await this._current(id);
      const { changes, unset } = this._merged(current, patch);
      return this._updateOnce(id, changes as Partial<T>, {
        ...options,
        unset,
        revision: options.revision ?? (current['_revision'] as number),
      });
    };
    return this._retried(
      id,
      options.revision !== undefined,
      'a merge patch met another write; it is merged again',
      once,
    );
  }

  /**
   * Applies a JSON Patch (RFC 6902, `application/json-patch+json`) to a live record: the
   * operations (`add`, `remove`, `replace`, `move`, `copy`, `test`) run in order on a copy of the
   * record as the caller sees it (without its system, isolation and internal fields, and without
   * the fields the field rules hide from the caller), all of them or none. The fields the
   * operations changed then take the way of `merge`: a removed field is cleared as a `null` of a
   * merge patch is (removed when its type takes `undefined`, `null` when it takes only `null`, a
   * 422 when it takes neither), a changed one is written whole through the checks of `update`
   * (types, field rules, the field access rules of the caller, immutable and marked fields,
   * transitions, hooks, refs). A `null` set by an operation is a value: a field whose type takes
   * no `null` refuses it (422). Like `merge`, the operations run on the record as the store holds
   * it now and it is written on that revision; another write in between runs them again on the
   * new record (a `test` too), a few times (`RevisionSettings`). With `options.revision` it is
   * written only on that revision. A patch whose operations change nothing writes nothing.
   * @param id The id of the record.
   * @param operations The JSON Patch document; checked here (`jsonPatch.parse`).
   * @param options The revision, events and the work alongside, as for `update`.
   * @throws {JsonPatchMalformedError} For a malformed document (400); {FieldNotWritableError} for
   * a pointer (`path` or `from`) into a system, isolation or internal field (`id`, `createdAt`,
   * `_revision`, ...), as a merge patch that changes one is refused;
   * {JsonPatchTargetMissingError} for a location that does not exist (422);
   * {JsonPatchTestFailedError} for a failing `test` (409); {ValidationError}; and what `merge`
   * throws.
   * @see RFC 6902
   * @see RFC 6901
   */
  async patch(
    id: string | number,
    operations: unknown,
    options: Omit<UpdateOptions, 'unset'> = {},
  ): Promise<StoredRecord<E, T>> {
    this._refuseImmutable('update');
    const ops = jsonPatch.parse(operations);
    const reserved = [
      ...new Set(
        ops.flatMap((o) =>
          [o.path, o.from]
            .filter((p) => p !== undefined)
            .map((p) => jsonPatch.segmentsOf(p)[0])
            .filter((n) => n !== undefined && this._isProtected(n)),
        ),
      ),
    ] as string[];
    if (reserved.length > 0) {
      throw new FieldNotWritableError({ entity: this.definition.fqn, id, fields: reserved });
    }
    const once = async (): Promise<StoredRecord<E, T>> => {
      const current = await this._current(id);
      const { changes, unset } = this._patched(current, ops);
      return this._updateOnce(id, changes as Partial<T>, {
        ...options,
        unset,
        revision: options.revision ?? (current['_revision'] as number),
      });
    };
    return this._retried(
      id,
      options.revision !== undefined,
      'a JSON Patch met another write; it is applied again',
      once,
    );
  }

  /**
   * The changes and the cleared fields of a JSON Patch on the record as stored (`patch`): the
   * operations run on the fields the caller may see and write, then each top-level field that
   * differs is a change, each one that is gone a clear.
   * @throws {ValidationError} for a cleared field whose type takes neither `undefined` nor `null`,
   * or a `null` on a field whose type takes none; {UnknownFieldError} as `merge`; the errors of
   * `jsonPatch.apply`.
   */
  private _patched(
    current: EntityDocument,
    ops: readonly JsonPatchOperation[],
  ): { changes: EntityDocument; unset: string[] } {
    const isVisible = fieldGuard.viewerOf(this.cls);
    const before: EntityDocument = {};
    for (const [name, value] of Object.entries(current)) {
      if (!this._isProtected(name) && isVisible(name)) {
        before[name] = value;
      }
    }
    const after = jsonPatch.apply(before, ops) as EntityDocument;
    const specs = new Map(fieldsOf(this.cls).map((f) => [f.name, f.node]));
    const issues = new FieldIssueList();
    const changes: EntityDocument = {};
    const removed: string[] = [];
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!Object.hasOwn(after, name)) {
        removed.push(name);
        continue;
      }
      const value = after[name];
      if (Object.hasOwn(before, name) && isDeepStrictEqual(before[name], value)) {
        continue;
      }
      const node = specs.get(name);
      if (value === null && node !== undefined && !nodeTakes(node, 'null')) {
        const path = `$.${name}`;
        issues.add(path, new TypeMismatchError(path, formatType(node), 'null', null));
        continue;
      }
      changes[name] = entityParts.withRemovals(this.cls, name, before[name], value);
    }
    issues.throwIfAny(() => this._issueParams());
    const cleared = this._cleared(removed);
    return { changes: { ...changes, ...cleared.changes }, unset: cleared.unset };
  }

  /**
   * The changes and the cleared fields of a merge patch on the record as stored (`merge`).
   * @throws {ValidationError} for a cleared field whose type takes neither `undefined` nor `null`;
   * {UnknownFieldError} for a cleared field the entity does not declare, under `reject`.
   */
  private _merged(
    current: EntityDocument,
    patch: Readonly<Record<string, unknown>>,
  ): { changes: EntityDocument; unset: string[] } {
    const def = this.definition;
    const changes: EntityDocument = {};
    const nulls: string[] = [];
    for (const [name, value] of Object.entries(patch)) {
      if (value === undefined) {
        continue;
      }
      if (value === null) {
        nulls.push(name);
        continue;
      }
      changes[name] =
        def.fields.get(name)?.relation !== undefined
          ? value
          : entityParts.withRemovals(
              this.cls,
              name,
              current[name],
              mergePatch.apply(structuredClone(current[name]), value),
            );
    }
    const cleared = this._cleared(nulls);
    return { changes: { ...changes, ...cleared.changes }, unset: cleared.unset };
  }

  /**
   * How fields are cleared (a `null` of a merge patch, a `remove` of a JSON Patch): removed when
   * the type takes `undefined`, `null` when it takes only `null`, refused when it takes neither; a
   * field the entity does not declare follows `unknownFields`.
   * @throws {ValidationError} for a field whose type takes neither; {UnknownFieldError} for an
   * undeclared field under `reject`.
   */
  private _cleared(names: readonly string[]): { changes: EntityDocument; unset: string[] } {
    const def = this.definition;
    const specs = new Map(fieldsOf(this.cls).map((f) => [f.name, f.node]));
    const declared = new Set([...this._declared(), 'ext']);
    const issues = new FieldIssueList();
    const changes: EntityDocument = {};
    const unset: string[] = [];
    const unknown: string[] = [];
    for (const name of names) {
      if (!declared.has(name) && !this._isProtected(name)) {
        if (def.unknownFields === 'reject') {
          unknown.push(name);
        } else if (def.unknownFields === 'preserve') {
          unset.push(name);
        }
        continue;
      }
      const node = specs.get(name);
      if (node === undefined || nodeTakes(node, 'undefined')) {
        unset.push(name);
      } else if (nodeTakes(node, 'null')) {
        changes[name] = null;
      } else {
        const path = `$.${name}`;
        issues.add(
          path,
          new TypeMismatchError(path, formatType(node), 'null', null, 'cannot be cleared'),
        );
      }
    }
    if (unknown.length > 0) {
      throw new UnknownFieldError({ entity: def.fqn, fields: unknown });
    }
    issues.throwIfAny(() => this._issueParams());
    return { changes, unset };
  }

  /**
   * The live record of the id as the store holds it now, past the cache and the call's memo, for
   * a write that must see every earlier one (`change`).
   * @throws {RecordNotFoundError} for none, a trashed one or one the call's `write` filter hides.
   */
  private async _current(id: string | number): Promise<EntityDocument> {
    this._checkId(id);
    const filter = await this._filter('write');
    const record = await this._recordAt(this._docKey(this._iso(), String(id)));
    if (record === undefined || record.value['_trashId'] !== undefined) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    const current = this._live(record.value) as EntityDocument;
    if (this._readable(filter, current as T) === undefined) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    return current;
  }

  /**
   * Runs the write of a change; a record that changed since it was read (`StoreChangedError` of the
   * store's CAS) is `RevisionConflictError`, like a revision read again in the write.
   * @throws {RevisionConflictError}
   */
  private async _changeGuarded(id: string | number, write: () => Promise<void>): Promise<void> {
    try {
      await write();
    } catch (e) {
      if (e instanceof StoreChangedError && this._isOwnChange(e)) {
        throw RevisionConflictError.from(e, { entity: this.definition.fqn, id });
      }
      throw e;
    }
  }

  /**
   * Whether the record that changed meanwhile is of this repository, not of another collection that
   * the work alongside wrote: a revision the caller named says nothing about that one.
   */
  private _isOwnChange(e: StoreChangedError): boolean {
    const collection = e.params['collection'];
    return collection === undefined || collection === this._collection().name;
  }

  /** One try of `update`; see there. */
  private async _updateOnce(
    id: string | number,
    changes: Partial<T>,
    options: UpdateCall,
  ): Promise<StoredRecord<E, T>> {
    this._checkId(id);
    const isErasure = options.isErasure === true;
    options.events?.forEach((e) => {
      entityNames.assertEventTopic(e.topic);
    });
    await this._needOutbox(options.events?.[0]?.topic);
    const iso = this._iso();
    const key = this._docKey(iso, String(id));
    const filter = isErasure ? undefined : await this._filter('write');
    const record = await this._recordAt(key);
    if (record === undefined || record.value['_trashId'] !== undefined) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    const current = this._live(record.value) as EntityDocument;
    // Before the revision: a hidden record is not told apart from a missing one.
    if (this._readable(filter, current as T) === undefined) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    if (options.revision !== undefined && options.revision !== current['_revision']) {
      throw new RevisionConflictError({
        entity: this.definition.fqn,
        id,
        ...this._revisionParam(current['_revision']),
      });
    }
    if (!isErasure) {
      this._checkState('update', current as T);
    }
    const issues = new FieldIssueList();
    const patch = this._clean(changes, issues, current);
    if (!isErasure) {
      // The values as they will be stored (pipes such as trim ran in `_clean`), so a value equal to
      // the stored one only before its pipes never slips past an immutable field; the fields `_clean`
      // drops (system fields) are checked as given, so they are refused, not dropped.
      const raw = Object.entries(changes).filter(([k]) => !entityParts.isRoot(this.cls, k));
      this._guard(id, current, { ...Object.fromEntries(raw), ...patch }, options.unset ?? []);
    }
    const unset = (options.unset ?? []).filter((n) => !this._isProtected(n));
    if (!isErasure) {
      this._checkTransitions(id, current, patch, unset);
      // The field rules of the caller: a field set, changed or cleared (`unset`) by this write.
      fieldGuard.authorizeWrite(this.cls, current, {
        ...patch,
        ...Object.fromEntries(unset.map((n) => [n, undefined])),
      });
    }
    const next: EntityDocument = { ...current, ...patch };
    unset.forEach((n) => Reflect.deleteProperty(next, n));
    const changed = [...Object.keys(patch), ...unset];
    this._derive(next, current, changed);
    await this._exchange(next, current, changed);
    this._units(next, changed);
    const [beforeCtx, works] = this._beforeContext(isErasure);
    const hookCtx: RecordWriteHookContext = { ...beforeCtx, issues, fields: changed };
    await this._before((h) => h.beforeUpdate?.(next as T, current as T, hookCtx));
    issues.throwIfAny(() => this._issueParams());
    const alongside = this._joined(options.alongside, works);
    this._checkCode(next, changed);
    await this._refs(next, changed, current);
    await this._files(next, changed, current);
    await this._checkParent(next, current);
    // A write that changes no stored value leaves the record as it is: no new revision, no
    // `updatedBy`, no event with empty `fields`, no `afterUpdate` (nvl-t659). Events the caller
    // asked for still write.
    if (this._changedFields(current, next).length === 0 && (options.events ?? []).length === 0) {
      if (alongside !== undefined) {
        await this._alongsideOnly(key, current, alongside);
      }
      return this._stored(current as T);
    }
    Object.assign(next, {
      updatedAt: new Date().toISOString(),
      updatedBy: this._user(),
      _revision: (current['_revision'] as number) + 1,
    });
    if (this.definition.schema !== undefined) {
      next['_schema'] = this.definition.schema;
    }
    this._writeParts(next);
    this._keepInReach(filter, next);
    const before = this._uniques(current, iso);
    const after = this._uniques(next, iso);
    const removed = this._keyed(before.filter((b) => !after.some((a) => a.key === b.key)));
    const added = this._keyed(after.filter((a) => !before.some((b) => b.key === a.key)));
    const col = this._collection();
    const changedRef = this._isSource()
      ? Object.keys(entityMeta.ref(this.cls)).filter(
          (f) => JSON.stringify(current[f]) !== JSON.stringify(next[f]),
        )
      : [];
    const event =
      changedRef.length === 0
        ? undefined
        : this._event(this._eventTopic('ref-changed'), iso, next, {
            fields: changedRef,
          });
    const written = this._isFed()
      ? this._event(ENTITY_TOPICS.recordWritten, iso, next, {})
      : undefined;
    const lookupChanged = this._lookupChanged(current, next)
      ? this._lookupEvent(iso, next)
      : undefined;
    const own = this._ownEvents(next, options.events);
    const files = this._filesEvent(
      iso,
      next,
      entityFiles.changesOf(this.definition, current, next),
    );
    // Only when something reads it (`hasLifecycle`).
    const updated = this._lifecycle('record-updated', iso, next, {
      before: current,
      isSystem: isErasure,
      isErasure,
    });
    const drafts = [updated, event, written, lookupChanged, files, ...own];
    const { cas } = record;
    // Another write that came between the read and the write (its revision, or the CAS of the
    // store) is a revision conflict, which an unconditional `update` tries again.
    await this._changeGuarded(id, async () => {
      if (
        cas !== undefined &&
        removed.length === 0 &&
        added.length === 0 &&
        alongside === undefined &&
        this._isAlone(drafts)
      ) {
        // The record is the whole write: one replace under the CAS it was read with, no
        // transaction opened for it. A record gone meanwhile is a write that came between.
        await col.replace(key, this._sealed(next), { cas }).catch((e: unknown) => {
          throw e instanceof StoreMissingError
            ? new RevisionConflictError({ entity: this.definition.fqn, id })
            : (this._claimConflict(e, new Map()) ?? e);
        });
        return;
      }
      await this._transaction(async (tx) => {
        const read = await tx.get(col, key);
        if (read === undefined || read.value['_revision'] !== current['_revision']) {
          throw new RevisionConflictError({
            entity: this.definition.fqn,
            id,
            ...this._revisionParam(read?.value['_revision']),
          });
        }
        await tx.replace(col, read, this._sealed(next));
        await this._removeKeys(tx, removed);
        for (const u of added) {
          await this._claim(tx, col, u.key, { id: String(id) }, u.field);
        }
        const emit = this._emitter(tx, iso, next['_revision'] as number);
        for (const draft of drafts) {
          await emit(draft);
        }
        await alongside?.(tx);
      });
    });
    await this._invalidate(iso, String(id), next['_revision'] as number, [...before, ...after]);
    const afterCtx = this._afterContext(isErasure);
    await this._after('afterUpdate', id, (h) => h.afterUpdate?.(next as T, current as T, afterCtx));
    return this._stored(next as T);
  }

  /**
   * A bulk job: changes the fields of `patch` in every live record that matches the filter, each
   * record with a full `update` of its own (rules, hooks, unique keys, a new revision), so each
   * leaves its own `{entity}.record-updated`. The filter is a list filter and is checked like one
   * (`list`); it needs a search text or a condition, so no call changes every record by accident.
   * The ids are read first, then written one by one: a record that leaves the filter by its own
   * change is still written once, one that came to match meanwhile is not. A record gone or out of
   * reach meanwhile is skipped; another error ends the job, and what was written before stays.
   * Inside `repositories.transaction` every update joins it: all of them or none, the events too.
   * Returns how many records were updated.
   * @throws {DeveloperError} `leyyo.entity.update-many.no-filter` for a filter without a search
   * text and conditions.
   * @throws {InvalidFilterError}, {FilterFieldError} as `list`; the errors of `update`;
   * {WorkerStoppedError} once `options.signal` is aborted.
   */
  async updateMany(
    filter: FilterRequest,
    patch: Partial<T>,
    options: BulkOptions = {},
  ): Promise<number> {
    this._refuseImmutable('update');
    if ((filter.query ?? '').trim() === '' && (filter.where ?? []).length === 0) {
      throw new DeveloperError(
        'leyyo.entity.update-many.no-filter',
        `updateMany of ${this.definition.fqn} was called without a search text and conditions`,
        {
          entity: this.definition.fqn,
          hint: 'updateMany changes every record its filter matches; an empty filter matches every record of the isolation.',
          fix: "Give the conditions of the records to change: updateMany({ where: [{ name: 'status', op: 'eq', values: ['open'] }] }, patch); to change every record on purpose, a condition they all meet.",
        },
      );
    }
    const size = Math.max(1, Math.trunc(options.batchSize ?? 500));
    const ids: (string | number)[] = [];
    // By keyset over the id (a page token), never by offset: a record another call removes or
    // moves out of the filter while the ids are read pulls the later ones forward, and an offset
    // would pass one of them, which then keeps its old values; an offset also ends at the list's
    // highest one. The order of the filter does not matter here, so the id replaces it.
    const byId: FilterRequest = { ...filter, orderBy: [{ name: 'id', direction: 'asc' }] };
    let pageToken: string | undefined;
    for (;;) {
      this._checkStop(options);
      const window: ListWindow = {
        limit: size,
        select: ['id'],
        isConsistent: true,
        shouldCount: false,
        ...(pageToken === undefined ? {} : { pageToken }),
      };
      // A record that cannot be read ends the job before its first write, never passed in silence.
      const page = await this._listOwn(byId, window, false);
      ids.push(...page.items.map((d) => (d as EntityDocument)['id'] as string | number));
      pageToken = page.pagination.nextPageToken;
      // The list may answer fewer records than asked for (its own most), so `more` ends the read.
      if (page.items.length === 0 || page.pagination.more !== true || pageToken === undefined) {
        break;
      }
    }
    let count = 0;
    for (const [index, id] of ids.entries()) {
      this._checkStop(options);
      if (index > 0 && index % size === 0) {
        await this._pause(options);
      }
      try {
        await this.update(id, patch);
        count++;
      } catch (e) {
        if (!(e instanceof RecordNotFoundError)) {
          throw e;
        }
      }
    }
    return count;
  }

  /**
   * Writes a field of another package on a live record, one that starts with `_` and that callers
   * never set (the record ACL `_auth` of `@leyyo/security`, written only by the ACL service);
   * `undefined` removes it. The other fields, the dates and users of the change and the hooks stay
   * as they are; the revision moves on, so a cached copy is dropped. `update` and `replace` keep it,
   * and views never show it. The write leaves `{entity}.record-updated` in its transaction, and
   * for a fed entity (search, `recordFeeds`) `entity.record-written`, like every write.
   * A record the query filter of the call (`write`) hides is not found; a job or an event without
   * a caller is not filtered.
   * With `revision` the write takes place only on that revision of the record, as `update` does: a
   * package that read the record, checked it and writes a field of it (the record ACL of a parent)
   * never overwrites a write it did not see (entity-81).
   * @throws {RecordNotFoundError}, {RevisionConflictError} when the record changed meanwhile or is
   * not of the given `revision`; {DeveloperError} `leyyo.entity.invalid-internal-field`.
   */
  async setInternal(
    id: string | number,
    name: string,
    value: unknown,
    options: SetInternalOptions = {},
  ): Promise<StoredRecord<E, T>> {
    return this._forgetting(id, this._setInternalOnce(id, name, value, options));
  }

  /** The write of `setInternal`; see there. */
  private async _setInternalOnce(
    id: string | number,
    name: string,
    value: unknown,
    options: SetInternalOptions,
  ): Promise<StoredRecord<E, T>> {
    if (!INTERNAL.test(name) || OWN_INTERNAL.includes(name)) {
      throw new DeveloperError(
        'leyyo.entity.invalid-internal-field',
        `${name} is not an internal field another package may write`,
        {
          entity: this.definition.fqn,
          field: name,
          hint: 'Internal fields start with _ and a lower case letter; _revision, _schema and _trashId belong to the repository.',
          fix: "Name the field of your package _<name>, e.g. '_auth'.",
        },
      );
    }
    const iso = this._iso();
    const key = this._docKey(iso, String(id));
    const filter = await this._filter('write');
    const record = await this._recordAt(key);
    if (record === undefined || record.value['_trashId'] !== undefined) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    const current = this._live(record.value) as EntityDocument;
    if (this._readable(filter, current as T) === undefined) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    if (options.revision !== undefined && options.revision !== current['_revision']) {
      throw new RevisionConflictError({
        entity: this.definition.fqn,
        id,
        ...this._revisionParam(current['_revision']),
      });
    }
    const next: EntityDocument = { ...current };
    if (value === undefined) {
      Reflect.deleteProperty(next, name);
    } else {
      next[name] = structuredClone(value);
    }
    next['_revision'] = (current['_revision'] as number) + 1;
    const updated = this._lifecycle('record-updated', iso, next, {
      before: current,
      isSystem: false,
    });
    const written = await this._replaceWithEvents(
      key,
      record.value['_revision'],
      this._sealed(next),
      [updated],
      record.cas,
    );
    if (written === 'changed') {
      throw new RevisionConflictError({ entity: this.definition.fqn, id });
    }
    if (written === 'missing') {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    await this._invalidate(iso, String(id), next['_revision'] as number, []);
    return this._stored(next as T);
  }

  /**
   * Replaces the declared fields of a live record with the input: declared fields it leaves out are
   * removed; unknown stored fields stay when the entity preserves them.
   */
  async replace(
    id: string | number,
    input: Partial<T>,
    options: Omit<UpdateOptions, 'unset'> = {},
  ): Promise<StoredRecord<E, T>> {
    this._refuseImmutable('replace');
    const given = Object.keys(input);
    // An immutable field left out keeps its value: a replace is not meant to clear it. So do the
    // parts of other packages, which the caller may not know.
    const unset = this._declared().filter(
      (n) =>
        !given.includes(n) &&
        !this._isProtected(n) &&
        !this._isImmutable(n) &&
        !entityParts.isRoot(this.cls, n),
    );
    return this.update(id, input, { ...options, unset });
  }

  /**
   * Writes a record by its id: an `update` when a live record has it (immutable fields keep their
   * values), an `insert` when none has (immutable fields may be set). For entities whose ids are
   * given (`ids: 'given'`).
   * @throws {FieldNotWritableError}, {RevisionConflictError}, {UniqueConflictError},
   * {UnknownFieldError}, {RecordNotFoundError} for a trashed record; {DeveloperError}
   * `leyyo.entity.upsert-without-given-ids`.
   */
  async upsert(
    id: string | number,
    input: Partial<T>,
    options: UpdateOptions = {},
  ): Promise<StoredRecord<E, T>> {
    this._refuseImmutable('upsert');
    if ((this._options.ids ?? 'uuid') !== 'given') {
      throw new DeveloperError(
        'leyyo.entity.upsert-without-given-ids',
        `${this.definition.fqn} makes its own ids, so a missing record cannot be upserted by id`,
        {
          entity: this.definition.fqn,
          hint: 'An upsert inserts the record under the id it is given when none has it; an entity that makes its ids (uuid, counter) never takes one.',
          fix: `Give the ids: super(${this.cls.name}, { collection, ids: 'given' }), or call update and insert yourself.`,
        },
      );
    }
    const record = await this._recordAt(this._docKey(this._iso(), String(id)));
    if (record !== undefined) {
      return this.update(id, input, options);
    }
    try {
      return await this.insert(
        { ...input, id },
        {
          ...(options.events === undefined ? {} : { events: options.events }),
          ...(options.alongside === undefined ? {} : { alongside: options.alongside }),
        },
      );
    } catch (e) {
      // Another call inserted it meanwhile: it is an update now.
      if (e instanceof UniqueConflictError && e.params['field'] === 'id') {
        return this.update(id, input, options);
      }
      throw e;
    }
  }

  /**
   * Marks a live record deleted (soft delete): no read finds it any more, and `purgeTrash` removes
   * it for good after the wait of `TrashSettings`. Nothing here brings it back (`prd.11.5`).
   * Returns the trash id, the id of this delete: the records cascaded with it and the marks in
   * their owners carry it, and so do the events. Its unique values become free. A record the query filter of the call (`write`) hides is not found.
   * With `options.revision`, a record at another revision is not moved.
   * @throws {RecordNotFoundError}; {RecordActionDeniedError} when the record's state does not allow
   * `delete` (`actionsOf`); {RevisionConflictError} when `options.revision` is not the record's;
   * {RecordInUseError} when a live record names it through a relation with `onDelete: 'restrict'`;
   * {DeveloperError} `leyyo.entity.no-soft-delete`.
   */
  async trash(id: string | number, options: DeleteOptions = {}): Promise<string> {
    this._refuseImmutable('trash');
    if (!this.definition.hasSoftDelete) {
      throw new DeveloperError(
        'leyyo.entity.no-soft-delete',
        `${this.definition.fqn} has no trash`,
        {
          entity: this.definition.fqn,
          hint: 'trash moves a record to the trash of an entity with soft delete; this one is declared with softDelete: false.',
          fix: 'Call remove(id) to delete the record for good, or remove softDelete: false from its @Entity.',
        },
      );
    }
    this._checkId(id);
    const trashId = randomUUID();
    const filter = await this._filter('write');
    const isMoved = await this._deleteRetried(id, options.revision, 'trash', async () => {
      const iso = this._iso();
      return this._trashIn(iso, String(id), trashId, true, filter, {
        action: 'delete',
        expected: options.revision,
        ...(await this._restrictedBy(iso, String(id))),
      });
    });
    if (!isMoved) {
      this._forget(this._iso(), String(id));
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    return trashId;
  }

  /**
   * Runs a delete (`trash`, `remove`). Another write that changed the record in the store's
   * transaction meanwhile (`StoreChangedError`, a write conflict of MongoDB) is
   * `RevisionConflictError`; without a revision the delete reads the record again and is tried
   * again, a few times with a random wait (`RevisionSettings`), as `update` is (entity-792). With
   * a revision it fails at once. The store's own abort (`StoreAbortedError`) is tried again with or
   * without a revision.
   * @throws {RevisionConflictError} With a revision, or after the last try.
   */
  private async _deleteRetried<R>(
    id: string | number,
    revision: number | undefined,
    verb: string,
    once: () => Promise<R>,
  ): Promise<R> {
    const guarded = async (): Promise<R> => {
      try {
        return await once();
      } catch (e) {
        if (e instanceof StoreChangedError && this._isOwnChange(e)) {
          throw RevisionConflictError.from(e, { entity: this.definition.fqn, id });
        }
        throw e;
      }
    };
    return this._retried(
      id,
      revision !== undefined,
      `an unconditional ${verb} met another write; it is tried again`,
      guarded,
    );
  }

  /**
   * The relations of this service's repositories that refuse a delete of this entity: `@Relation`
   * and the polymorphic parents with `onDelete: 'restrict'`.
   */
  private _restrictions(): readonly Restriction[] {
    const count = repositories.count;
    const { fqn } = this.definition;
    if (this._restrictionCache?.count !== count) {
      const owners = repositories.list().flatMap((owner) =>
        [...owner.definition.fields.values()].flatMap((f): Restriction[] => {
          if (f.relation?.onDelete === 'restrict' && getFqn(f.relation.target) === fqn) {
            return [{ owner, field: f.name, isMany: f.relation.isMany, isParent: false }];
          }
          return f.polymorphic?.onDelete === 'restrict' &&
            polymorphicParents.targetsOf(f).includes(fqn)
            ? [{ owner, field: f.name, isMany: false, isParent: true }]
            : [];
        }),
      );
      this._restrictionCache = { count, owners };
    }
    return this._restrictionCache.owners;
  }

  /**
   * The first relation with `onDelete: 'restrict'` through which a live record names this one, if
   * any, with the revision this one was read at. Read before the delete's own transaction: a
   * store's transaction reads by key only, and a query beside it would take a second connection
   * while the first is held. So a record written between this read and the commit of the delete is
   * not seen, on any store, unless its transaction wrote this one too: the revision moved then, and
   * the delete asks again (design 4.3.3). In every isolation the record reaches (all of them for a
   * global one), without the query filter: a record the caller may not see holds the delete back
   * too. The record itself never does.
   */
  private async _restrictedBy(
    iso: readonly string[],
    id: string,
  ): Promise<Pick<DeleteCall, 'restriction' | 'asked'>> {
    const restrictions = this._restrictions();
    if (restrictions.length === 0) {
      return {};
    }
    const key = this._docKey(iso, id);
    const read = (await this._recordAt(key))?.value;
    if (read === undefined) {
      return {};
    }
    const asked = read['_revision'] as number;
    for (const r of restrictions) {
      const where: StoreWhere[] = [
        ...(r.isParent
          ? [
              {
                path: r.field,
                op: 'eq' as const,
                values: [polymorphicParents.urnOf(this.definition.fqn, id)],
              },
            ]
          : this._nest([{ field: r.field, isMany: r.isMany }], (at) => [idIs(at('id'), id)])),
        ...this._isoConditions(this._isolationOf(iso)),
        { path: '_trashId', op: 'undefined' },
      ];
      if (await r.owner._isNaming(where, r.owner === (this as unknown) ? key : undefined)) {
        return { restriction: r, asked };
      }
    }
    return { asked };
  }

  /**
   * Whether a stored record matches, other than the one of `own`. A query sees what is committed;
   * inside `repositories.transaction` each match is read again through it, so a record the work
   * already deleted or moved away holds nothing back.
   */
  private async _isNaming(where: readonly StoreWhere[], own: string | undefined): Promise<boolean> {
    const col = this._collection();
    const unit = this._unit();
    const size = unit === undefined ? 2 : 100;
    const passed = new Set<string>(own === undefined ? [] : [own]);
    for (;;) {
      const limit = size + passed.size;
      const found = await col.find({ where, limit, isConsistent: true });
      for (const r of found.filter((f) => !passed.has(f.key))) {
        const now = unit === undefined ? r : await unit.tx.get(col, r.key);
        if (now !== undefined && storeMatcher.matches(now.value, where)) {
          return true;
        }
        passed.add(r.key);
      }
      if (found.length < limit) {
        return false;
      }
    }
  }

  /** @throws {RecordInUseError} When a relation refuses the delete. */
  private _checkRestriction(id: string, restriction: Restriction | undefined): void {
    if (restriction !== undefined) {
      throw new RecordInUseError({
        entity: this.definition.fqn,
        id,
        owner: restriction.owner.definition.fqn,
        field: restriction.field,
      });
    }
  }

  /**
   * Deletes a record for good, trashed or not, with its unique keys. With `options.revision`, a
   * record at another revision is not deleted.
   * @throws {RecordNotFoundError} When there is none, or the query filter of the call (`write`)
   * hides it; {RecordActionDeniedError} when the record's state does not allow `delete`
   * (`actionsOf`); {RevisionConflictError} when `options.revision` is not the record's;
   * {RecordInUseError} when a live record names it through a relation with `onDelete: 'restrict'`;
   * {RecordHeldError} when it is held (`recordHolds`); {RecordHoldsUnknownError} when the service
   * takes holds and has not got them yet.
   */
  async remove(id: string | number, options: DeleteOptions = {}): Promise<void> {
    this._refuseImmutable('remove');
    this._checkId(id);
    const filter = await this._filter('write');
    const isRemoved = await this._deleteRetried(id, options.revision, 'remove', async () => {
      const iso = this._iso();
      return this._removeIn(iso, String(id), undefined, false, filter, {
        action: 'delete',
        expected: options.revision,
        ...(await this._restrictedBy(iso, String(id))),
      });
    });
    if (!isRemoved) {
      this._forget(this._iso(), String(id));
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
  }

  // endregion
  // region cache

  /**
   * Clears the shared cache of records (`docs/design.md` 13): with `ids`, their records in the
   * isolation with the links of their unique fields and their "not found" entries; without them,
   * every key of the entity (of the isolation when given), when the cache can list its keys
   * (`canScan`); else it logs that the records leave with their TTL. The next read takes them from
   * the store. The hub's `entity.clear-cache` calls it; the local caches of the pods are cleared
   * there.
   * @throws {IsolationMissingError} when `ids` are given without every isolation value, or a part
   * of the isolation is given, or a value is empty or holds `::`.
   */
  async clearCache(scope: CacheClearScope = {}): Promise<void> {
    const def = this.definition;
    const given = scope.isolation;
    const iso =
      given === undefined && scope.ids === undefined
        ? undefined
        : def.isolation.map((name) => {
            const value = given?.[name];
            if (value === undefined || !this._isIsolationValue(value)) {
              throw new IsolationMissingError({ entity: def.fqn, isolation: name });
            }
            return value;
          });
    const ids = scope.ids?.map(String);
    if (ids !== undefined && iso !== undefined) {
      for (const id of ids) {
        this._forget(iso, id);
      }
    }
    const conn = this._cache();
    if (conn === undefined) {
      return;
    }
    if (ids !== undefined && iso !== undefined) {
      if (ids.length === 0) {
        return;
      }
      const isDone = await this._cacheWrite(() =>
        conn.purge(
          ids.map((id) => this._cacheKey(iso, '$', id)),
          ids.map((id) => this._cacheKey(iso, '@', id)),
        ),
      );
      if (!isDone) {
        for (const id of ids) {
          this._lose({ iso, id, revision: undefined, links: [], isRecord: true, isLookup: false });
        }
      }
      return;
    }
    if (!conn.canScan) {
      log.warn('the cache cannot list its keys; the records of the entity leave with their TTL', {
        entity: def.fqn,
      });
      return;
    }
    await this._cacheCall(() => conn.deleteByPrefix(this._cachePrefix(iso)));
  }

  // endregion
  // region bulk jobs

  /**
   * The live record of the id in the given isolation, read from the store past the cache, for
   * event handlers and jobs (the search feeder, the ref worker): a cache that missed the retire
   * of a write (an outage of the cache, or an event that came before the writer cleared it) must
   * never hand them an older copy, which they would keep for good. The cache is refreshed under the
   * revision read. With `revision` (the event's), a record read at an older revision fails, so the
   * event is delivered again.
   * @throws {RecordBehindError} When the store gives an older revision than `revision`.
   */
  async readIn(
    isolation: EntityIsolation,
    id: string,
    options: { readonly revision?: number } = {},
  ): Promise<StoredRecord<E, T> | undefined> {
    const iso = this._isoIn(isolation);
    if (iso === undefined || !this._isId(id)) {
      return undefined;
    }
    const record = await this._recordAt(this._docKey(iso, id));
    const read = record?.value['_revision'];
    if (typeof read === 'number' && options.revision !== undefined && read < options.revision) {
      throw new RecordBehindError({
        entity: this.definition.fqn,
        id,
        read,
        revision: options.revision,
      });
    }
    const [doc, write] = this._fromStore(iso, id, record);
    await write;
    return this._stored(this._readOf(id, doc, undefined) as T | undefined);
  }

  /**
   * Where the stored record of the id stands now, read from the store past the cache: its
   * revision and, while it is in the trash, its trash id; `undefined` when it is gone. For jobs
   * that act on an event and must not act on one that a later write made stale.
   */
  async stateIn(
    isolation: EntityIsolation,
    id: string,
  ): Promise<{ readonly revision: number; readonly trashId?: string } | undefined> {
    const iso = this._isoIn(isolation);
    if (iso === undefined || !this._isId(id)) {
      return undefined;
    }
    const found = await this._recordAt(this._docKey(iso, id));
    if (found === undefined) {
      return undefined;
    }
    const trashId = found.value['_trashId'];
    return {
      revision: found.value['_revision'] as number,
      ...(typeof trashId === 'string' ? { trashId } : {}),
    };
  }

  /**
   * A bulk job of `EntityWorker`: writes the source's current ref into the owners of this
   * entity that embed it at `path` and differ from it in `field`, batch by batch, until none
   * differs. A path may go through lists (`many` relations): the refs of the source in them are
   * written, the other elements stay. Returns how many owners changed.
   */
  async refreshRefs(
    path: GraphPath,
    field: string,
    source: EntityDocument,
    isolation: EntityIsolation,
    options: BulkOptions = {},
  ): Promise<number> {
    const shape = this._shapeAt(path);
    if (shape === undefined || !(field in shape)) {
      return 0;
    }
    const sourceId = scalar(source['id']);
    const ref = this._pick(source, shape);
    const hops = path.hops.map((h) => ({ field: h.field, isMany: h.isMany }));
    const where = (inner: (at: (p: string) => string) => StoreWhere[]): StoreWhere[] => [
      ...this._isoConditions(isolation),
      ...this._nest(hops, (at) => [idIs(at('id'), sourceId), ...inner(at)]),
    ];
    const write = (r: StoreRecord): Promise<BulkStep> =>
      this._rewrite(r, hops, sourceId, (current) => {
        const next = { ...ref };
        if (current['_trashId'] !== undefined) {
          // A mark belongs to the owner; the new ref keeps it.
          next['_trashId'] = current['_trashId'];
        }
        return next;
      });
    const value = ref[field];
    if (value === undefined) {
      return this._ofEvent((unreadable) =>
        this._bulk(
          where((at) => [{ path: at(field), op: 'not-undefined' }]),
          options,
          write,
          unreadable,
        ),
      );
    }
    if (isObject(value) && (typeof value['id'] === 'string' || typeof value['id'] === 'number')) {
      // Each pass ends when its condition matches nothing: an owner it wrote never matches again.
      const id = value['id'];
      return this._ofEvent(
        async (unreadable) =>
          (await this._bulk(
            where((at) => [{ path: at(`${field}.id`), op: 'not-eq', values: [id] }]),
            options,
            write,
            unreadable,
          )) +
          (await this._bulk(
            where((at) => [{ path: at(`${field}.id`), op: 'undefined' }]),
            options,
            write,
            unreadable,
          )),
      );
    }
    // A list of ids has no condition that a written owner makes false: page through all owners;
    // an owner whose refs are already equal is left as it is.
    return this._ofEvent((unreadable) =>
      this._page(
        where(() => []),
        options,
        write,
        unreadable,
      ),
    );
  }

  /**
   * A job of `EntityWorker` on the counted entity of a stored rollup (entity-830): the rollup's
   * value per owner id, over the live records of this entity in `isolation` (its own names), from
   * the store and without the filters of a call. An owner no record points to is missing.
   */
  async rollupIn(
    isolation: EntityIsolation,
    rollup: RollupField,
    ownerIds: readonly string[],
  ): Promise<Map<string, unknown>> {
    const values = new Map<string, unknown>();
    const own = Object.fromEntries(
      this.definition.isolation.flatMap((n) =>
        isolation[n] === undefined ? [] : [[n, isolation[n]]],
      ),
    ) as EntityIsolation;
    const ids = ownerIds.flatMap(idForms);
    for (let start = 0; start < ids.length; start += LIMIT.max) {
      const part = ids.slice(start, start + LIMIT.max);
      const result = await this._regexLimited(() =>
        this._collection().aggregate({
          where: [
            ...this._isoConditions(own),
            ...this._liveWhere(),
            ...rollup.where.map((c) => this._conditionOf(c.name, c.op, c.values)),
            this._conditionOf(`${rollup.via}.id`, 'in', part),
          ],
          groupBy: [`${rollup.via}.id`],
          values: [
            {
              as: 'value',
              fn: rollup.fn,
              ...(rollup.name === undefined ? {} : { path: rollup.name }),
            },
          ],
          having: [],
          orderBy: [],
          limit: part.length,
          offset: 0,
          isConsistent: true,
        }),
      );
      for (const group of result.groups) {
        const key = group.keys[0];
        if (typeof key === 'string' || typeof key === 'number') {
          values.set(String(key), group.values['value'] ?? null);
        }
      }
    }
    return values;
  }

  /**
   * The values of a rollup of another entity that counts this one (`RollupRequest`), per owner
   * id, for that entity in this service or in another (`POST .../rollups` of
   * `@leyyo/entity-http`, services only; entity-830): over the live records in
   * `request.isolation` (the names of this entity; the others are left out), from the store and
   * without the filters of a call, like `rollupIn`. The request comes from another service, so it
   * is checked like a report: `via` is a relation of one record, and `via`, `name` and `where`
   * name fields a report may use.
   * `request.isolation` names every isolation of this entity: a missing or misspelled one would
   * count every tenant. When the call itself carries a value of it (a machine token of one
   * tenant), the request asks for that one.
   * @throws {ReportSyntaxError}, {InvalidFilterError}, {FilterFieldError} for a request a report
   * refuses; {RollupIsolationMissingError}, {RollupIsolationDeniedError}.
   */
  async rollupsFor(request: RollupRequest): Promise<Map<string, unknown>> {
    for (const isolation of this.definition.isolation) {
      const asked = Object.hasOwn(request.isolation, isolation)
        ? request.isolation[isolation]
        : undefined;
      if (asked === undefined || !this._isIsolationValue(asked)) {
        throw new RollupIsolationMissingError({ entity: this.definition.fqn, isolation });
      }
      const own = entityContext.isolation(isolation);
      if (own !== undefined && own !== '' && own !== asked) {
        throw new RollupIsolationDeniedError({ entity: this.definition.fqn, isolation });
      }
    }
    const via = this.definition.fields.get(request.via);
    if (via?.relation === undefined || via.relation.isMany) {
      throw new ReportSyntaxError({
        problem: `${request.via} is no relation of ${this.definition.fqn} to one record`,
      });
    }
    const name = request.name === undefined ? {} : { name: request.name };
    const where = [...(request.where ?? [])];
    // The fields must be ones a list may filter by, as a report's must (`report` checks them later).
    for (const field of [request.via, ...(request.name === undefined ? [] : [request.name])]) {
      this._checkListField(field, 'filter');
    }
    for (const condition of where) {
      this._checkListField(condition.name, 'filter');
    }
    filterCheck.report(
      this.definition.fqn,
      { groupBy: [request.via], values: [{ as: 'value', fn: request.fn, ...name }], where },
      this._fieldPolicy(),
    );
    return this.rollupIn(
      request.isolation,
      { target: this.cls, via: request.via, where, fn: request.fn, ...name, when: 'always' },
      request.ids,
    );
  }

  /**
   * The values of a rollup computed while an answer is made, when its counted entity is served by
   * another service: through the remote in `lookupSources` (`POST .../rollups`), in the isolation
   * of the call. That service counts as a system read: its rules per caller do not apply, as for a
   * stored rollup.
   * @throws {DeveloperError} `leyyo.entity.no-rollup-source` when the entity has no remote with
   * the route.
   */
  private async _remoteRollupValues(
    rollup: RollupField,
    ids: readonly string[],
  ): Promise<Map<string, unknown>> {
    const counted = entityMeta.of(rollup.target).fqn;
    const source = lookupSources.find(counted)?.rollupsOf;
    if (source === undefined) {
      throw new DeveloperError(
        'leyyo.entity.no-rollup-source',
        `${this.definition.fqn} has a rollup of ${counted}, which has no repository here and no remote with POST .../rollups`,
        {
          entity: this.definition.fqn,
          counted,
          hint: "A rollup counts the records of its entity through that entity's repository in this service, or its remote in another service (lookupSources, like relations).",
          fix: `Register the remote at startup: lookupSources.remote(${counted}, inject(<its @Remote>)); the service of ${counted} serves it with EntityController of @leyyo/entity-http.`,
        },
      );
    }
    const iso = this._iso();
    return source({
      isolation: Object.fromEntries(this.definition.isolation.map((n, i) => [n, iso[i] ?? ''])),
      via: rollup.via,
      fn: rollup.fn,
      ...(rollup.name === undefined ? {} : { name: rollup.name }),
      where: rollup.where,
      ids,
    });
  }

  /**
   * The values of a stored rollup per owner id, from the counted entity's source (entity-830):
   * its repository in this service, else its remote in `lookupSources`, wherever it is served.
   * `undefined`, warned once per rollup, when it has neither, or a remote without
   * `POST .../rollups`: the values stay as they are, and the event is not tried again for good.
   */
  private async _storedRollupValues(
    rollup: RollupField,
    isolation: EntityIsolation,
    ids: readonly string[],
  ): Promise<Map<string, unknown> | undefined> {
    const local = repositories.find(rollup.target);
    if (local !== undefined) {
      return local.rollupIn(isolation, rollup, ids);
    }
    const counted = entityMeta.of(rollup.target).fqn;
    const source = lookupSources.find(counted)?.rollupsOf;
    if (source === undefined) {
      const key = `${this.definition.fqn}>${counted}.${rollup.via}`;
      if (!UNSOURCED_ROLLUPS.has(key)) {
        UNSOURCED_ROLLUPS.add(key);
        log.warn('a stored rollup has no source for its counted entity', {
          entity: this.definition.fqn,
          counted,
          via: rollup.via,
          hint: "A stored rollup counts the records of its entity through that entity's repository in this service, or its remote in another service.",
          fix: `Register the remote: lookupSources.remote(${counted}, inject(<its @Remote>)), served by @leyyo/entity-http with POST .../rollups.`,
        });
      }
      return undefined;
    }
    return source({
      isolation,
      via: rollup.via,
      fn: rollup.fn,
      ...(rollup.name === undefined ? {} : { name: rollup.name }),
      where: rollup.where,
      ids,
    });
  }

  /**
   * A job of `EntityWorker` (entity-830): computes the stored rollups of this entity that count
   * `target` again for the records `ids` in `isolation`, and writes those that changed as a
   * system write. A record that is gone is skipped; one written meanwhile is read again. Returns
   * how many records changed.
   */
  async refreshRollups(
    target: AnyClass,
    isolation: EntityIsolation,
    ids: readonly string[],
    options: BulkOptions = {},
  ): Promise<number> {
    const fields = [...this.definition.fields.values()].filter(
      (f) => f.rollup?.when === 'always' && f.rollup.target === target,
    );
    if (fields.length === 0 || ids.length === 0) {
      return 0;
    }
    const computed = new Map<string, Map<string, unknown>>();
    for (const field of fields) {
      const values =
        field.rollup === undefined
          ? undefined
          : await this._storedRollupValues(field.rollup, isolation, ids);
      if (values !== undefined) {
        computed.set(field.name, values);
      }
    }
    if (computed.size === 0) {
      return 0;
    }
    const iso = this.definition.isolation.map((n) => isolation[n] ?? '');
    return this._ofEvent(async (unreadable) => {
      let count = 0;
      for (const id of ids) {
        this._checkStop(options);
        for (let attempt = 0; ; attempt++) {
          const r = await this._recordAt(this._docKey(iso, id));
          if (r?.value['_revision'] === undefined) {
            break;
          }
          const set: Record<string, unknown> = {};
          for (const field of fields.filter((f) => computed.has(f.name))) {
            const value =
              computed.get(field.name)?.get(id) ?? (field.rollup?.fn === 'count' ? 0 : null);
            if (!isDeepStrictEqual(r.value[field.name], value)) {
              set[field.name] = value;
            }
          }
          if (Object.keys(set).length === 0) {
            break;
          }
          const step = await this._handled(
            r,
            (record) => this._patchOwner(record, set, []),
            unreadable,
          );
          if (step === 'done') {
            count++;
          }
          if (step !== 'retry' || attempt >= PAGE_RETRIES) {
            break;
          }
        }
      }
      return count;
    });
  }

  /**
   * Whether stored records are older than the entity's `schema`, and if so writes an
   * `entity.schema-outdated` event to the outbox, so one worker upgrades them
   * (`upgradeStored`). `EntityWorker` calls it for every repository when it starts. Returns
   * whether it wrote the event.
   */
  async requestUpgrade(): Promise<boolean> {
    const { schema, fqn } = this.definition;
    if (schema === undefined || schema <= 1) {
      return false;
    }
    const col = this._collection();
    const isOutdated = await Promise.all(
      // Once per start: consistent, so records written just before are counted too.
      this._outdated(schema).map(
        async (where) => (await col.count(where, { isConsistent: true })) > 0,
      ),
    );
    if (!isOutdated.includes(true)) {
      return false;
    }
    const event: OutboxEvent = {
      id: randomUUID(),
      topic: ENTITY_TOPICS.schemaOutdated,
      // One key per entity: its events go to one consumer, one after another.
      key: fqn,
      data: { entity: fqn, schema },
      dataVersion: 1,
      createdAt: new Date().toISOString(),
      // About the entity, not a record: no revision; the only event of its write.
      revision: 0,
      seq: 0,
    };
    await this._outboxCollection().insert(
      this._eventKey([], event.id),
      event as unknown as EntityDocument,
    );
    return true;
  }

  /**
   * A bulk job of `EntityWorker`: brings every stored record older than the entity's `schema` up
   * to it with the `upgrades` of the entity, in every isolation, trashed ones included. Each
   * record is replaced in a transaction of its own, under its CAS, with its unique keys moved
   * when an upgrade changed a unique value; `updatedAt` stays. A record whose new unique value is
   * taken is logged and left as it is (reads still upgrade it lazily). Returns how many changed.
   */
  async upgradeStored(options: BulkOptions = {}): Promise<number> {
    const { schema } = this.definition;
    if (schema === undefined || schema <= 1) {
      return 0;
    }
    let count = 0;
    for (const where of this._outdated(schema)) {
      count += await this._bulk(where, options, (r) => this._upgradeOne(r, schema));
    }
    return count;
  }

  /**
   * Asks the workers to fill a new exchange currency into stored amounts: when a record of the
   * entity has an exchange field without the value of a currency of `entityContext.exchange()`,
   * across every isolation, writes an `entity.exchange-outdated` event to the outbox. Returns
   * whether it did. `EntityWorker.start` calls it for every repository.
   * @throws {DeveloperError} `leyyo.entity.no-exchange-source`.
   */
  async requestExchange(): Promise<boolean> {
    const { fqn } = this.definition;
    if (this._exchangeFields().length === 0) {
      return false;
    }
    const col = this._collection();
    let isOutdated = false;
    for (const where of this._exchangeMissing()) {
      if ((await col.count(where, { isConsistent: true })) > 0) {
        isOutdated = true;
        break;
      }
    }
    if (!isOutdated) {
      return false;
    }
    const event: OutboxEvent = {
      id: randomUUID(),
      topic: ENTITY_TOPICS.exchangeOutdated,
      key: fqn,
      data: { entity: fqn },
      dataVersion: 1,
      createdAt: new Date().toISOString(),
      // About the entity, not a record: no revision; the only event of its write.
      revision: 0,
      seq: 0,
    };
    await this._outboxCollection().insert(
      this._eventKey([], event.id),
      event as unknown as EntityDocument,
    );
    return true;
  }

  /**
   * A bulk job of `EntityWorker`: fills the currencies an exchange amount lacks, at the rates of
   * its `rateAt`, in every isolation, trashed records included; the values it has stay. A record
   * whose rates are missing is logged and left. `updatedAt` stays. Returns how many changed.
   */
  async fillExchange(options: BulkOptions = {}): Promise<number> {
    let count = 0;
    for (const where of this._exchangeMissing()) {
      count += await this._bulk(where, options, (r) => this._fillOne(r));
    }
    return count;
  }

  /**
   * A bulk job the application runs after a field became `@Encrypted` or searchable (or
   * `EntityWorker` at its start with `encryptsStored`): protects every stored value of an encrypted
   * field that is not a payload yet, in place, with the purposes a write uses (the field's chain,
   * the record's isolation values and its id), in every isolation, trashed records included; until
   * then such a record fails to read with `ProtectedPayloadInvalidError`. It also protects again a
   * payload of older purposes (written before the record id was bound to it, protect-5), so it can no longer be moved to another record, and adds the blind index a
   * searchable field lacks (protect-45). `null` and missing values stay, and so does a value of the
   * form of a payload that opens with no purpose of the record, or whose key is gone (logged by its
   * field, never its value); the other fields of that record and the records after it are
   * protected all the same. Each record is replaced in a transaction of its own,
   * under its CAS, with `_revision` raised, the cache cleared and a `record-updated` event
   * (`isSystem: true`, no changed fields); `updatedAt` stays and no hook runs. It reads every
   * record with a value in such a field, since no store condition tells a payload from a clear
   * value. Returns how many records changed.
   */
  async encryptStored(options: BulkOptions = {}): Promise<number> {
    const names = encryptedFields.namesOf(this.definition);
    if (names.length === 0) {
      return 0;
    }
    const present = names.map((n): StoreWhere[] => [
      { path: n, op: 'not-undefined' },
      { path: n, op: 'not-null' },
    ]);
    const where: StoreWhere[] = [
      { path: '_revision', op: 'not-undefined' },
      ...(present.length === 1 ? (present[0] ?? []) : [{ or: present }]),
    ];
    // A sealed value still matches: page through every match in a fixed order.
    return this._page(where, options, (r) => this._encryptOne(r));
  }

  /**
   * Asks the workers to fill stored rollups (entity-830): when a live record lacks the value of a
   * rollup with `when: 'always'` (one added to an entity that has records), across every
   * isolation, writes an `entity.rollup-outdated` event to the outbox. Returns whether it did.
   * `EntityWorker.start` calls it for every repository.
   */
  async requestRollups(): Promise<boolean> {
    const { fqn } = this.definition;
    const col = this._collection();
    let isOutdated = false;
    for (const where of this._rollupMissing()) {
      if ((await col.count(where, { isConsistent: true })) > 0) {
        isOutdated = true;
        break;
      }
    }
    if (!isOutdated) {
      return false;
    }
    const event: OutboxEvent = {
      id: randomUUID(),
      topic: ENTITY_TOPICS.rollupOutdated,
      key: fqn,
      data: { entity: fqn },
      dataVersion: 1,
      createdAt: new Date().toISOString(),
      // About the entity, not a record: no revision; the only event of its write.
      revision: 0,
      seq: 0,
    };
    await this._outboxCollection().insert(
      this._eventKey([], event.id),
      event as unknown as EntityDocument,
    );
    return true;
  }

  /**
   * A bulk job of `EntityWorker` (entity-830): computes the stored rollups a live record lacks, in
   * every isolation, as a system write. A rollup whose counted entity has no repository in this
   * service is left. Returns how many records changed.
   */
  async fillRollups(options: BulkOptions = {}): Promise<number> {
    let count = 0;
    for (const where of this._rollupMissing()) {
      count += await this._bulk(where, options, (r) => this._fillRollupsOf(r));
    }
    return count;
  }

  /** The conditions of the live records without a stored rollup's value, one per rollup. */
  private _rollupMissing(): StoreWhere[][] {
    return [...this.definition.fields.values()]
      .filter((f) => f.rollup?.when === 'always')
      .map((f) => [...this._liveWhere(), { path: f.name, op: 'undefined' }]);
  }

  /** Fills the stored rollups a record lacks (`fillRollups`); `skip` when none can be computed. */
  private async _fillRollupsOf(r: StoreRecord): Promise<BulkStep> {
    const id = scalar(r.value['id']);
    const isolation = Object.fromEntries(
      this.definition.isolation.map((n, i) => [n, this._isoOf(r.value)[i] ?? '']),
    ) as EntityIsolation;
    const set: Record<string, unknown> = {};
    for (const field of this.definition.fields.values()) {
      const rollup = field.rollup;
      if (rollup?.when !== 'always' || r.value[field.name] !== undefined) {
        continue;
      }
      const values = await this._storedRollupValues(rollup, isolation, [id]);
      if (values !== undefined) {
        set[field.name] = values.get(id) ?? (rollup.fn === 'count' ? 0 : null);
      }
    }
    return Object.keys(set).length === 0 ? 'skip' : this._patchOwner(r, set, []);
  }

  /**
   * Refuses a change or a deletion of an immutable entity's record (entity-825): a mistake of the
   * code, since no route of the entity takes one.
   * @throws {DeveloperError} `leyyo.entity.immutable`.
   */
  private _refuseImmutable(verb: string): void {
    if (this.definition.isImmutable) {
      throw new DeveloperError(
        'leyyo.entity.immutable',
        `${this.definition.fqn} is immutable: its records are never changed or deleted (${verb})`,
        {
          entity: this.definition.fqn,
          verb,
          hint: "An entity with traits: ['immutable'] (a ledger, an audit log) keeps every record as it was inserted; a correction is a new record.",
          fix: `Insert a new record of ${this.definition.fqn} instead, or remove immutable from its traits.`,
        },
      );
    }
  }

  /**
   * Removes for good the records marked deleted before `before` (by default the wait of the
   * entity, `trashRetentionMs`, else of `TrashSettings`), in every isolation: each by its own
   * time of deletion (`updatedAt`, which the mark writes and no later write of a marked record
   * moves), a cascaded record too. The owners of a removed record follow through
   * `{entity}.record-removed`. `EntityWorker` and `EntityTrash` run it at intervals. Returns how
   * many records it removed. It has no offset: every round reads the marked records again and
   * removes what it read, so a record another pod purges meanwhile moves none out of reach.
   * A held record stays (`recordHolds`). In a service that takes holds, the holds are asked for again
   * first; while the central application does not answer, nothing is removed.
   */
  async purgeTrash(before?: Date | string, options: BulkOptions = {}): Promise<number> {
    const def = this.definition;
    if (!def.hasSoftDelete) {
      return 0;
    }
    const waitMs = Math.max(0, def.trashRetentionMs ?? settings.get(TrashSettings).retentionMs);
    const cutoff =
      before === undefined
        ? new Date(Date.now() - waitMs).toISOString()
        : new Date(before).toISOString();
    const where: StoreCondition[] = [
      { path: '_trashId', op: 'not-undefined' },
      { path: 'updatedAt', op: 'lt', values: [cutoff] },
    ];
    if (recordHolds.isOn) {
      // Asked only when there is something to remove: a round runs every minute in every pod.
      const first = await this._collection().find({ where, limit: 1, isConsistent: true });
      if (first.length === 0) {
        return 0;
      }
      if (!(await recordHolds.refresh())) {
        log.warn('expired trash is not removed: the holds are not known', { entity: def.fqn });
        return 0;
      }
    }
    const purge = async (r: StoreRecord): Promise<BulkStep> =>
      // Only while it is in the trash it was read in.
      (await this._removeIn(
        this._isoOf(r.value),
        scalar(r.value['id']),
        scalar(r.value['_trashId']),
        true,
      ))
        ? 'done'
        : 'skip';
    // Held records still match afterwards, any number of them: page past them.
    return this._hasHolds() ? this._page(where, options, purge) : this._bulk(where, options, purge);
  }

  /**
   * Erases a person from the records of this entity (`erasure.run`, which plans it): removes or
   * anonymizes every record that names them, in the isolation given or in every one, and answers
   * what it did and what it left. A record marked deleted is removed, also where the live ones are
   * anonymized: nobody needs it any more. A held record stays as it is.
   */
  async erasePerson(
    work: EraseWork,
    person: string,
    isolation?: Readonly<Record<string, string>>,
    options: BulkOptions = {},
  ): Promise<Omit<ErasureResult, 'entity'>> {
    const unknown = Object.keys(isolation ?? {}).filter(
      (n) => !this.definition.isolation.includes(n),
    );
    if (unknown.length > 0) {
      // Left out, it would erase the person of that id in every isolation.
      throw new DeveloperError(
        'leyyo.entity.erasure-isolation',
        `An erasure names the isolation ${unknown.join(', ')}, which ${this.definition.fqn} does not have`,
        {
          entity: this.definition.fqn,
          names: unknown,
          hint: `Its records cannot be told apart by it; it has ${this.definition.isolation.join(', ') || 'none'}.`,
          fix: 'Correct the name, or send the request without isolation to erase in every one.',
        },
      );
    }
    const where: StoreCondition[] = [
      idIs(work.path, person),
      ...this._isoConditions(isolation ?? {}),
    ];
    const reason = work.reason === undefined ? {} : { reason: work.reason };
    if (work.onErase === 'keep') {
      const count = await this._collection().count(where, { isConsistent: true });
      return {
        removed: 0,
        anonymized: 0,
        left: count === 0 ? [] : [{ cause: 'kept', count, ...reason }],
      };
    }
    const done = { removed: 0, anonymized: 0 };
    const left = new Map<
      string,
      { cause: ErasureLeft; count: number; ids: string[]; reason?: string }
    >();
    const leave = (cause: ErasureLeft, id: string, error?: string): void => {
      const key = `${cause} ${error ?? ''}`;
      const found = left.get(key) ?? {
        cause,
        count: 0,
        ids: [],
        ...(error === undefined ? {} : { reason: error }),
      };
      found.count++;
      if (found.ids.length < ERASURE_IDS_MAX) {
        found.ids.push(id);
      }
      left.set(key, found);
    };
    // A record that is kept or fails still matches: page past it.
    await this._page(where, options, async (r) => {
      const iso = this._isoOf(r.value);
      const id = scalar(r.value['id']);
      try {
        if (this._isHeld(iso, id)) {
          leave('held', id);
          return 'skip';
        }
        await this._eraseOne(work, r, iso, id, done);
        await this._forgetValues(r.value);
        return 'done';
      } catch (e) {
        if (
          e instanceof RevisionConflictError ||
          (e instanceof StoreChangedError && this._isOwnChange(e))
        ) {
          return 'retry';
        }
        const error = BaseError.cast(e);
        log.error('a record could not be erased', error, { entity: this.definition.fqn, id });
        leave('failed', id, error.name);
        return 'skip';
      }
    });
    return { ...done, left: [...left.values()] };
  }

  /** Removes or anonymizes one record of the person and counts it. */
  private async _eraseOne(
    work: EraseWork,
    r: StoreRecord,
    iso: readonly string[],
    id: string,
    done: { removed: number; anonymized: number },
  ): Promise<void> {
    if (work.onErase === 'remove' || r.value['_trashId'] !== undefined) {
      const call = { isErasure: true };
      if (await this._removeIn(iso, id, undefined, true, undefined, call)) {
        done.removed++;
      }
      return;
    }
    const isolation = Object.fromEntries(
      this.definition.isolation.map((n, i) => [n, iso[i] ?? '']),
    );
    const revision = r.value['_revision'] as number;
    const next = await entityContext.runIn(isolation, () =>
      this._updateOnce(id, work.set as Partial<T>, {
        unset: work.unset.filter((n) => r.value[n] !== undefined),
        revision,
        isErasure: true,
      }),
    );
    // Nothing was left to clear: an earlier run did it.
    if ((next as EntityDocument)['_revision'] !== revision) {
      done.anonymized++;
    }
  }

  /**
   * Takes the values for a history out of the events of an erased record that still wait in the
   * outbox (parked ones wait for an operator, without an end). One a relay holds right now is sent
   * within its lease and left alone.
   */
  private async _forgetValues(doc: EntityDocument): Promise<void> {
    if (!entities.$leyyo.hasHistory(this.definition.fqn)) {
      return;
    }
    const col = this._outboxCollection();
    const events = await col.find({
      where: [{ path: 'key', op: 'eq', values: [this.urn(doc as T)] }],
      isConsistent: true,
    });
    const now = new Date().toISOString();
    for (const event of events) {
      const data = event.value['data'];
      const until = event.value['claimedUntil'];
      if (
        !isObject(data) ||
        data['values'] === undefined ||
        (typeof until === 'string' && until > now)
      ) {
        continue;
      }
      const rest = Object.fromEntries(Object.entries(data).filter(([n]) => n !== 'values'));
      await this._transaction(async (tx) => {
        const read = await tx.get(col, event.key);
        if (read !== undefined && read.value['claimedUntil'] === until) {
          await tx.replace(col, read, { ...read.value, data: rest });
        }
      });
    }
  }

  /**
   * A bulk job of `EntityWorker` for a relation with `onDelete: 'mark'`: gives the ref at
   * `field` of every owner the source's trash id; in a list (a `many` relation) only the refs of
   * the source. Returns how many owners changed.
   */
  async markOwners(
    field: string,
    sourceId: string,
    isolation: EntityIsolation,
    trashId: string,
    options: BulkOptions = {},
  ): Promise<number> {
    const hops = [{ field, isMany: this.definition.fields.get(field)?.relation?.isMany === true }];
    return this._ofEvent((unreadable) =>
      this._bulk(
        [
          ...this._isoConditions(isolation),
          ...this._nest(hops, (at) => [
            idIs(at('id'), sourceId),
            { path: at('_trashId'), op: 'undefined' },
          ]),
        ],
        options,
        (r) => this._rewrite(r, hops, sourceId, (current) => ({ ...current, _trashId: trashId })),
        unreadable,
      ),
    );
  }

  /**
   * A bulk job of `EntityWorker` for a relation with `onDelete: 'cascade'`: the owners whose
   * `field` is the source go to the trash with the source's trash id, or are deleted for good
   * with it. Each owner writes its own events, so a cascade goes on down the graph. For a
   * polymorphic parent (entity-827) `sourceId` is the URN of the source
   * (`polymorphicParents.urnOf`) and the owners are those whose `field` equals it. Returns how many
   * owners changed.
   */
  async cascadeOwners(
    field: string,
    sourceId: string,
    isolation: EntityIsolation,
    action: CascadeAction,
    trashId: string | undefined,
    options: BulkOptions = {},
  ): Promise<number> {
    const isParent = this.definition.fields.get(field)?.polymorphic?.role === 'parent';
    const where: StoreCondition[] = [
      isParent ? { path: field, op: 'eq', values: [sourceId] } : idIs(`${field}.id`, sourceId),
      ...this._isoConditions(isolation),
    ];
    if (action === 'remove') {
      return this._ofEvent((unreadable) =>
        // A held owner still matches afterwards: page past it instead of reading it again.
        this._hasHolds()
          ? this._page(where, options, (r) => this._cascadeRemove(r), unreadable)
          : this._bulk(where, options, (r) => this._cascadeRemove(r), unreadable),
      );
    }
    if (trashId === undefined) {
      return 0;
    }
    where.push({ path: '_trashId', op: 'undefined' });
    return this._ofEvent((unreadable) =>
      this._bulk(
        where,
        options,
        async (r) =>
          (await this._trashIn(this._isoOf(r.value), scalar(r.value['id']), trashId, false))
            ? 'done'
            : 'skip',
        unreadable,
      ),
    );
  }

  // endregion
  // region projections

  /**
   * The record as clients see it: of the `_` fields only `_revision`, I18n fields in the caller's
   * language.
   */
  view(doc: T): EntityDocument {
    const out: EntityDocument = {};
    for (const [k, v] of Object.entries(doc)) {
      // Of the repository's own fields only the revision is sent (the leyyo rule `pag.3`).
      if (!k.startsWith('_') || k === '_revision') {
        out[k] = this.definition.fields.get(k)?.flags.isI18n === true ? this._text(v) : v;
      }
    }
    // A whole record answers its fields computed on read; a cut one (`pick`) has those it asked
    // for already (entity-828).
    if (!this._picked.has(doc)) {
      for (const field of this._onRead()) {
        this._setOnRead(out, field, doc);
      }
    }
    return out;
  }

  /**
   * Views with their refs filled: every ref, nested ones included, and every polymorphic
   * relation gets the lookup of its source (`brand: { id, name, country: { id, name } }`), read once
   * per target entity for all the views, every target at the same time, through its lookup source
   * (the local repository or a `@Remote`) and the local lookup cache. Going out never fails because
   * of a relation: a source that is missing, deleted or cannot be read is named `?{id}`
   * (`{ id: '55', name: '?55' }`), the same in every case: whether a related record never existed
   * or was deleted is not told outside. The stored ref stays as it is.
   */
  async views(
    docs: readonly T[],
    options: { readonly rollups?: readonly string[] } = {},
  ): Promise<EntityDocument[]> {
    const views = docs.map((d) => structuredClone(this.view(d)));
    const slots: Slot[] = [];
    const enums: EnumSlot[] = [];
    const shape = this._ownShape();
    const polymorphic = [...this.definition.fields.values()].filter(
      (f) => f.polymorphic !== undefined,
    );
    for (const view of views) {
      this._collect(view, shape, slots, enums);
      for (const field of polymorphic) {
        const value = view[field.name];
        for (const item of Array.isArray(value) ? (value as unknown[]) : [value]) {
          if (isObject(item) && typeof item['entity'] === 'string' && item['id'] !== undefined) {
            slots.push({ entity: item['entity'], ref: item });
          }
        }
      }
    }
    await Promise.all([
      this._fill(slots, enums),
      this._fillFiles(views),
      this._nameWriters(views),
      this._fillRollups(views, docs, options.rollups),
    ]);
    return views;
  }

  /**
   * Turns the file refs of the views into the lookups of their files (`FileLookup`, with its media
   * type, size and link), read once per file hook for all the views, through its lookup source
   * (`lookupSources.file`); a wrapped file gets its lookup in `lookup` and keeps its `custom`. A file the
   * hook does not give, or a hook that cannot be read, is named `?{id}`, as a relation is.
   */
  private async _fillFiles(views: readonly EntityDocument[]): Promise<void> {
    const fields = entityFiles.fieldsOf(this.definition);
    if (fields.length === 0) {
      return;
    }
    const byHook = new Map<string, EntityDocument[]>();
    for (const view of views) {
      for (const field of fields) {
        const file = field.file;
        const value = view[field.name];
        for (const item of Array.isArray(value) ? (value as unknown[]) : [value]) {
          const ref =
            file?.isWrapped === true ? (isObject(item) ? item['lookup'] : undefined) : item;
          if (file !== undefined && isObject(ref) && typeof ref['id'] === 'string') {
            byHook.set(file.hook, [...(byHook.get(file.hook) ?? []), ref]);
          }
        }
      }
    }
    const language = entityContext.language() ?? '';
    await Promise.all(
      [...byHook].map(async ([hook, refs]) => {
        const ids = [...new Set(refs.map((p) => String(p['id'])))];
        const source = lookupSources.file(hook);
        const lookups =
          source === undefined
            ? undefined
            : await this._lookupsOf(source.entity, ids, language, source);
        for (const ref of refs) {
          const id = String(ref['id']);
          const lookup = lookups?.get(id);
          if (lookup === undefined) {
            ref['name'] = `?${id}`;
          } else {
            Object.assign(ref, lookup);
          }
        }
      }),
    );
  }

  /**
   * Turns `user`, `client` and `actor` of `createdBy` / `updatedBy` into lookups (`SysUserView`),
   * through the users and the clients hooks, one ask per hook for all the views. A stored value of
   * another shape (a tuple not upgraded) is left as it is.
   */
  private async _nameWriters(views: readonly EntityDocument[]): Promise<void> {
    const people = new Set<string>();
    const apps = new Set<string>();
    const writers: Record<string, unknown>[] = [];
    for (const view of views) {
      for (const by of ['createdBy', 'updatedBy']) {
        const value = view[by];
        if (isObject(value)) {
          writers.push(value);
          for (const part of ['user', 'actor']) {
            if (typeof value[part] === 'string') {
              people.add(value[part]);
            }
          }
          if (typeof value['client'] === 'string') {
            apps.add(value['client']);
          }
        }
      }
    }
    if (writers.length === 0) {
      return;
    }
    const [userLookups, clientLookups] = await Promise.all([
      users.$leyyo.lookups([...people]),
      clients.$leyyo.lookups([...apps]),
    ]);
    const named = new Map(userLookups.map((p) => [p.id, p]));
    const appNamed = new Map(clientLookups.map((p) => [p.id, p]));
    for (const writer of writers) {
      for (const part of ['user', 'actor']) {
        const id = writer[part];
        if (typeof id === 'string') {
          writer[part] = named.get(id) ?? { id, name: id };
        }
      }
      const client = writer['client'];
      if (typeof client === 'string') {
        writer['client'] = appNamed.get(client) ?? { id: client, name: client };
      }
    }
  }

  /**
   * Whether `rest` names a field of `target` through single relations: every step but the last a
   * relation, and every step a field the entity shows to others (`_isShown`).
   */
  private _isColumn(target: AnyClass, rest: readonly string[]): boolean {
    let current: AnyClass = target;
    for (const [i, segment] of rest.entries()) {
      const field: EntityField | undefined = entityMeta.of(current).fields.get(segment);
      if (field === undefined || field.relation?.isMany === true || !this._isShown(field)) {
        return false;
      }
      if (i < rest.length - 1) {
        const next = field.relation?.target;
        if (next === undefined) {
          return false;
        }
        current = next;
      }
    }
    return true;
  }

  /**
   * Whether an entity shows a field to the reports of others: a filterable field, a field of its
   * lookup (`@InLookup`), a relation or an enum in its ref, or `id`, `createdAt`, `updatedAt`. Any
   * other field stays inside its own entity.
   */
  private _isShown(field: EntityField): boolean {
    return (
      field.flags.isFilterable ||
      field.lookupKey !== undefined ||
      field.relation?.isInRef === true ||
      field.enum?.isInRef === true ||
      ALWAYS_LISTABLE.includes(field.name)
    );
  }

  /**
   * Fills the columns of report rows from the related records: one `getMany` per column and step,
   * with the query filter of the target (a record the call may not read gives `null`).
   * A relation at the end gives its lookup, an I18n field its text in the caller's language, a
   * missing record `null`.
   */
  private async _columns(rows: ReportRow[], columns: readonly ReportColumn[]): Promise<void> {
    // Every column at the same time: the reads of a target at the same step are joined into one.
    await Promise.all(columns.map((column) => this._column(rows, column)));
  }

  /** Fills one column of the report rows; see `_columns`. */
  private async _column(rows: ReportRow[], column: ReportColumn): Promise<void> {
    let refs = rows.map((row) => {
      const ref = row[column.group];
      return isObject(ref) ? scalar(ref['id']) : undefined;
    });
    let target: AnyClass = column.target;
    let values: unknown[] = rows.map(() => null);
    for (const [i, segment] of [...column.rest, ''].entries()) {
      const repo = registry.find(target);
      const ids = [...new Set(refs.filter((r): r is string => r !== undefined))];
      const found = repo === undefined || ids.length === 0 ? [] : await repo.getMany(ids);
      const byId = new Map(found.flatMap((d) => (d === undefined ? [] : [[String(d['id']), d]])));
      const docs = refs.map((r) => (r === undefined ? undefined : byId.get(r)));
      if (segment === '') {
        // The last field was a relation: its lookup.
        values = docs.map((d) => (d === undefined || repo === undefined ? null : repo.lookup(d)));
        break;
      }
      const field = entityMeta.of(target).fields.get(segment);
      const next = field?.relation?.target;
      if (i === column.rest.length - 1 && next === undefined) {
        values = docs.map((d) => {
          const value = d?.[segment];
          if (value === undefined || repo === undefined) {
            return null;
          }
          return field?.flags.isI18n === true ? (repo._text(value) ?? null) : value;
        });
        break;
      }
      refs = docs.map((d) => {
        const ref = d?.[segment];
        return isObject(ref) ? scalar(ref['id']) : undefined;
      });
      target = next ?? target;
    }
    rows.forEach((row, index) => {
      row[column.name] = values[index] ?? null;
    });
  }

  /**
   * Names the refs: an enum value by its text (with the display fields its list gives it, a
   * `DisplayLookup`), a relation by the lookup of its source. Each
   * target entity is read once, all of them at the same time (`_lookupsOf`). A source that is missing,
   * marked deleted or cannot be read is named `?{id}`, with nothing that tells these apart; the gone
   * ones are logged at debug.
   */
  private async _fill(slots: readonly Slot[], enums: readonly EnumSlot[]): Promise<void> {
    const language = entityContext.language();
    for (const { keys, ref } of enums) {
      const id = scalar(ref['id']);
      const fqn = getFqn(keys);
      // A list defined with defineLiteral has its texts under its FQN; else the value is the name.
      const label =
        fqn === undefined
          ? undefined
          : i18n.find(fqn, id, language === undefined ? {} : { language });
      ref['name'] = label ?? id;
      // A list that gives its values display fields (`nam.6.5`) is on DisplayLookup.
      const display = valueDisplays.find(keys, id);
      if (display !== undefined) {
        Object.assign(ref, display);
      }
    }
    const byTarget = new Map<string, Slot[]>();
    for (const slot of slots) {
      byTarget.set(slot.entity, [...(byTarget.get(slot.entity) ?? []), slot]);
    }
    await Promise.all(
      [...byTarget].map(async ([entity, group]) => {
        const ids = [...new Set(group.map((g) => scalar(g.ref['id'])))];
        const lookups = await this._lookupsOf(entity, ids, language ?? '');
        // The cache is per isolation, never per caller: what the caller may see is asked per call.
        const shown = ids.filter((id) => lookups?.has(id) === true);
        // A caller-bound remote was asked for this caller: what it did not answer is hidden.
        const hidden = this._isBound(lookupSources.find(entity))
          ? new Set(ids.filter((id) => !shown.includes(id)))
          : await this._hiddenOf(entity, shown);
        const gone = new Set<string>();
        for (const { ref } of group) {
          const id = scalar(ref['id']);
          if (hidden.has(id)) {
            this._hide(entity, ref);
            continue;
          }
          const lookup = lookups?.get(id);
          const isMarked = ref['_trashId'] !== undefined;
          Reflect.deleteProperty(ref, '_trashId');
          if (lookup !== undefined && !isMarked) {
            for (const key of LookupKeyItems) {
              if (lookup[key] !== undefined) {
                ref[key] = lookup[key];
              }
            }
            continue;
          }
          ref['name'] = `?${id}`;
          // Unreadable is not gone: only a source that answered without it is (logged above if not).
          if (isMarked || lookups !== undefined) {
            gone.add(id);
          }
        }
        if (gone.size > 0) {
          log.debug('related records are gone; they are named by their ids', {
            entity,
            ids: [...gone],
          });
        }
      }),
    );
  }

  /**
   * The ids of a local target entity that the caller's query filter (`read`) hides, asked per call
   * and never cached: one query of the ids only (`id in [...]` under the filter, in parts of
   * `RelationSettings.partSize`). Empty without a caller (jobs, tasks, the startup: the system),
   * without a filter or its answer, inside `queryFilters.without`, and for a `@Remote` target, whose
   * service answers its `lookupsOf` under its own rules. When the check cannot be made, every id is
   * hidden: going out never fails because of a relation, and never shows what it could not check.
   */
  private async _hiddenOf(entity: string, ids: readonly string[]): Promise<ReadonlySet<string>> {
    const target = registry.findByFqn(entity);
    if (ids.length === 0 || target === undefined || !this._isCaller()) {
      return new Set();
    }
    try {
      const filter = await target._filter('read');
      if (filter === undefined) {
        return new Set();
      }
      if (filter === 'none') {
        return new Set(ids);
      }
      const where: StoreWhere[] = [...target._baseWhere(target._iso()), ...filter];
      const col = target._collection();
      const visible = new Set<string>();
      for (const part of partsOf(ids)) {
        const found = await col.find({
          where: [...where, { path: 'id', op: 'in', values: part }],
          limit: part.length,
          isConsistent: true,
          select: ['id'],
        });
        for (const r of found) {
          visible.add(scalar(r.value['id']));
        }
      }
      return new Set(ids.filter((id) => !visible.has(id)));
    } catch (e) {
      log.warn(
        'the query filter of a relation cannot be checked; its records are named by their ids',
        e,
        {
          entity,
          ids: ids.length,
        },
      );
      return new Set(ids);
    }
  }

  /**
   * Turns a ref the caller may not see into `{ id, name: '?{id}' }`, as a gone one: no name, no
   * display field, no field the ref keeps of its target, nothing nested. A polymorphic ref keeps
   * its `entity`, which the parent holds.
   */
  private _hide(entity: string, ref: EntityDocument): void {
    const id = ref['id'];
    const isPolymorphic = ref['entity'] === entity;
    for (const key of Object.keys(ref)) {
      Reflect.deleteProperty(ref, key);
    }
    ref['id'] = id;
    if (isPolymorphic) {
      ref['entity'] = entity;
    }
    ref['name'] = `?${scalar(id)}`;
  }

  /**
   * The lookups of the ids of an entity, from the local lookup cache, then the shared lookup cache (when
   * `RelationSettings.sharedLookupCache` names one), else from its lookup source (the local repository
   * or its `@Remote`), in parts; an id either cache holds as "not found", or the source did not
   * answer, is left out and kept as "not found"; `undefined` when the source cannot be read (or
   * there is none), which is logged, never thrown: going out never fails because of a relation.
   */
  private async _lookupsOf(
    entity: string,
    ids: readonly string[],
    language: string,
    given?: LookupSource,
  ): Promise<Map<string, DisplayLookup> | undefined> {
    const source = given ?? lookupSources.find(entity);
    if (source === undefined) {
      log.warn('a relation has no lookup source; its records are named by their ids', { entity });
      return undefined;
    }
    // A connection named wrong is a developer error, never a source that cannot be read.
    const shared = sharedLookupCache.connection();
    try {
      // What a caller-bound remote answers holds for this caller only: no cache reads or keeps it.
      // The same inside an open transaction of the database, of this store or of the source's: what
      // it reads may roll back.
      const target = repositories.findByFqn(entity)?.storage.store;
      const iso =
        this._isBound(source) ||
        entityTransactions.isJoined(this._store()) ||
        (target !== undefined && entityTransactions.isJoined(recordStores.get(target)))
          ? undefined
          : this._sourceIso(source);
      const out = new Map<string, DisplayLookup>();
      let misses: string[] = [];
      for (const id of ids) {
        const cached = iso === undefined ? undefined : lookupCache.get(entity, iso, id, language);
        if (cached !== undefined) {
          out.set(id, cached);
        } else if (iso === undefined || !lookupCache.isMissing(entity, iso, id)) {
          misses.push(id);
        }
      }
      // The shared lookup cache, when one is named: what other pods and services read.
      const known =
        shared === undefined || iso === undefined
          ? new Map<string, SharedLookups>()
          : await sharedLookupCache.read(
              shared,
              entity,
              iso,
              misses.filter((id) => !lookupCache.isClearing(entity, iso, id)),
            );
      if (known.size > 0 && iso !== undefined) {
        misses = misses.filter((id) => {
          const kept = known.get(id);
          if (kept !== undefined && sharedLookupCache.isMissing(kept)) {
            lookupCache.setMissing(entity, iso, id);
            return false;
          }
          const lookup = kept?.[language];
          if (lookup === undefined) {
            return true;
          }
          out.set(id, lookup);
          lookupCache.set(entity, iso, language, lookup);
          return false;
        });
      }
      if (misses.length > 0) {
        const read = await source.lookupsOf(misses);
        for (const lookup of read) {
          out.set(lookup.id, lookup);
          if (iso !== undefined) {
            lookupCache.set(entity, iso, language, lookup);
          }
        }
        // What the source did not answer is gone: "not found" is kept too (`cas.1.1`, entity-26),
        // so a view naming a removed record does not read the source each time.
        const missing = misses.filter((id) => !out.has(id));
        if (iso !== undefined) {
          for (const id of missing) {
            lookupCache.setMissing(entity, iso, id);
          }
        }
        if (shared !== undefined && iso !== undefined) {
          await sharedLookupCache.write(shared, entity, iso, language, read, known);
          await sharedLookupCache.writeMissing(shared, entity, iso, missing);
        }
      }
      return out;
    } catch (e) {
      log.warn('a relation source cannot be read; its records are named by their ids', e, {
        entity,
        ids: ids.length,
      });
      return undefined;
    }
  }

  /** Whether a source answers by the caller (`RemoteOptions.isCallerBound`), and there is one. */
  private _isBound(source: LookupSource | undefined): boolean {
    return source?.isCallerBound === true && this._isCaller();
  }

  /**
   * The caller's isolation values of a lookup source, as the key of the local lookup cache;
   * `undefined` when its isolation is unknown (a remote given by FQN only).
   */
  private _sourceIso(source: LookupSource): string | undefined {
    if (source.isolation === undefined) {
      return undefined;
    }
    const values = source.isolation.map((name) => {
      const value = entityContext.isolation(name);
      if (value === undefined || !this._isIsolationValue(value)) {
        throw new IsolationMissingError({ entity: source.entity, isolation: name });
      }
      return value;
    });
    return entityNames.isolationKey(values);
  }

  /** One view with its refs filled; see `views`. */
  async viewOf(doc: T): Promise<EntityDocument> {
    const [view] = await this.views([doc]);
    return view ?? this.view(doc);
  }

  /**
   * The lookup for combos and auto-suggest: `{ id, name }` (`BaseLookup`), with `icon`, `color`,
   * `bgColor` and `url` for an entity on `DisplayLookup` (`definition.lookup.isDisplay`), each key
   * from its field or function; texts in the caller's language; the name falls back to the id, the
   * other keys are left out when empty.
   */
  lookup(doc: T): DisplayLookup {
    const id = String(doc['id']);
    const { fields, computed } = this.definition.lookup;
    const lookup: DisplayLookup = { id, name: id };
    for (const key of LookupKeyItems) {
      const compute = computed[key];
      const field = fields[key];
      const value =
        compute !== undefined
          ? compute.compute(this._lookupSource(doc))
          : field === undefined
            ? undefined
            : this._text(doc[field]);
      if (value !== undefined && value !== '') {
        lookup[key] = value;
      }
    }
    return lookup;
  }

  /** The record as other entities embed it: `{ id }` and the fields of its ref. */
  ref(doc: T): EntityDocument {
    return this._pick(doc, entityMeta.ref(this.cls));
  }

  /**
   * The lookups of the ids, in their order; missing ones are left out. Without the query filter: the
   * lookups that views and reports show of their relations (the local lookup source). A caller's ids
   * (`POST .../lookups`) are read with `getMany`, which has the filter.
   * Read from the store by their keys, in parts of `RelationSettings.partSize`, never from the
   * record cache: this is what the lookup caches ask for the ids they miss, and they keep the
   * answer (entity-604). So never by a query either: an index that is behind (Couchbase, a
   * secondary index of DynamoDB) answers a record written a moment ago as missing or with its old
   * name, and the caches would hold that for minutes (entity-t1100).
   */
  async lookups(ids: readonly (string | number)[]): Promise<DisplayLookup[]> {
    const keys = ids.map(String);
    const wanted = [...new Set(keys.filter((id) => this._isId(id)))];
    if (wanted.length === 0) {
      return [];
    }
    const iso = this._iso();
    const select = this.lookupSelect();
    const col = this._collection();
    const parts = await Promise.all(
      partsOf(wanted).map(async (part) => {
        const records = await col.getMany(part.map((id) => this._docKey(iso, id)));
        const live = records.filter((r) => r !== undefined && r.value['_trashId'] === undefined);
        return this._readFound(live as StoreRecord[], select, true);
      }),
    );
    const found = new Map(parts.flat().map((d) => [String(d['id']), d]));
    return keys.flatMap((id) => {
      const doc = found.get(id);
      return doc === undefined ? [] : [this.lookup(doc)];
    });
  }

  /**
   * The refs of the ids, in their order (`{ id }` and the fields of the entity's ref);
   * missing ones are left out. What `POST .../refs` answers to the services that embed them.
   */
  async refs(ids: readonly (string | number)[]): Promise<EntityDocument[]> {
    return (await this._getMany(ids)).flatMap((d) => (d === undefined ? [] : [this.ref(d)]));
  }

  /**
   * The refs of the records whose code field (`@Unique({ isCode: true })`) has the codes, in
   * their order, each with its code under the code field's name, so a caller can tell which code
   * named which record; missing ones are left out, and an entity without a code field answers
   * `[]`. What `POST .../refs/find` answers to the services that embed the entity and were
   * sent codes.
   */
  async refsByCode(codes: readonly string[]): Promise<EntityDocument[]> {
    const code = this.definition.code;
    if (code === undefined) {
      return [];
    }
    const docs = await Promise.all([...new Set(codes)].map((c) => this.findBy(code, c)));
    return docs.flatMap((d) => (d === undefined ? [] : [{ ...this.ref(d), [code]: d[code] }]));
  }

  /**
   * The search document of a record (`docs/search.md`): its key, revision and levels, and its
   * own fields but the private ones (`@Encrypted`, and `@Pii` without `@Search`; I18n texts in
   * every language) with relations as search lookups, `{ id, name, code? }`
   * read from their targets in the record's isolation: the ids of every relation field are
   * collected per target and each target is read once, all targets at the same time (4.5).
   */
  async searchDocument(doc: T): Promise<EntitySearchDocument> {
    const def = this.definition;
    const isolation = this._isolationOf(this._isoOf(doc));
    const data: EntityDocument = {};
    // An @Encrypted or @Secret field, and a @Pii one that is not a @Search field, never reach the
    // engine; nor do the @Pii and @Secret fields of the DTOs inside a field, at any depth.
    const kept = encryptedFields.privateOf(this.cls, def);
    const specs = new Map(fieldsOf(this.cls).map((f) => [f.name, f]));
    for (const [key, value] of Object.entries(doc)) {
      if (!key.startsWith('_') && !def.isolation.includes(key) && !kept.has(key)) {
        const spec = specs.get(key);
        data[key] = spec === undefined ? value : searchCopy.ofNode(value, spec.node);
      }
    }
    const fields: [EntityField, Repo][] = [];
    const byTarget = new Map<Repo, Set<string>>();
    for (const field of def.fields.values()) {
      const relation = field.relation;
      const target = relation === undefined ? undefined : registry.find(relation.target);
      const value = fieldPath.get(data, field.name);
      if (value === undefined || value === null) {
        continue;
      }
      if (target === undefined) {
        if (relation !== undefined) {
          // A remote target (another service owns it): its embedded ref keeps what the record
          // stored, so the @Pii and @Secret fields of the target's class are left out here.
          const strip = (ref: unknown): unknown => searchCopy.ofClass(ref, relation.target);
          fieldPath.set(data, field.name, Array.isArray(value) ? value.map(strip) : strip(value));
        }
        continue;
      }
      fields.push([field, target]);
      const ids = byTarget.get(target) ?? new Set<string>();
      for (const ref of Array.isArray(value) ? (value as unknown[]) : [value]) {
        if (isObject(ref)) {
          ids.add(scalar(ref['id']));
        }
      }
      byTarget.set(target, ids);
    }
    const found = new Map(
      await Promise.all(
        [...byTarget].map(async ([target, ids]) => {
          const iso = target.definition.isolation.map((n) => isolation[n] ?? '');
          return [target, await target._fetch(iso, [...ids])] as const;
        }),
      ),
    );
    for (const [field, target] of fields) {
      const toLookup = (ref: unknown): unknown => {
        if (!isObject(ref)) {
          return ref;
        }
        const id = scalar(ref['id']);
        const record = found.get(target)?.get(id);
        if (record === undefined) {
          return { id: ref['id'] };
        }
        const lookup = target._searchLookupOf(record, id);
        // A name read from a private field of the target (`@Pii` that it does not search itself,
        // `@Secret`, `@Encrypted`) stays with the target: the document carries the id instead.
        const nameField = target.definition.lookup.fields.name;
        return nameField !== undefined &&
          target.definition.lookup.computed.name === undefined &&
          encryptedFields.privateOf(target.cls, target.definition).has(nameField)
          ? { ...lookup, name: id }
          : lookup;
      };
      const value = fieldPath.get(data, field.name);
      fieldPath.set(data, field.name, Array.isArray(value) ? value.map(toLookup) : toLookup(value));
    }
    return {
      entity: def.fqn,
      id: scalar(doc['id']),
      ...(def.isolation.length === 0 ? {} : { isolation }),
      revision: doc['_revision'] as number,
      high: def.search.high,
      middle: def.search.middle,
      data,
    };
  }

  /**
   * The search lookup of a live record: `{ id, name, code? }`, `name` as stored (an I18n text keeps
   * every language); `undefined` when there is none.
   */
  async searchLookup(
    isolation: EntityIsolation,
    id: string,
  ): Promise<{ id: string; name: unknown; code?: string } | undefined> {
    const iso = this._isoIn(isolation);
    const doc = iso === undefined ? undefined : await this._load(iso, id);
    return doc === undefined ? undefined : this._searchLookupOf(doc, id);
  }

  /** The search lookup of a record; see `searchLookup`. */
  private _searchLookupOf(
    values: EntityDocument,
    id: string,
  ): { id: string; name: unknown; code?: string } {
    const { fields, computed } = this.definition.lookup;
    const compute = computed.name;
    // The fields of the lookup and the code field of the definition only: a field that merely has
    // such a name may be private (`@Encrypted`), which the definition refuses only for these.
    const field = fields.name;
    // A computed name reads no private field of the record: the document leaves the service.
    const name =
      compute !== undefined
        ? compute.compute(
            this._lookupSource(values, encryptedFields.privateOf(this.cls, this.definition)),
          )
        : field === undefined
          ? id
          : values[field];
    const codeField = this.definition.code;
    const code = codeField === undefined ? undefined : values[codeField];
    return { id, name: name ?? id, ...(typeof code === 'string' ? { code } : {}) };
  }

  /**
   * Sends the search document of every live record of the entity again, in every isolation, to the
   * hooks that take documents (a new index, changed levels); returns how many.
   * @throws {DeveloperError} `leyyo.entity.not-searched` for an entity without `@Search` fields.
   */
  async reindex(options: BulkOptions = {}): Promise<number> {
    const { high, middle } = this.definition.search;
    if (high.length === 0 && middle.length === 0) {
      throw new DeveloperError(
        'leyyo.entity.not-searched',
        `${this.definition.fqn} has no @Search fields`,
        {
          entity: this.definition.fqn,
          hint: 'reindex sends the search documents of the records, which only fields marked @Search make up.',
          fix: "Mark the searched fields with @Search('high') or @Search('middle'), or skip reindex for this entity.",
        },
      );
    }
    const live: StoreWhere[] = [
      { path: '_revision', op: 'not-undefined' },
      { path: '_trashId', op: 'undefined' },
    ];
    return this._page(live, options, async (r) => {
      await entities.$leyyo.upserted(await this.searchDocument(this._upgrade(r.value)));
      return 'done';
    });
  }

  /**
   * The identity of a record: `{ entity, id }`, `entity` its FQN, plus `isolation` only for an
   * isolated entity. This is how a record is named across services.
   */
  identity(doc: T): RecordIdentity {
    const def = this.definition;
    const identity: RecordIdentity = { entity: def.fqn, id: scalar(doc['id']) };
    if (def.isolation.length > 0) {
      identity.isolation = this._isolationOf(this._isoOf(doc));
    }
    return identity;
  }

  /**
   * `<name>:<isolation values>:<id>`: a derived key of the record for event keys and logs, never
   * stored and never its identity (`identity`).
   */
  urn(doc: T): string {
    const iso = this.definition.isolation.map((n) => scalar(doc[n]));
    return [this.name, ...iso, String(doc['id'])].join(':');
  }

  // endregion
  // region hooks

  /**
   * Runs before an insert, after derived fields and before the observers' `beforeInsert`; may
   * change the record or throw to refuse it (`RecordHooks`). A check of fields adds an error per
   * wrong field to `ctx.issues` instead of throwing: the repository throws them as one
   * `ValidationError` (422) with the errors of the input pipeline, before the store is touched.
   * The fields the input pipeline refused are left out of `doc` (`ctx.issues.has('$.total')`
   * tells them), so the hook never sees a value of a wrong type.
   */
  protected beforeInsert?(doc: T, ctx: RecordWriteHookContext): void | Promise<void>;

  /** Runs after an insert was committed; an error is logged and never fails the insert. */
  protected afterInsert?(doc: T, ctx: RecordHookContext): void | Promise<void>;

  /**
   * Runs before an update or replace, after derived fields; may change `next` or throw. Field
   * errors go to `ctx.issues`, as in `beforeInsert`; a field the input pipeline refused keeps its
   * current value in `next`.
   */
  protected beforeUpdate?(next: T, current: T, ctx: RecordWriteHookContext): void | Promise<void>;

  /**
   * Runs after an update or replace was committed; not when it changed no stored value. An error
   * is logged and never fails the update.
   */
  protected afterUpdate?(next: T, current: T, ctx: RecordHookContext): void | Promise<void>;

  /** Runs in the transaction of a trash, with a copy of the live record; may throw to refuse it. */
  protected beforeTrash?(doc: T, ctx: RecordBeforeHookContext): void | Promise<void>;

  /** Runs after a record was moved to the trash, with the record as trashed. */
  protected afterTrash?(doc: T, ctx: RecordHookContext): void | Promise<void>;

  /** Runs in the transaction of a remove, with a copy of the record; may throw to refuse it. */
  protected beforeRemove?(doc: T, ctx: RecordBeforeHookContext): void | Promise<void>;

  /** Runs after a record was deleted for good, with the record as it was. */
  protected afterRemove?(doc: T, ctx: RecordHookContext): void | Promise<void>;

  /**
   * The actions the state of the record allows, out of `allowed` (the leyyo rule `pag.4.3`): it
   * only narrows, an action it adds is dropped. `_actions` of an answer follows it, and every
   * `update` and `replace` (a job's too: the state rule is the record's, not the caller's) and the
   * `trash` and `remove` of a call refuse an action it leaves out with `RecordActionDeniedError`
   * (403); the trash purges and cascades of the workers do not ask it:
   *
   * ```ts
   * protected override actionsOf(doc: Invoice, allowed: readonly string[]): readonly string[] {
   *   return doc.status === 'approved' ? allowed.filter((a) => a !== 'update') : allowed;
   * }
   * ```
   */
  protected actionsOf?(doc: T, allowed: readonly string[]): readonly string[];

  // endregion
  // region internals

  /**
   * The hooks of a write: the repository's own methods first, then the `@EntityObserver` classes
   * of its entity, found and made at the first write.
   */
  private _hooks(): readonly RecordHooks<T>[] {
    this._hookList ??= [
      this as unknown as RecordHooks<T>,
      ...(entityObservers.of(this.cls, this) as readonly RecordHooks<T>[]),
    ];
    return this._hookList;
  }

  /** Whether a hook of the name is there, so a write copies the record only for one. */
  private _hasHook(name: keyof RecordHooks<T>): boolean {
    return this._hooks().some((h) => typeof h[name] === 'function');
  }

  /** Runs a `before*` hook of every source, in order; the first error stops the write. */
  private async _before(call: (h: RecordHooks<T>) => void | Promise<void>): Promise<void> {
    for (const h of this._hooks()) {
      await call(h);
    }
  }

  /**
   * Runs an `after*` hook of every source, in order, once the write is committed; an error is
   * logged, never thrown: the write stays, and the next hook still runs.
   */
  private async _after(
    hook: keyof RecordHooks<T>,
    id: string | number,
    call: (h: RecordHooks<T>) => void | Promise<void>,
  ): Promise<void> {
    // Inside a transaction of the call the write is not committed yet: after its commit.
    await entityTransactions.afterCommit(this._store(), {
      kind: 'hook',
      run: () => this._afterNow(hook, id, call),
    });
  }

  /** Runs an `after*` hook of every source now; see `_after`. */
  private async _afterNow(
    hook: keyof RecordHooks<T>,
    id: string | number,
    call: (h: RecordHooks<T>) => void | Promise<void>,
  ): Promise<void> {
    for (const h of this._hooks()) {
      try {
        await call(h);
      } catch (e) {
        log.error('an after hook of a record failed; the write stays', e, {
          entity: this.definition.fqn,
          id: String(id),
          hook,
          by: h === (this as unknown) ? 'repository' : (h.constructor as AnyClass).name,
        });
      }
    }
  }

  /** The context of a `before*` hook, with the work it adds to the write's transaction. */
  private _beforeContext(
    isSystem: boolean,
    trashId?: string,
  ): [RecordBeforeHookContext, ((tx: StoreTransaction) => Promise<void>)[]] {
    const works: ((tx: StoreTransaction) => Promise<void>)[] = [];
    const ctx: RecordBeforeHookContext = {
      ...this._afterContext(isSystem, trashId),
      alongside: (work) => {
        works.push(work);
      },
      // Rendered now; written with the record, in its transaction.
      notify: async (recipients, notification) => {
        const events = this._notificationEvents(recipients, notification);
        await this._needOutbox(events[0]?.topic);
        const col = this._outboxCollection();
        works.push(async (tx) => {
          for (const event of events) {
            await tx.insert(col, this._eventKey([], event.id), event as unknown as EntityDocument);
          }
        });
      },
    };
    return [ctx, works];
  }

  /** The context of an `after*` hook. */
  private _afterContext(isSystem: boolean, trashId?: string): RecordHookContext {
    return {
      entity: this.definition.fqn,
      isSystem,
      ...(trashId === undefined ? {} : { trashId }),
      // After the commit: written on their own.
      notify: async (recipients, notification) => {
        const events = this._notificationEvents(recipients, notification);
        await this._needOutbox(events[0]?.topic);
        const col = this._outboxCollection();
        for (const event of events) {
          await col.insert(this._eventKey([], event.id), event as unknown as EntityDocument);
        }
      },
    };
  }

  /** The outbox events of a notification of a hook (`notifier.eventsOf`). */
  private _notificationEvents(
    recipients: NotificationRecipient | readonly NotificationRecipient[],
    notification: EntityNotification,
  ): OutboxEvent[] {
    const list: readonly NotificationRecipient[] = Array.isArray(recipients)
      ? recipients
      : [recipients as NotificationRecipient];
    return notifier.eventsOf(this.definition.fqn, list, notification);
  }

  /** The caller's `alongside` and the work the hooks added, as one; `undefined` for none. */
  private _joined(
    given: ((tx: StoreTransaction) => Promise<void>) | undefined,
    works: readonly ((tx: StoreTransaction) => Promise<void>)[],
  ): ((tx: StoreTransaction) => Promise<void>) | undefined {
    if (works.length === 0) {
      return given;
    }
    return async (tx) => {
      await given?.(tx);
      await this._runWorks(tx, works);
    };
  }

  /** Runs the work the hooks added, in the transaction of the write. */
  private async _runWorks(
    tx: StoreTransaction,
    works: readonly ((tx: StoreTransaction) => Promise<void>)[],
  ): Promise<void> {
    for (const work of works) {
      await work(tx);
    }
  }

  /** The relations and enums of the entity, each with the ref shape below it. */
  private _ownShape(): RefShape {
    const shape: Record<string, RefFieldNode> = {};
    for (const f of this.definition.fields.values()) {
      if (f.relation !== undefined) {
        const { target, mode, isMany } = f.relation;
        shape[f.name] = {
          kind: 'relation',
          target,
          mode,
          isMany,
          shape: entityMeta.ref(target),
        };
      } else if (f.enum !== undefined) {
        const { mode, isMany, keys } = f.enum;
        shape[f.name] = { kind: 'enum', mode, isMany, keys, shape: {} };
      }
    }
    return shape;
  }

  /** Every relation and enum ref under `holder` along the shape, nested ones included. */
  private _collect(
    holder: EntityDocument,
    shape: RefShape,
    slots: Slot[],
    enums: EnumSlot[],
  ): void {
    for (const [name, node] of Object.entries(shape)) {
      const value = fieldPath.get(holder, name);
      const items = Array.isArray(value) ? (value as unknown[]) : [value];
      for (const item of items) {
        if (!isObject(item) || item['id'] === undefined) {
          continue;
        }
        if (node.kind === 'enum') {
          if (node.keys !== undefined) {
            enums.push({ keys: node.keys, ref: item });
          }
          continue;
        }
        if (node.target !== undefined) {
          slots.push({ entity: entityMeta.of(node.target).fqn, ref: item });
        }
        this._collect(item, node.shape, slots, enums);
      }
    }
  }

  /**
   * Fails a delete when the caller read another revision of the record (`DeleteOptions.revision`).
   * @throws {RevisionConflictError} When `expected` is given and is not the record's revision.
   */
  /**
   * The `revision` param of a `RevisionConflictError`: the record's current revision, so a client
   * knows what it lost to without reading the record again (entity-776); none when it is gone.
   */
  private _revisionParam(revision: unknown): { revision?: number } {
    return typeof revision === 'number' ? { revision } : {};
  }

  private _checkRevision(id: string, expected: number | undefined, record: EntityDocument): void {
    if (expected !== undefined && expected !== record['_revision']) {
      throw new RevisionConflictError({
        entity: this.definition.fqn,
        id,
        ...this._revisionParam(record['_revision']),
      });
    }
  }

  /**
   * Marks a live record deleted in a transaction of its own; `isFirst` for the record of the call
   * (a cascaded record carries its source's trash id and is the system's write). Returns false when there is no live record, or the
   * query filter's answer (`filter`, a caller's trash) hides it. Only a caller's delete has a `call`:
   * a cascade and the purge are refused for nothing.
   */
  private async _trashIn(
    iso: readonly string[],
    id: string,
    trashId: string,
    isFirst: boolean,
    filter?: QueryFilterAnswer,
    call: DeleteCall = {},
  ): Promise<boolean> {
    const col = this._collection();
    const now = new Date().toISOString();
    const user = this._user();
    let found: HookedWrite | undefined;
    await this._transaction(async (tx) => {
      const read = await tx.get(col, this._docKey(iso, id));
      if (read === undefined || read.value['_trashId'] !== undefined) {
        return;
      }
      const current = this._live(read.value) as EntityDocument;
      if (this._readable(filter, current as T) === undefined) {
        return;
      }
      if (call.action !== undefined) {
        this._checkState(call.action, current as T);
      }
      this._checkRevision(id, call.expected, current);
      this._checkRevision(id, call.asked, current);
      this._checkRestriction(id, call.restriction);
      // A cascaded record (not the first) is trashed by the system.
      const [ctx, works] = this._beforeContext(!isFirst, trashId);
      if (this._hasHook('beforeTrash')) {
        const copy = structuredClone(current) as T;
        await this._before((h) => h.beforeTrash?.(copy, ctx));
      }
      const revision = (current['_revision'] as number) + 1;
      const uniques = this._uniques(current, iso);
      const next: EntityDocument = {
        ...current,
        _trashId: trashId,
        updatedAt: now,
        updatedBy: user,
        _revision: revision,
      };
      this._writeParts(next);
      await tx.replace(col, read, this._sealed(next));
      await this._removeKeys(tx, uniques);
      const emit = this._emitter(tx, iso, revision);
      await emit(this._lifecycle('record-trashed', iso, next, { trashId, isSystem: !isFirst }));
      await emit(this._lookupEvent(iso, { ...current, _revision: revision }));
      await this._runWorks(tx, works);
      found = { revision, uniques, record: next, isSystem: !isFirst };
    });
    const done: HookedWrite | undefined = found;
    if (done === undefined) {
      return false;
    }
    await this._invalidate(iso, id, done.revision, done.uniques);
    const afterCtx = this._afterContext(done.isSystem, trashId);
    await this._after('afterTrash', id, (h) => h.afterTrash?.(done.record as T, afterCtx));
    return true;
  }

  /**
   * Deletes a record for good, trashed or not, or only while it is in the trash `trashId`; returns
   * false when there is none, or the query filter's answer (`filter`, a caller's remove) hides it.
   * `isSystem` for the trash purge and a cascade, which have no `call` and are refused for nothing;
   * they leave a held record (`recordHolds`) and get false.
   */
  private async _removeIn(
    iso: readonly string[],
    id: string,
    trashId: string | undefined,
    isSystem: boolean,
    filter?: QueryFilterAnswer,
    call: DeleteCall = {},
  ): Promise<boolean> {
    const col = this._collection();
    let found: HookedWrite | undefined;
    let inTrash: string | undefined;
    await this._transaction(async (tx) => {
      const read = await tx.get(col, this._docKey(iso, id));
      if (read === undefined || (trashId !== undefined && read.value['_trashId'] !== trashId)) {
        return;
      }
      const live = this._upgrade(read.value);
      if (this._readable(filter, live) === undefined) {
        return;
      }
      if (call.action !== undefined) {
        this._checkState(call.action, live);
      }
      this._checkRevision(id, call.expected, read.value);
      this._checkRevision(id, call.asked, read.value);
      this._checkRestriction(id, call.restriction);
      if (this._isHeld(iso, id)) {
        if (isSystem) {
          return;
        }
        throw new RecordHeldError({ entity: this.definition.fqn, id });
      }
      const stored = read.value['_trashId'];
      inTrash = typeof stored === 'string' ? stored : undefined;
      const [ctx, works] = this._beforeContext(isSystem, inTrash);
      if (this._hasHook('beforeRemove')) {
        const copy = structuredClone(live);
        await this._before((h) => h.beforeRemove?.(copy, ctx));
      }
      const revision = (read.value['_revision'] as number) + 1;
      const uniques = read.value['_trashId'] === undefined ? this._uniques(read.value, iso) : [];
      await this._removeKeys(tx, uniques);
      await tx.remove(col, read);
      const emit = this._emitter(tx, iso, revision);
      await emit(
        this._lifecycle(
          'record-removed',
          iso,
          { ...read.value, _revision: revision },
          { isSystem, isStored: true, isErasure: call.isErasure === true },
        ),
      );
      // A record that was in the trash has no lookup any more.
      if (read.value['_trashId'] === undefined) {
        await emit(this._lookupEvent(iso, { ...read.value, _revision: revision }));
      }
      // Its files go with it; a trashed record kept them until now.
      await emit(
        this._filesEvent(
          iso,
          { ...read.value, _revision: revision },
          entityFiles.releaseAllOf(this.definition),
        ),
      );
      await this._runWorks(tx, works);
      found = { revision, uniques, record: live, isSystem };
    });
    const done: HookedWrite | undefined = found;
    if (done === undefined) {
      return false;
    }
    await this._invalidate(iso, id, done.revision, done.uniques);
    const afterCtx = this._afterContext(isSystem, inTrash);
    await this._after('afterRemove', id, (h) => h.afterRemove?.(done.record as T, afterCtx));
    return true;
  }

  /** Whether a record is held back from a permanent delete (`recordHolds`). */
  private _isHeld(iso: readonly string[], id: string): boolean {
    return recordHolds.isHeld(
      this.definition.fqn,
      id,
      Object.fromEntries(this.definition.isolation.map((n, i) => [n, iso[i] ?? ''])),
    );
  }

  /** Whether a hold is on some record of this entity: a bulk removal then pages past them. */
  private _hasHolds(): boolean {
    return recordHolds.list(this.definition.fqn).length > 0;
  }

  /**
   * A cascaded permanent delete of one owner. A held one is marked deleted instead (an owner that
   * cascades always has soft delete), so the purge takes it once it is released.
   */
  private async _cascadeRemove(r: StoreRecord): Promise<BulkStep> {
    const iso = this._isoOf(r.value);
    const id = scalar(r.value['id']);
    if (await this._removeIn(iso, id, undefined, true)) {
      return 'done';
    }
    if (!this._isHeld(iso, id) || r.value['_trashId'] !== undefined) {
      return 'skip';
    }
    return (await this._trashIn(iso, id, randomUUID(), false)) ? 'done' : 'skip';
  }

  private _exchangeFields(): EntityField[] {
    return [...this.definition.fields.values()].filter((f) => f.exchange !== undefined);
  }

  /** The records with an exchange amount that lacks a currency: one condition list per lookup. */
  private _exchangeMissing(): StoreWhere[][] {
    const fields = this._exchangeFields();
    if (fields.length === 0) {
      return [];
    }
    const { currencies } = entityContext.exchange();
    return fields.flatMap((f) =>
      currencies.map((c): StoreWhere[] => [
        { path: `${f.name}.amount`, op: 'not-undefined' },
        { path: `${f.name}.values.${c}`, op: 'undefined' },
      ]),
    );
  }

  /** Fills the missing currencies of one record's exchange amounts, under its CAS. */
  private async _fillOne(r: StoreRecord): Promise<BulkStep> {
    const { currencies } = entityContext.exchange();
    const next: EntityDocument = { ...r.value };
    let isChanged = false;
    for (const field of this._exchangeFields()) {
      const stored = next[field.name] as StoredExchange | undefined;
      const missing = currencies.filter((c) => stored?.values[c] === undefined);
      if (stored === undefined || missing.length === 0) {
        continue;
      }
      try {
        const values = await this._exchangeValues(
          stored.currency.id,
          stored.amount,
          stored.rateAt,
          missing,
        );
        next[field.name] = { ...stored, values: { ...stored.values, ...values } };
        isChanged = true;
      } catch (e) {
        if (!(e instanceof ExchangeRateMissingError)) {
          throw e;
        }
        log.warn('an exchange amount stays without some currencies: no rates', {
          entity: this.definition.fqn,
          id: scalar(r.value['id']),
          day: stored.rateAt,
          currencies: missing,
        });
      }
    }
    if (!isChanged) {
      return 'skip';
    }
    const revision = (r.value['_revision'] as number) + 1;
    next['_revision'] = revision;
    const iso = this._isoOf(r.value);
    // A field that cannot be opened stays as it is and out of the event.
    const [clear, before] = this._openedAll((open) => [open(next), open(r.value)] as const);
    const updated = this._lifecycle('record-updated', iso, clear, { before, isSystem: true });
    if (
      (await this._replaceWithEvents(r.key, r.value['_revision'], next, [updated], r.cas)) !==
      'done'
    ) {
      return 'retry';
    }
    await this._invalidate(iso, scalar(r.value['id']), revision, []);
    return 'done';
  }

  /**
   * Brings one record's encrypted fields to the protection of a write (`encryptStored`), under its
   * CAS: clear values protected, older payloads bound to the record id, missing blind indexes added.
   */
  private async _encryptOne(r: StoreRecord): Promise<BulkStep> {
    const col = this._collection();
    const iso = this._isoOf(r.value);
    const id = scalar(r.value['id']);
    let revision: number | undefined;
    let unsure: readonly string[] = [];
    let unreadable: readonly string[] = [];
    try {
      await this._transaction(async (tx) => {
        revision = undefined;
        const read = await tx.get(col, r.key);
        if (read === undefined) {
          return;
        }
        const found = encryptedFields.reseal(this.definition, read.value);
        ({ unsure, unreadable } = found);
        if (found.sealed.length + found.rebound.length + found.indexed.length === 0) {
          return;
        }
        const next: EntityDocument = {
          ...found.doc,
          _revision: (read.value['_revision'] as number) + 1,
        };
        await tx.replace(col, read, next);
        const written = next['_revision'] as number;
        // The clear values did not change: the event names no field. A field that can't be
        // opened stays out of the event too.
        const unopened = [...found.unsure, ...found.unreadable];
        const clear = this._opened(
          Object.fromEntries(Object.entries(next).filter(([k]) => !unopened.includes(k))),
        );
        const emit = this._emitter(tx, iso, written);
        await emit(
          this._lifecycle('record-updated', iso, clear, { before: clear, isSystem: true }),
        );
        if (read.value['_trashId'] === undefined && this._isFed()) {
          await emit(this._event(ENTITY_TOPICS.recordWritten, iso, next, {}));
        }
        revision = written;
      });
    } catch (e) {
      if (e instanceof StoreChangedError) {
        return 'retry';
      }
      throw e;
    }
    if (unsure.length > 0) {
      // Never the value, nor the store key: it carries the isolation values.
      log.warn('an encrypted field keeps a value of the form of a payload it cannot open', {
        entity: this.definition.fqn,
        id,
        fields: unsure,
      });
    }
    if (unreadable.length > 0) {
      log.warn('an encrypted field keeps a payload whose key is gone or whose end passed', {
        entity: this.definition.fqn,
        id,
        fields: unreadable,
      });
    }
    if (revision === undefined) {
      return 'skip';
    }
    await this._invalidate(iso, id, revision, []);
    return 'done';
  }

  /** The records older than `schema`: an older `_schema`, or none (version 1). */
  private _outdated(schema: number): StoreWhere[][] {
    const records: StoreWhere = { path: '_revision', op: 'not-undefined' };
    return [
      [records, { path: '_schema', op: 'lt', values: [schema] }],
      [records, { path: '_schema', op: 'undefined' }],
    ];
  }

  private async _upgradeOne(r: StoreRecord, schema: number): Promise<BulkStep> {
    const col = this._collection();
    const iso = this._isoOf(r.value);
    const id = scalar(r.value['id']);
    let found: { readonly revision: number; readonly uniques: UniqueEntry[] } | undefined;
    try {
      await this._transaction(async (tx) => {
        const read = await tx.get(col, r.key);
        const version = (read?.value['_schema'] as number | undefined) ?? 1;
        if (read === undefined || version >= schema) {
          return;
        }
        const revision = (read.value['_revision'] as number) + 1;
        const next: EntityDocument = { ...this._live(read.value), _revision: revision };
        // A trashed record holds no unique keys.
        const isLive = read.value['_trashId'] === undefined;
        const before = isLive ? this._uniques(read.value, iso) : [];
        const after = isLive ? this._uniques(next, iso) : [];
        const removed = before.filter((b) => !after.some((a) => a.key === b.key));
        const added = after.filter((a) => !before.some((b) => b.key === a.key));
        await tx.replace(col, read, this._sealed(next));
        await this._removeKeys(tx, removed);
        for (const u of this._keyed(added)) {
          await this._claim(tx, col, u.key, { id }, u.field);
        }
        const emit = this._emitter(tx, iso, revision);
        await emit(
          this._lifecycle('record-updated', iso, next, {
            before: this._opened(read.value),
            isSystem: true,
          }),
        );
        if (isLive && this._isFed()) {
          await emit(this._event(ENTITY_TOPICS.recordWritten, iso, next, {}));
        }
        found = { revision, uniques: [...removed, ...added] };
      });
    } catch (e) {
      if (e instanceof UniqueConflictError) {
        log.warn('a record keeps its old schema: an upgraded unique value is taken', {
          entity: this.definition.fqn,
          id,
        });
        return 'skip';
      }
      if (e instanceof StoreChangedError) {
        return 'retry';
      }
      throw e;
    }
    if (found === undefined) {
      return 'skip';
    }
    await this._invalidate(iso, id, found.revision, found.uniques);
    return 'done';
  }

  /**
   * The conditions that reach a ref along `hops`: a hop through a list becomes an `any` of
   * the list, so the conditions of `inner` hold for one element. `inner` gets the path of a field
   * of the ref, from where its conditions are.
   */
  private _nest(
    hops: readonly PathHop[],
    inner: (at: (p: string) => string) => StoreWhere[],
  ): StoreWhere[] {
    const prefix: string[] = [];
    for (const [index, hop] of hops.entries()) {
      prefix.push(hop.field);
      if (hop.isMany) {
        return [{ any: prefix.join('.'), where: this._nest(hops.slice(index + 1), inner) }];
      }
    }
    const base = prefix.join('.');
    return inner((p) => (base === '' ? p : `${base}.${p}`));
  }

  /**
   * Changes every ref of the source along `hops` in an owner, the elements of lists on the way
   * included, and patches the owner's first field under its CAS; `skip` when nothing changed.
   */
  private _rewrite(
    r: StoreRecord,
    path: readonly PathHop[],
    sourceId: string,
    change: (ref: EntityDocument) => EntityDocument,
  ): Promise<BulkStep> {
    // The relation of a part (`@EntityPart`) is a dotted hop: one step per object on the way.
    const hops = path.flatMap((h): PathHop[] => {
      const segments = h.field.split('.');
      return segments.map((field, i) => ({ field, isMany: h.isMany && i === segments.length - 1 }));
    });
    const walk = (value: unknown, rest: readonly PathHop[]): unknown => {
      const [hop, ...tail] = rest;
      if (hop === undefined) {
        return isObject(value) && scalar(value['id']) === sourceId ? change(value) : value;
      }
      if (!isObject(value)) {
        return value;
      }
      const inner = value[hop.field];
      const next =
        hop.isMany && Array.isArray(inner)
          ? inner.map((item: unknown) => walk(item, tail))
          : hop.isMany
            ? inner
            : walk(inner, tail);
      return { ...value, [hop.field]: next };
    };
    const first = hops[0]?.field;
    if (first === undefined) {
      return Promise.resolve('skip');
    }
    const next = (walk(r.value, hops) as EntityDocument)[first];
    return JSON.stringify(next) === JSON.stringify(r.value[first])
      ? Promise.resolve('skip')
      : this._patchOwner(r, { [first]: next }, []);
  }

  /**
   * Runs a batch job whose condition the job itself makes false: reads a batch, handles each
   * record, and repeats until nothing matches. Records handled as `skip` are left out of later
   * batches; a batch that only meets concurrent writes is read again, a few times at most.
   * It has no offset: every batch is the first page of what still matches, so a record that
   * leaves the condition meanwhile (handled here, or written by another pod) moves none out of
   * reach.
   */
  private async _bulk(
    where: readonly StoreWhere[],
    options: BulkOptions,
    handle: (r: StoreRecord) => Promise<BulkStep>,
    unreadable?: unknown[],
  ): Promise<number> {
    const size = options.batchSize ?? 500;
    const skipped = new Set<string>();
    let count = 0;
    let stalls = 0;
    for (;;) {
      this._checkStop(options);
      // The records left aside still match; a batch reads past them, so they are bounded.
      if (skipped.size > BULK_SKIPPED_MAX) {
        throw new BulkStalledError({ entity: this.definition.fqn, skipped: skipped.size });
      }
      const records = (
        await this._collection().find({ where, limit: size + skipped.size, isConsistent: true })
      ).filter((r) => !skipped.has(r.key));
      if (records.length === 0) {
        return count;
      }
      let done = 0;
      for (const r of records) {
        this._checkStop(options);
        const step = await this._handled(r, handle, unreadable);
        if (step === 'done') {
          done++;
          if (options.progress !== undefined) {
            options.progress.count++;
          }
        } else if (step === 'skip') {
          skipped.add(r.key);
        }
      }
      count += done;
      stalls = done === 0 && records.some((r) => !skipped.has(r.key)) ? stalls + 1 : 0;
      if (stalls > 5) {
        // Never the store key: it carries the isolation values.
        throw new BulkStalledError({ entity: this.definition.fqn });
      }
      await this._pause(options);
    }
  }

  /**
   * Runs a batch job by paging through every match in a fixed order; for conditions it can't
   * close. The pages are read by keyset (after the isolation ids and the id of the last record
   * read), never by offset: a match that another pod or the job itself removes, trashes or moves
   * out of the condition while the job runs would pull the later ones forward, and an offset would
   * pass a page's worth of them unhandled (an owner left with an old ref, a value left unprotected,
   * a record missing in the search index). A record that joins behind the place read is not
   * handled by this run; its own write did the work.
   * With `options.progress` it starts after the place left there and keeps the place of every
   * record handled, so a run ended by its signal (a tick's deadline on an edge host) is continued
   * by the next one.
   * @throws {DeveloperError} `leyyo.entity.page.no-key` for a record without an isolation id or
   * an id, after which no page can be read.
   */
  private async _page(
    where: readonly StoreWhere[],
    options: BulkOptions,
    handle: (r: StoreRecord) => Promise<BulkStep>,
    unreadable?: unknown[],
  ): Promise<number> {
    const size = options.batchSize ?? 500;
    const orderBy: StoreOrder[] = [
      ...this.definition.isolation.map((n): StoreOrder => ({
        path: `${n}.id`,
        direction: 'asc',
      })),
      { path: 'id', direction: 'asc' },
    ];
    const { progress } = options;
    let count = 0;
    let after: StoreWhere | undefined = progress?.after;
    for (;;) {
      this._checkStop(options);
      const records = await this._collection().find({
        where: after === undefined ? where : [...where, after],
        orderBy,
        limit: size,
        isConsistent: true,
      });
      for (const r of records) {
        this._checkStop(options);
        if ((await this._retrying(r, options, handle, unreadable)) === 'done') {
          count++;
          if (progress !== undefined) {
            progress.count++;
          }
        }
        // A run ended by its signal goes on after this record (a record without a key keeps the
        // place before it, and fails the page below).
        const handled = progress === undefined ? undefined : listPageToken.after(orderBy, r.value);
        if (progress !== undefined && handled !== undefined) {
          progress.after = handled;
        }
      }
      const last = records.at(-1);
      if (last === undefined || records.length < size) {
        return count;
      }
      after = listPageToken.after(orderBy, last.value);
      if (after === undefined) {
        throw new DeveloperError(
          'leyyo.entity.page.no-key',
          `a stored record of ${this.definition.fqn} has no isolation id or id to page after`,
          {
            entity: this.definition.fqn,
            hint: 'A bulk job reads its pages after the isolation ids and the id of the last record read; a record written past the repository lacks one of them.',
            fix: 'Find the records of the collection without an id or an isolation id and repair or remove them, then run the job again.',
          },
        );
      }
      await this._pause(options);
    }
  }

  /**
   * Handles a record of a paged job; one written meanwhile (`retry`) is read again and handled
   * again, a few times at most, since a page is never read twice. A record gone meanwhile is
   * skipped.
   * @throws {BulkStalledError} When it changes under every try.
   */
  private async _retrying(
    r: StoreRecord,
    options: BulkOptions,
    handle: (r: StoreRecord) => Promise<BulkStep>,
    unreadable: unknown[] | undefined,
  ): Promise<BulkStep> {
    let record = r;
    for (let attempt = 0; attempt <= PAGE_RETRIES; attempt++) {
      const step = await this._handled(record, handle, unreadable);
      if (step !== 'retry') {
        return step;
      }
      this._checkStop(options);
      const read = await this._recordAt(record.key);
      if (read === undefined) {
        return 'skip';
      }
      record = read;
    }
    // Never the store key: it carries the isolation values.
    throw new BulkStalledError({ entity: this.definition.fqn });
  }

  /**
   * Runs a job that one event starts. Unlike a job that runs again (an upgrade, a purge), nothing
   * comes back to a record it leaves out, e.g. the child of a removed parent, so the job fails once
   * every other record is handled.
   * @throws {BulkUnreadableError} When a record could not be read.
   */
  private async _ofEvent(run: (unreadable: unknown[]) => Promise<number>): Promise<number> {
    const unreadable: unknown[] = [];
    const count = await run(unreadable);
    if (unreadable.length > 0) {
      throw BulkUnreadableError.from(unreadable[0], {
        entity: this.definition.fqn,
        count: unreadable.length,
      });
    }
    return count;
  }

  /**
   * Handles a record of a bulk job. A handling the store aborts (`StoreAbortedError`: a deadlock,
   * a serialization failure, an aborted transaction; nothing of it was kept) runs again on the
   * same record, a few times with a random wait (`RevisionSettings.conflictRetries`), as a write
   * of a caller does. After the last try the abort ends the job: what it did stays done, and its
   * place (`BulkOptions.progress`) stays before this record, so a later run handles it again.
   * A record that cannot be read is left out and logged, its error added to `unreadable`, which
   * the jobs of one event give (`_ofEvent`).
   */
  private _handled(
    r: StoreRecord,
    handle: (r: StoreRecord) => Promise<BulkStep>,
    unreadable: unknown[] | undefined,
  ): Promise<BulkStep> {
    return this._retried(
      undefined,
      true,
      'a record of a bulk job met an abort of the store; it is handled again',
      async () => {
        try {
          return await handle(r);
        } catch (e) {
          if (!this._isUnreadable(e)) {
            throw e;
          }
          // One record nobody can read never keeps a job from the others.
          log.error('a bulk job leaves out a record that cannot be read', {
            entity: this.definition.fqn,
            id: scalar(r.value['id']),
            error: e,
          });
          unreadable?.push(e);
          return 'skip';
        }
      },
    );
  }

  /**
   * Ends a bulk job between two records once its signal is aborted.
   * @throws {WorkerStoppedError} When it is.
   */
  private _checkStop(options: BulkOptions): void {
    if (options.signal?.aborted === true) {
      throw new WorkerStoppedError({ entity: this.definition.fqn });
    }
  }

  private async _pause(options: BulkOptions): Promise<void> {
    if ((options.pauseMs ?? 0) > 0) {
      await new Promise((resolve) => setTimeout(resolve, options.pauseMs));
    }
  }

  /**
   * Writes the fields of a job into an owner, raising its revision, in a transaction of its own
   * with its `{entity}.record-updated` (a system change) and, for a fed owner, its
   * `entity.record-written` (`_replaceWithEvents`); `retry` when it changed meanwhile, `skip` when it
   * is gone.
   */
  private async _patchOwner(
    r: StoreRecord,
    set: Readonly<Record<string, unknown>>,
    unset: readonly string[],
  ): Promise<BulkStep> {
    const revision = (r.value['_revision'] as number) + 1;
    const next: EntityDocument = { ...r.value, ...set, _revision: revision };
    unset.forEach((n) => Reflect.deleteProperty(next, n));
    const iso = this._isoOf(r.value);
    // A field that cannot be opened stays as it is and out of the event.
    const [clear, before] = this._openedAll((open) => [open(next), open(r.value)] as const);
    const updated = this._lifecycle('record-updated', iso, clear, { before, isSystem: true });
    const written = await this._replaceWithEvents(
      r.key,
      r.value['_revision'],
      next,
      [updated],
      r.cas,
    );
    if (written !== 'done') {
      return written === 'changed' ? 'retry' : 'skip';
    }
    await this._invalidate(iso, scalar(r.value['id']), revision, []);
    return 'done';
  }

  /**
   * Replaces a record that was read with `next` (its revision raised, as stored) in a transaction
   * of its own, with `events` (its lifecycle event) and, when the record is live and its entity
   * fed (search, `recordFeeds`), `entity.record-written`, so the feeds follow the write: one event
   * per changed record. `changed` when the record's revision moved meanwhile, `missing` when it is
   * gone. A write without any event (nothing reads its lifecycle event, no feed) and outside a
   * transaction of the call is one replace under `cas`, the CAS the record was read with, when
   * the store gave one.
   */
  private async _replaceWithEvents(
    key: string,
    revision: unknown,
    next: EntityDocument,
    events: readonly (OutboxDraft | undefined)[],
    cas?: string,
  ): Promise<FedWrite> {
    const col = this._collection();
    const iso = this._isoOf(next);
    const isFed = this._isFed();
    let result = 'done' as FedWrite;
    if (cas !== undefined && !(isFed && next['_trashId'] === undefined) && this._isAlone(events)) {
      // The record is the whole write: one replace under the CAS it was read with.
      try {
        await col.replace(key, next, { cas });
      } catch (e) {
        if (e instanceof StoreChangedError) {
          return 'changed';
        }
        if (e instanceof StoreMissingError) {
          return 'missing';
        }
        throw e;
      }
      return 'done';
    }
    try {
      await this._transaction(async (tx) => {
        result = 'done';
        const read = await tx.get(col, key);
        if (read === undefined) {
          result = 'missing';
          return;
        }
        if (read.value['_revision'] !== revision) {
          result = 'changed';
          return;
        }
        await tx.replace(col, read, next);
        const emit = this._emitter(tx, iso, next['_revision'] as number);
        for (const e of events) {
          await emit(e);
        }
        if (isFed && next['_trashId'] === undefined) {
          await emit(this._event(ENTITY_TOPICS.recordWritten, iso, next, {}));
        }
      });
    } catch (e) {
      if (e instanceof StoreChangedError) {
        return 'changed';
      }
      throw e;
    }
    return result;
  }

  /** The conditions that keep a job inside the source's isolation; none for a global source. */
  private _isoConditions(isolation: EntityIsolation): StoreCondition[] {
    return Object.entries(isolation).map(([name, value]) => ({
      path: `${name}.id`,
      op: 'eq',
      values: [value],
    }));
  }

  /** The isolation values of a stored record, in the order of the entity's names. */
  private _isoOf(doc: EntityDocument): string[] {
    return this.definition.isolation.map((name) => scalar(doc[name]));
  }

  /** The shape of the ref this record stores at a path; `undefined` past a cut cycle. */
  private _shapeAt(path: GraphPath): RefShape | undefined {
    const [first, ...rest] = path.hops;
    if (first === undefined) {
      return undefined;
    }
    let shape: RefShape | undefined = entityMeta.ref(first.target);
    for (const hop of rest) {
      shape = shape?.[hop.field]?.shape;
    }
    return shape;
  }

  /** The dependency graph of every entity defined so far; built once, at the first write. */
  private _graph(): EntityGraph {
    this._graphCache ??= entityMeta.graph();
    return this._graphCache;
  }

  /** Whether another entity follows this one's ref (a `current` path to it). */
  private _isSource(): boolean {
    return this._graph().currentPathsTo(this.cls).length > 0;
  }

  /**
   * The ids a search text matches, best first, from the hook that answers searches.
   * @throws {FilterFieldError} for an entity without `@Search` fields, and for a caller with hidden
   * fields whose answer does not say it was narrowed (`isNarrowed`); {DeveloperError}
   * `leyyo.entity.no-search` when no hook answers.
   */
  private async _searchIds(
    iso: readonly string[],
    query: string,
    scope: 'all' | 'suggest',
    viewer?: CallerViewer,
  ): Promise<string[]> {
    const def = this.definition;
    if (def.search.high.length === 0 && def.search.middle.length === 0) {
      throw new FilterFieldError({ entity: def.fqn, field: 'query', use: 'search' });
    }
    const hidden = viewer === undefined ? [] : this._hiddenSearchPaths(viewer);
    const result = await entities.$leyyo.searchIds({
      entity: def.fqn,
      isolation: this._isolationOf(iso),
      query: query.slice(0, SEARCH_QUERY_MAX),
      scope,
      limit: SEARCH_IDS_MAX,
      ...(hidden.length === 0 ? {} : { hidden }),
    });
    // An answerer that ignored the hidden paths may find a record by them (entity-731).
    if (hidden.length > 0 && result.isNarrowed !== true) {
      developerWarnings.warn(
        'leyyo.entity.search.not.narrowed',
        `The search hook of ${def.fqn} answered a caller with hidden fields without isNarrowed; the search is refused`,
        {
          entity: def.fqn,
          hint: 'A caller who may not see some fields must not find a record by their texts; only the answerer knows whether it kept the search outside them.',
          fix: 'Answer searchIds with isNarrowed: true after leaving the hidden paths of the request out (searchIndexHook does), or answer no ids for such a request.',
        },
      );
      throw new FilterFieldError({ entity: def.fqn, field: 'query', use: 'search' });
    }
    return [...result.ids];
  }

  /**
   * The paths of the entity's search document the caller may not see: its own fields, and the
   * keys of the search lookup of a relation (`brand.name`, `brand.code`) whose source field the
   * caller may not see on the target. A search finds no record by a text below them
   * (`EntityIdSearch.hidden`), as a filter takes no hidden field.
   */
  private _hiddenSearchPaths(viewer: CallerViewer): string[] {
    const def = this.definition;
    const hidden: string[] = [];
    const names = new Set([
      ...fieldsOf(this.cls).map((f) => f.name),
      ...entityParts
        .read(this.cls)
        .flatMap((p) => fieldsOf(p.cls).map((f) => `${p.path}.${f.name}`)),
      ...def.fields.keys(),
    ]);
    for (const name of names) {
      if (!viewer.isVisible(name)) {
        hidden.push(name);
        continue;
      }
      const target = def.fields.get(name)?.relation?.target;
      if (target === undefined || !entityMeta.isEntity(target)) {
        continue;
      }
      const of = entityMeta.of(target);
      const sources: [string, string | undefined][] = [
        ['name', of.lookup.fields.name],
        ['code', of.code],
      ];
      for (const [key, source] of sources) {
        // A computed name may read any field: it is hidden with any hidden field of the target.
        const isHidden =
          source === undefined
            ? key === 'name' &&
              of.lookup.computed.name !== undefined &&
              fieldsOf(target).some((f) => !viewer.sees(target, f.name))
            : !viewer.sees(target, source);
        if (isHidden) {
          hidden.push(`${name}.${key}`);
        }
      }
    }
    return hidden;
  }

  /** The isolation values by name. */
  private _isolationOf(iso: readonly string[]): Record<string, string> {
    return Object.fromEntries(this.definition.isolation.map((n, i) => [n, iso[i] ?? '']));
  }

  /**
   * Whether every write leaves an event in the outbox for a feed: the records' search documents
   * are kept (the entity has `@Search` fields and a hook takes documents, `entities.hook(...)`), or
   * another feed follows the entity (`recordFeeds`, e.g. the ClickHouse mirror).
   */
  private _isFed(): boolean {
    const { high, middle } = this.definition.search;
    const fqn = this.definition.fqn;
    return (
      ((high.length > 0 || middle.length > 0) && entities.$leyyo.hasDocuments(fqn)) ||
      recordFeeds.isFollowed(fqn)
    );
  }

  /**
   * The record as a computed lookup key reads it: without the fields whose clear values stay in
   * the record (`@Encrypted`, `@Secret`; `encryptedFields.sealedOf`), as no lookup field may be
   * one. A lookup is copied into the refs of other records and the shared lookup cache.
   */
  private _lookupSource(
    doc: EntityDocument,
    kept: ReadonlySet<string> = encryptedFields.sealedOf(this.cls, this.definition),
  ): EntityDocument {
    return kept.size === 0 || !Object.keys(doc).some((k) => kept.has(k))
      ? doc
      : Object.fromEntries(Object.entries(doc).filter(([k]) => !kept.has(k)));
  }

  /**
   * Whether an update changes the record's lookup: a lookup field's stored value, or what a computed
   * lookup key gives (in the caller's language).
   */
  private _lookupChanged(current: EntityDocument, next: EntityDocument): boolean {
    const { fields, computed } = this.definition.lookup;
    return LookupKeyItems.some((key) => {
      const compute = computed[key];
      const field = fields[key];
      if (compute !== undefined) {
        return (
          compute.compute(this._lookupSource(current)) !== compute.compute(this._lookupSource(next))
        );
      }
      return field !== undefined && JSON.stringify(current[field]) !== JSON.stringify(next[field]);
    });
  }

  /**
   * `{entity}.lookup-changed` about a record (an update that changes its lookup, a trash, a remove,
   * an insert of a given id: entity-26) when `RelationSettings.lookupEvents` is on (off by default), so every pod of every
   * service holding its lookups clears its local and shared lookup cache for it
   * (`EntityLookupListener`); else `undefined`. Keyed by the record's URN, like every event.
   */
  private _lookupEvent(iso: readonly string[], doc: EntityDocument): OutboxDraft | undefined {
    return settings.get(RelationSettings).lookupEvents
      ? this._event(entityNames.lookupTopic(this.definition.fqn), iso, doc, {})
      : undefined;
  }

  /** The topic of an event of this entity that records of other entities act on. */
  private _eventTopic(event: EntityEvent): string {
    return entityNames.eventTopic(this.definition.fqn, event);
  }

  /** An outbox event about a record, before it is written (`_emitter`). */
  private _event(
    topic: string,
    iso: readonly string[],
    doc: EntityDocument,
    extra: Partial<
      Pick<
        EntityEventData,
        | 'trashId'
        | 'fields'
        | 'at'
        | 'by'
        | 'isSystem'
        | 'values'
        | 'current'
        | 'previous'
        | 'rollupOwners'
      >
    >,
  ): OutboxDraft {
    const def = this.definition;
    const data: EntityEventData = {
      entity: def.fqn,
      id: scalar(doc['id']),
      revision: doc['_revision'] as number,
      ...(def.isolation.length === 0 ? {} : { isolation: this._isolationOf(iso) }),
      ...extra,
    };
    return {
      id: randomUUID(),
      topic,
      // The URN is the event key only, so the events of a record stay in order.
      key: this.urn(doc as T),
      data,
      dataVersion: 1,
    };
  }

  /**
   * A lifecycle event of a record (`{entity}.record-created`, `.record-updated`, `.record-trashed`,
   * `.record-removed`): its identity and revision, when, who, whether the system wrote it, and the
   * values for a history (`_historyValues`): of a create those written, of an update those changed,
   * of a trash and a remove those the record held. An update also names the fields that changed
   * from `before`. The values of the `@InEvent` fields go in every one (`current`), those changed
   * also as they were (`previous`). `doc` and `before` are the record as the code sees it (encrypted fields in
   * clear); `isStored` for a `doc` as stored, which is opened only when its values go. `undefined` when nothing reads the event
   * (`hasLifecycle`), and for an entity a leyyo package ships (`leyyoOwned`): a broker refuses
   * its `leyyo.` topics. The values only when a reader keeps a history
   * (`entities.hook({ lifecycle: { hasValues: true } })`).
   * @throws {DeveloperError} `leyyo.entity.history-without-protection` when a reader keeps a
   * history, one of its values goes protected (`encryptedFields.historyOf`) and data protection is not set up.
   */
  private _lifecycle(
    event: LifecycleEvent,
    iso: readonly string[],
    doc: EntityDocument,
    options: {
      readonly isSystem: boolean;
      readonly before?: EntityDocument;
      readonly trashId?: string;
      readonly isStored?: boolean;
      /** The erasure of a person: no value the record held goes out. */
      readonly isErasure?: boolean;
    },
  ): OutboxDraft | undefined {
    // Without a reader nothing is written, compared, copied or protected (`hasLifecycle`).
    if (!this.hasLifecycle(event)) {
      return undefined;
    }
    const { before, isSystem, trashId } = options;
    const fields =
      event === 'record-updated' && before !== undefined
        ? this._changedFields(before, doc)
        : undefined;
    // The values only for a reader that keeps a history.
    const isDelete = event === 'record-trashed' || event === 'record-removed';
    const hasValues =
      (event === 'record-created' ||
        (event === 'record-updated' && before !== undefined) ||
        isDelete) &&
      options.isErasure !== true &&
      entities.$leyyo.hasHistory(this.definition.fqn);
    if (hasValues) {
      this._assertHistory();
    }
    const values = !hasValues
      ? undefined
      : event === 'record-created'
        ? this._historyValues(iso, undefined, doc, undefined)
        : isDelete
          ? // What the record held when it went, so a reader may keep what was deleted.
            this._historyValues(
              iso,
              options.isStored === true ? this._opened(doc) : doc,
              undefined,
              undefined,
            )
          : this._historyValues(iso, before, doc, fields);
    const current = this._inEventValues(doc, this._inEventNames());
    const previous =
      before === undefined || fields === undefined
        ? undefined
        : this._inEventValues(
            before,
            this._inEventNames().filter((n) => fields.includes(n)),
          );
    const rollupOwners = this._rollupOwners(doc, before);
    return this._event(this._eventTopic(event), iso, doc, {
      ...(trashId === undefined ? {} : { trashId }),
      ...(fields === undefined ? {} : { fields }),
      at: new Date().toISOString(),
      by: this._user(),
      isSystem,
      ...(options.isErasure === true ? { isErasure: true } : {}),
      ...(values === undefined || Object.keys(values).length === 0 ? {} : { values }),
      ...(current === undefined ? {} : { current }),
      ...(previous === undefined ? {} : { previous }),
      ...(rollupOwners === undefined ? {} : { rollupOwners }),
    });
  }

  /** The `@InEvent` fields of the entity. */
  private _inEventNames(): readonly string[] {
    this._inEventCache ??= [...this.definition.fields.values()]
      .filter((f) => f.flags.isInEvent)
      .map((f) => f.name);
    return this._inEventCache;
  }

  /** Copies of the values `doc` has of `names`; `undefined` when it has none. */
  private _inEventValues(
    doc: EntityDocument,
    names: readonly string[],
  ): Record<string, unknown> | undefined {
    const held = names.filter((n) => doc[n] !== undefined);
    return held.length === 0
      ? undefined
      : Object.fromEntries(held.map((n) => [n, structuredClone(doc[n])]));
  }

  /**
   * Whether a write of this repository leaves the lifecycle event: only when something reads it.
   * leyyo's own readers are derived from what is declared and attached in the process: a relation
   * to the entity that marks or cascades and a polymorphic parent that may name it (the delete
   * events), a feed (`@Search` fields with a hook that takes documents, `recordFeeds`: the delete
   * events), a stored rollup that counts it (every event). Any other reader declares its need:
   * the application with `entities.hook({ lifecycle })`, a package of leyyo with
   * `entities.$leyyo.needLifecycle`. Never for an entity a leyyo package ships (`leyyoOwned`).
   * Asked at every write, so a need declared later counts from then on; the writes made before
   * left no event, and nothing writes one for them afterwards.
   */
  hasLifecycle(event: LifecycleEvent): boolean {
    if (this._options.leyyoOwned === true) {
      return false;
    }
    const derived = this._derivedNeeds();
    if (derived.hasAll) {
      return true;
    }
    if (event !== 'record-created' && event !== 'record-updated') {
      if (derived.hasDeletes || this._isFed()) {
        return true;
      }
    }
    return entities.$leyyo.hasLifecycle(this.definition.fqn, event);
  }

  /**
   * Whether a write of this repository may leave an event in the outbox by what is declared and
   * attached now: a lifecycle event something reads (`hasLifecycle`), `{entity}.ref-changed`
   * (another entity follows its ref), `entity.record-written` (a feed), `{entity}.lookup-changed`
   * (`RelationSettings.lookupEvents`), `entity.files-changed` (`@FileRelation`), or the request of
   * a job (a schema version, an exchange amount, a stored rollup). `entitySchema` plans the outbox
   * collection only for such a repository, or when an outbox relay is attached to it
   * (`entitySchema.useOutbox`). The events only a call brings (`events` of a write, `ctx.notify`)
   * are not known here: an application that sends them attaches the relay.
   */
  get hasEvents(): boolean {
    const def = this.definition;
    return (
      LIFECYCLE_EVENTS.some((event) => this.hasLifecycle(event)) ||
      this._hasReads ||
      (this._options.leyyoOwned !== true &&
        (this._isSource() || settings.get(RelationSettings).lookupEvents)) ||
      this._isFed() ||
      def.schema !== undefined ||
      [...def.fields.values()].some(
        (f) => f.file !== undefined || f.exchange !== undefined || f.rollup?.when === 'always',
      )
    );
  }

  /** The lifecycle events leyyo itself reads of this entity, by the relations and the rollups declared. */
  private _derivedNeeds(): DerivedNeeds {
    const count = repositories.count;
    if (this._derivedNeedCache?.count !== count) {
      const fqn = this.definition.fqn;
      const owners = repositories.list().flatMap((r) => [...r.definition.fields.values()]);
      this._derivedNeedCache = {
        count,
        needs: {
          // The owners are the repositories of this service, as for the worker that acts on them.
          hasDeletes:
            owners.some(
              (f) =>
                f.relation?.target === this.cls &&
                (f.relation.onDelete === 'mark' || f.relation.onDelete === 'cascade'),
            ) || polymorphicParents.deleteSources().includes(fqn),
          // Every write of a counted entity may change a stored rollup (entity-830).
          hasAll: owners.some((f) => f.rollup?.when === 'always' && f.rollup.target === this.cls),
        },
      };
    }
    return this._derivedNeedCache.needs;
  }

  /**
   * Data protection is set up for the protected values of a history, checked once a reader keeps a
   * history (never before: without one no value leaves the record).
   * @throws {DeveloperError} `leyyo.entity.history-without-protection`.
   */
  private _assertHistory(): void {
    if (!this._isHistoryChecked) {
      encryptedFields.assertHistoryProtection(this.cls, this.definition);
      this._isHistoryChecked = true;
    }
  }

  /**
   * The ids each relation a stored rollup counts by points to in `doc` and `before`
   * (`EntityEventData.rollupOwners`); `undefined` when the entity has no `@Filterable` relation to
   * one record.
   */
  private _rollupOwners(
    doc: EntityDocument,
    before: EntityDocument | undefined,
  ): Record<string, string[]> | undefined {
    const vias = this._rollupVias();
    if (vias.length === 0) {
      return undefined;
    }
    const idOf = (value: unknown): string[] =>
      isObject(value) && (typeof value['id'] === 'string' || typeof value['id'] === 'number')
        ? [String(value['id'])]
        : [];
    return Object.fromEntries(
      vias.map((via) => [
        via,
        [...new Set([...idOf(fieldPath.get(before, via)), ...idOf(fieldPath.get(doc, via))])],
      ]),
    );
  }

  /**
   * The relations a stored rollup may count this entity by: every `@Filterable` relation to one
   * record, since a rollup of another service is not known here (entity-830). A rollup's `via` is
   * filtered on, so it is always among them.
   */
  private _rollupVias(): readonly string[] {
    this._rollupViaCache ??= [...this.definition.fields.values()].flatMap((f) =>
      f.relation !== undefined && !f.relation.isMany && f.flags.isFilterable ? [f.name] : [],
    );
    return this._rollupViaCache;
  }

  /**
   * The stored fields whose values differ between two states of a record, sorted; the dates, the
   * users and the revision of the write, the schema version and the date parts are left out.
   */
  private _changedFields(before: EntityDocument, after: EntityDocument): string[] {
    const skipped = new Set([...WRITE_MARKS, ...this.definition.dateParts.map((n) => `${n}Parts`)]);
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((n) => !skipped.has(n) && !isDeepStrictEqual(before[n], after[n]))
      .sort();
  }

  /**
   * The values of the fields without `@IgnoreHistory` a lifecycle event carries: of a create those written
   * (`after`), of an update those among `changed`, before and after, of a trash and a remove
   * (no `after`) those the record held (`before`). The values of a `@Pii`, `@Secret` or
   * `@Encrypted` field, or of one whose DTO has such a field, go as payloads of `@leyyo/protect` (`encryptedFields.protectHistory`).
   */
  private _historyValues(
    iso: readonly string[],
    before: EntityDocument | undefined,
    after: EntityDocument | undefined,
    changed: readonly string[] | undefined,
  ): Record<string, HistoryValue> {
    const def = this.definition;
    const { names, protectedNames, maskedNames, partial } = encryptedFields.historyOf(
      this.cls,
      def,
    );
    const out: Record<string, HistoryValue> = {};
    for (const name of names) {
      if (
        changed !== undefined ? !changed.includes(name) : (after ?? before)?.[name] === undefined
      ) {
        continue;
      }
      const isProtected = protectedNames.has(name);
      const isMasked = maskedNames.has(name);
      const spec = partial.get(name);
      const carry = (value: unknown): unknown => {
        if (isMasked) {
          // That a field has no value is no secret, and a restore may set it.
          return value === null ? null : piiMasker.full();
        }
        const shown = spec === undefined ? value : secretCopy.ofNode(value, spec.node);
        return isProtected
          ? encryptedFields.protectHistory(def, iso, name, shown)
          : structuredClone(shown);
      };
      const old = before?.[name];
      const now = after?.[name];
      out[name] = {
        ...(old === undefined ? {} : { before: carry(old) }),
        ...(now === undefined ? {} : { after: carry(now) }),
        ...(isProtected ? { isProtected: true } : {}),
        ...(isMasked ? { isMasked: true } : {}),
        ...(spec === undefined ? {} : { isPartial: true }),
      };
    }
    return out;
  }

  /**
   * The events of the caller about a record (`events` of `insert` and `update`), before they are
   * written (`_emitter`), in the order given.
   */
  private _ownEvents(
    doc: EntityDocument,
    events: readonly RecordOutboxEvent[] | undefined,
  ): OutboxDraft[] {
    return (events ?? []).map((e) => ({
      id: randomUUID(),
      topic: e.topic,
      // The URN is the event key, so the caller's events keep their order with the record's.
      key: this.urn(doc as T),
      data: structuredClone(e.data),
      dataVersion: e.dataVersion ?? 1,
    }));
  }

  /**
   * Whether a write is its record alone: it leaves no event and no transaction of the call
   * (`repositories.transaction`) runs, so nothing has to commit together with the record.
   */
  private _isAlone(drafts: readonly (OutboxDraft | undefined)[]): boolean {
    return drafts.every((d) => d === undefined) && entityTransactions.current() === undefined;
  }

  /**
   * What writes the events of one write of a record to the outbox, in the transaction of the
   * write, one call per event in the order the relay sends them: every event gets the same
   * `createdAt` and the record's `revision` after the write, and `seq` 0, 1, 2, ... in the order
   * of the calls. Made inside the transaction's work, so a retried transaction starts again at 0.
   * The writes call it in this order: the lifecycle event, then the repository's other events
   * (`ref-changed`, `entity.record-written`, `lookup-changed`), then the caller's events in the
   * order given. A missing draft (an event the write leaves out) takes no place.
   */
  private _emitter(tx: StoreTransaction, iso: readonly string[], revision: number): EventEmitter {
    const createdAt = new Date().toISOString();
    // The request that made the change travels with its events, through the relay.
    const correlationId = asl.correlationId;
    const col = this._outboxCollection();
    let seq = 0;
    return async (draft) => {
      if (draft === undefined) {
        return;
      }
      const event: OutboxEvent = {
        ...draft,
        createdAt,
        revision,
        seq: seq++,
        ...(correlationId === undefined ? {} : { correlationId }),
      };
      await tx.insert(col, this._eventKey(iso, event.id), event as unknown as EntityDocument);
    };
  }

  private _outboxCollection(): StoreCollection {
    return this._store().collection(this._options.outboxCollection ?? ENTITY_OUTBOX_COLLECTION);
  }

  /**
   * Checks, before an event only a call brings is written (`events` of a write, `ctx.notify`), that
   * its outbox collection exists: the schema step makes it only for a writer of events it knows of
   * or for an attached relay (`hasEvents`, `entitySchema.useOutbox`), and a write never makes a
   * table. Asked from the store's catalog (`StoreCollection.inspect`) until it is found once per
   * store; a store that cannot tell (it makes a collection on first use) passes, with a warning when
   * no relay of this process sends from it.
   * @param topic The topic of the first event of the call; nothing is checked without one.
   * @throws {DeveloperError} `leyyo.entity.outbox.no-collection`.
   */
  private async _needOutbox(topic: string | undefined): Promise<void> {
    if (topic === undefined) {
      return;
    }
    const store = this._store();
    if (store === this._outboxStore) {
      return;
    }
    const collection = this._options.outboxCollection ?? ENTITY_OUTBOX_COLLECTION;
    const state = await store.collection(collection).inspect();
    const hasRelay = entitySchema.hasOutbox(store.name, collection);
    if (state === undefined || state.hasCollection) {
      this._outboxStore = store;
      if (state === undefined && !hasRelay) {
        this._warnNoRelay(topic, store, collection);
      }
      return;
    }
    const step =
      'leyyo run entity.schema (in development and test the start makes the schema: start again)';
    throw new DeveloperError(
      'leyyo.entity.outbox.no-collection',
      `The event ${topic} of ${this.definition.fqn} cannot be written: the record store ${store.name} (${store.tech}) has no outbox collection ${collection}${hasRelay ? '' : ', and no outbox relay is attached to it'}`,
      {
        entity: this.definition.fqn,
        topic,
        store: store.name,
        driver: store.tech,
        collection,
        hasRelay,
        hint: 'An event a call brings (events of a write, ctx.notify of a hook) waits in the outbox collection for the relay that sends it. The schema step makes that collection only for an attached relay or for a writer of events it knows of; a write never makes a table.',
        fix: hasRelay
          ? `The relay is attached, the collection is not made yet. Run the schema step: ${step}.`
          : `Attach the relay where the application starts (src/main.ts), then run the schema step: ${step}.\nEntityOutbox.create().configure({ broker: 'main' }).attach()\nWithout a broker, to handlers of the process: EntityOutbox.create().configure({ handlers: [...] }).attach()`,
      },
    );
  }

  /**
   * Warns that an event a call brought goes to an outbox no relay of this process sends from, on a
   * store that cannot tell whether the collection was planned. No refusal: another process may
   * hold the relay.
   */
  private _warnNoRelay(topic: string, store: RecordStore, collection: string): void {
    developerWarnings.warn(
      'leyyo.entity.outbox.unrelayed',
      `The event ${topic} of ${this.definition.fqn} is written to ${collection} of the record store ${store.name} (${store.tech}), and no outbox relay of this process sends from it`,
      {
        entity: this.definition.fqn,
        topic,
        store: store.name,
        driver: store.tech,
        collection,
        hint: 'An event a call brings (events of a write, ctx.notify of a hook) waits in the outbox collection until a relay sends it. This store makes the collection on first use, so without a relay the events pile up unseen.',
        fix: `Attach the relay where the application starts (src/main.ts): EntityOutbox.create().configure({ broker: 'main' }).attach()\nWhen another process holds the relay, say so here: entitySchema.useOutbox('${store.name}', '${collection}')`,
      },
    );
  }

  /** A record as it was read or written: its system fields typed (`StoredRecord`). */
  private _stored(doc: T): StoredRecord<E, T>;
  private _stored(doc: T | undefined): StoredRecord<E, T> | undefined;
  private _stored(doc: T | undefined): StoredRecord<E, T> | undefined {
    return doc as unknown as StoredRecord<E, T> | undefined;
  }

  private _found(doc: T | undefined, id: string | number): T {
    if (doc === undefined) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    return doc;
  }

  /**
   * The document store; checked once per store that it has transactions, since records are
   * written with their unique keys and outbox events in one.
   * @throws {DeveloperError} `leyyo.entity.no-transactions` when the store has none.
   */
  private _store(): RecordStore {
    const store = recordStores.get(this._options.store ?? RECORD_DEFAULT_NAME);
    if (store !== this._checkedStore) {
      // The repository uses the store (`usedBy` of /infra/ready).
      connections.find('record-store', store.name)?.use(this._userName());
      if (!store.capabilities.hasTransactions) {
        throw new DeveloperError(
          'leyyo.entity.no-transactions',
          `The record store ${store.name} (${store.tech}) of ${this.definition.fqn} has no transactions`,
          {
            entity: this.definition.fqn,
            store: store.name,
            driver: store.tech,
            hint: 'A write keeps the record, its unique keys and outbox events together in one transaction.',
            fix: 'Point the repository (its store option) at a record store whose driver has transactions; the README of the driver says which have them.',
          },
        );
      }
      this._checkedStore = store;
      // A collection the start made no schema for (a store or a repository that came after it).
      entitySchema.warnLate(this);
    }
    return store;
  }

  private _collection(): StoreCollection {
    this._verify();
    return this._store().collection(this._options.collection);
  }

  private _cache(): CacheBase | undefined {
    if (this._options.cache === undefined) {
      return undefined;
    }
    const conn = cache.get(this._options.cache);
    if (conn !== this._usedCache) {
      // The repository uses the cache (`usedBy` of /infra/ready).
      connections.find('cache', conn.name)?.use(this._userName());
      this._usedCache = conn;
    }
    return conn;
  }

  /** The name the repository is known by in `/infra/ready`: its class, or the entity's FQN. */
  private _userName(): string {
    const name = this.constructor.name;
    return name === 'Repo' || name === '' ? `Repo(${this.definition.fqn})` : name;
  }

  private _verify(): void {
    if (!this._isVerified) {
      entityMeta.verify([this.cls]);
      encryptedFields.assertProtection(this.definition);
      // The history values only when a reader keeps a history (prd.11); one attached later is
      // checked at its first event (`_lifecycle`).
      if (this._options.leyyoOwned !== true && entities.$leyyo.hasHistory(this.definition.fqn)) {
        this._assertHistory();
      }
      entityFiles.assertHooks(this.definition);
      this._isVerified = true;
    }
  }

  /**
   * The caller's isolation values, in the order of the entity's names; fails closed: a missing
   * value, or one no key can hold (`_isIsolationValue`), is no isolation.
   * @throws {IsolationMissingError}
   */
  private _iso(): string[] {
    const def = this.definition;
    return def.isolation.map((name) => {
      const value = entityContext.isolation(name);
      if (value === undefined || !this._isIsolationValue(value)) {
        throw new IsolationMissingError({ entity: def.fqn, isolation: name });
      }
      return value;
    });
  }

  /**
   * Whether a value can be an isolation value: a key joins the isolation values and the id with
   * `::` (`["a::b", "c"]` and `["a", "b::c"]` would give one key), so it is not empty and has no
   * `::`, like an id (`_isId`).
   */
  private _isIsolationValue(value: string): boolean {
    return value !== '' && !value.includes('::');
  }

  /**
   * The isolation values of a map an event or a job gives, in the order of the entity's names;
   * `undefined` when one is missing or no key can hold it: no record is there.
   */
  private _isoIn(isolation: EntityIsolation): string[] | undefined {
    const iso = this.definition.isolation.map((n) => isolation[n] ?? '');
    return iso.every((v) => this._isIsolationValue(v)) ? iso : undefined;
  }

  /**
   * Who writes: `[client, user, actor]` of the call (`jwt.azp`, `jwt.sub`, `jwt.act`); trailing
   * empty slots left out, an actor equal to the user left out.
   */
  private _user(): SysUser {
    // An empty value is no value.
    const read = (value: string | undefined): string | undefined =>
      value === undefined || value === '' ? undefined : value;
    const user = read(entityContext.user());
    const given = read(entityContext.actor());
    const actor = given === user ? undefined : given;
    const client = read(entityContext.client());
    const kind = read(entityContext.kind());
    const source = read(entityContext.source());
    return {
      ...(user === undefined ? {} : { user }),
      ...(client === undefined ? {} : { client }),
      ...(actor === undefined ? {} : { actor }),
      ...(kind === undefined ? {} : { kind }),
      ...(source === undefined ? {} : { source }),
    };
  }

  /** Whether a record can have the id: a key joins it with `::`, so it is not empty and has no `::`. */
  private _isId(id: string): boolean {
    return id !== '' && !id.includes('::');
  }

  /**
   * Refuses an id that no record can have (`_isId`), as a missing record: it comes from the
   * caller (a route param), so it is not a mistake of the code.
   * @throws {RecordNotFoundError}
   */
  private _checkId(id: string | number, entity = this.definition.fqn): void {
    if (!this._isId(String(id))) {
      throw new RecordNotFoundError({ entity, id });
    }
  }

  /**
   * The key of a record in the store: its isolation values (in the order of
   * `definition.isolation`) and its id, as the store keeps its keys (`hasIsolationKeys`). For code
   * that reads the stored records itself, as a mirror does.
   * @throws {DeveloperError} `leyyo.entity.invalid-isolation`, `leyyo.entity.invalid-id`.
   */
  storedKey(isolation: readonly string[], id: string): string {
    return this._docKey(isolation, id);
  }

  private _docKey(iso: readonly string[], id: string): string {
    if (!iso.every((v) => this._isIsolationValue(v))) {
      throw new DeveloperError(
        'leyyo.entity.invalid-isolation',
        `An isolation value of ${this.definition.fqn} is not empty and has no ::`,
        {
          entity: this.definition.fqn,
          hint: 'A document key joins the isolation values and the id with ::, so an isolation value is never empty and never holds ::.',
          fix: 'Check the isolation values before the call (entityContext.use({ isolation }) readers, the isolation of an event or a job).',
        },
      );
    }
    if (!this._isId(id)) {
      throw new DeveloperError(
        'leyyo.entity.invalid-id',
        `An id of ${this.definition.fqn} is not empty and has no ::`,
        {
          entity: this.definition.fqn,
          id,
          hint: 'A document key joins the isolation values and the id with ::, so an id is never empty and never holds ::.',
          fix: 'Check the id before the call (an empty route param, a key built by hand); given ids (ids: given) need the same form.',
        },
      );
    }
    return [...this._keyIsolation(iso), id].join('::');
  }

  /**
   * What a key starts with: the isolation values of the record; with `hasIsolationKeys` of the
   * store, `_` for a global entity too.
   */
  private _keyIsolation(iso: readonly string[]): readonly string[] {
    return iso.length === 0 && this._store().hasIsolationKeys ? [GLOBAL_KEY] : iso;
  }

  private _uniqueKey(field: string, iso: readonly string[], values: readonly string[]): string {
    const encoded = values.map((v) => encodeURIComponent(v));
    return (
      this._store().hasIsolationKeys
        ? [...this._keyIsolation(iso), 'unique', field, ...encoded]
        : ['unique', field, ...iso, ...encoded]
    ).join('::');
  }

  /** The key of the id counter of an isolation. */
  private _counterKey(iso: readonly string[]): string {
    return (
      this._store().hasIsolationKeys ? [...this._keyIsolation(iso), 'counter'] : ['counter', ...iso]
    ).join('::');
  }

  /** The key of an outbox event: its id, after the isolation with `hasIsolationKeys`. */
  private _eventKey(iso: readonly string[], id: string): string {
    return this._store().hasIsolationKeys ? [...this._keyIsolation(iso), id].join('::') : id;
  }

  /**
   * The value in the cache link of a unique field: the text alone, or with the texts of its
   * `with` fields, each encoded and joined with `&`, so two parts never run into each other.
   */
  private _linkValue(text: string, withTexts: readonly string[]): string {
    return withTexts.length === 0
      ? text
      : [text, ...withTexts].map((t) => encodeURIComponent(t)).join('&');
  }

  /**
   * The record of a cached text; `undefined`, with a warning, for a text that is not one (corrupt,
   * or written by something else), which is a miss: the store is read and its answer replaces it.
   */
  private _parseCached(key: string, text: string): EntityDocument | undefined {
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      doc = undefined;
    }
    if (doc !== null && typeof doc === 'object' && !Array.isArray(doc)) {
      // The key holds no schema version (a write of any deploy clears the one copy every deploy
      // reads): an older shape is upgraded here, a newer one (a newer deploy during a rolling
      // deploy) is a miss, so this deploy reads the store as it would without a cache.
      const record = doc as EntityDocument;
      const version = (record['_schema'] as number | undefined) ?? 1;
      if (version > (this.definition.schema ?? 1)) {
        return undefined;
      }
      const live = this._tryLive(record);
      // Read from the store then, whose record tells whether it can be read.
      return live instanceof FailedRecord ? undefined : live;
    }
    log.warn('a cached record cannot be read; it is read from the store again', {
      entity: this.definition.fqn,
      key,
    });
    return undefined;
  }

  /**
   * A cache key: `<entity>:<isolation>:<kind>:<value>`, the id of a record and of its reference in
   * braces (`@:{42}`, a hash tag). The kind is `@` for a record, `#<field>` for the link of a
   * unique field (holding the id) and `$` for the reference of a record (the set of its links). The
   * name, the isolation, the field and the value are encoded, so `#`, `$` and `:` never come from
   * them: a link never meets a record or a reference. No schema version: during a rolling deploy
   * that raises it, pods of both versions read and clear the same keys (`_parseCached`).
   */
  private _cacheKey(iso: readonly string[], kind: string, value: string): string {
    // Every part that comes from outside is encoded, so `:`, `#` and `$` are only the marks.
    return [
      this._cachePrefix(iso).slice(0, -1),
      kind,
      // The id of a document and of its reference is a hash tag: on a Redis Cluster (or a proxy
      // with hash_tag) both share a slot, so a write clears them in one command.
      kind === '@' || kind === '$' ? `{${encodeURIComponent(value)}}` : encodeURIComponent(value),
    ].join(':');
  }

  /**
   * The start of the cache keys of the entity, `<entity>:`, and of one isolation,
   * `<entity>:<isolation>:`; it ends with `:`.
   */
  private _cachePrefix(iso?: readonly string[]): string {
    // The FQN, not the name alone: two entities of one service may end with the same name.
    const { name } = this._options;
    const parts = [encodeURIComponent(name ?? entityNames.key(this.definition.fqn))];
    if (iso !== undefined) {
      // Each value is a `keyPart`: it holds no `.`, so two isolations never share a prefix.
      parts.push(iso.length === 0 ? '-' : iso.map((v) => entityNames.keyPart(v)).join('.'));
    }
    return `${parts.join(':')}:`;
  }

  /**
   * The id of a new record: made by the entity's `ids`, or the one given. A given id is taken by
   * `ids: 'given'`, and in a seed step of `@leyyo/migrate` (`seedScope`) by `ids: 'uuid'` too, as a
   * UUID: a seed writes fixed records (`SYSTEM_USER = uuidTool.reserved(1)`) that other records and
   * other seeds name by their id. A counter never takes one in a seed either: the counter would
   * hand out the same number later. A reserved UUID is taken only in a seed, whatever `ids` says.
   * @throws {ReservedIdError} for a reserved UUID outside a seed; {UnknownFieldError} for a given
   * id the entity does not take; {DeveloperError} `leyyo.entity.seed-id-not-uuid`.
   */
  private async _newId(iso: readonly string[], given: unknown): Promise<string | number> {
    const mode = this._options.ids ?? 'uuid';
    if (given !== undefined && given !== null && given !== '') {
      const isSeed = seedScope.isActive;
      if (!isSeed && uuidTool.isReserved(given)) {
        throw new ReservedIdError({ entity: this.definition.fqn, id: scalar(given) });
      }
      if (mode === 'given') {
        return typeof given === 'number' ? given : scalar(given);
      }
      if (mode === 'uuid' && isSeed) {
        if (!uuidTool.isValid(given)) {
          throw new DeveloperError(
            'leyyo.entity.seed-id-not-uuid',
            `${this.definition.fqn} makes UUIDs, so a seed gives it a UUID as the id`,
            {
              entity: this.definition.fqn,
              hint: "An entity with ids: 'uuid' takes a given id only in a seed, and only a UUID.",
              fix: 'Give a UUID (uuidTool.reserved(n) for a fixed record), or leave the id out.',
            },
          );
        }
        return given;
      }
      throw new UnknownFieldError({ entity: this.definition.fqn, fields: ['id'] });
    }
    if (mode === 'given') {
      throw new UnknownFieldError({ entity: this.definition.fqn, fields: ['id'] });
    }
    return mode === 'uuid' ? uuidTool.v7() : this._collection().increment(this._counterKey(iso));
  }

  /** The names the entity declares: `@Field`s, entity decorators and isolations. */
  private _declared(): string[] {
    const def = this.definition;
    return [
      ...new Set([
        ...fieldsOf(this.cls).map((f) => f.name),
        // A field of a part is declared through the top-level field it is in.
        ...[...def.fields.values()].filter((f) => f.part === undefined).map((f) => f.name),
        ...def.isolation,
      ]),
    ];
  }

  /** Whether the field is written by `insert` only (`@Immutable`). */
  private _isImmutable(name: string): boolean {
    return this.definition.fields.get(name)?.flags.isImmutable === true;
  }

  /**
   * Refuses a write that gives another value to a system field, or to an immutable field without
   * the permission `set-immutable` (`glo:` or the entity's FQN), or, for a caller, to a field with a
   * record marker of `@leyyo/security` (`@Owner`, `@Parent`, `@Classification`, `@Boundary`)
   * without the permission `set-marker`; the same value as stored passes, so a record read and sent
   * back unchanged is fine. A permitted change of an immutable or a marked field is logged.
   * @throws {FieldNotWritableError}
   */
  private _guard(
    id: string | number,
    current: EntityDocument,
    changes: EntityDocument,
    unset: readonly string[],
  ): void {
    const refused = new Set<string>();
    const immutables = new Set<string>();
    const marked = new Set<string>();
    const markers = markerFields.of(this.cls).all;
    const check = (name: string, isChanged: boolean): void => {
      if (!isChanged) {
        return;
      }
      if (this._isProtected(name)) {
        refused.add(name);
        return;
      }
      if (this._isImmutable(name)) {
        immutables.add(name);
      }
      if (markers.includes(name)) {
        marked.add(name);
      }
    };
    for (const [name, value] of Object.entries(changes)) {
      check(name, !isDeepStrictEqual(current[name], value));
    }
    for (const name of unset) {
      check(name, current[name] !== undefined);
    }
    for (const field of this.definition.fields.values()) {
      const { part } = field;
      if (part === undefined || !field.flags.isImmutable) {
        continue;
      }
      const root = fieldPath.rootOf(field.name);
      const isCleared = unset.includes(root);
      // A part the record did not have is written for the first time, as by an insert.
      if (
        (isCleared || Object.hasOwn(changes, root)) &&
        fieldPath.get(current, part.path) !== undefined
      ) {
        const value = isCleared ? undefined : fieldPath.get(changes, field.name);
        check(field.name, !isDeepStrictEqual(fieldPath.get(current, field.name), value));
      }
    }
    if (immutables.size > 0) {
      const fqn = this.definition.fqn;
      // Closed unless a security package says yes: an application without security keeps them.
      if (permissionCheck.has('set-immutable', fqn, { fallback: false })) {
        log.warn('immutable fields are changed with the permission set-immutable', {
          entity: fqn,
          id,
          fields: [...immutables],
          user: entityContext.user(),
        });
      } else {
        immutables.forEach((n) => refused.add(n));
      }
    }
    // A job or an event without a caller writes as the system (`fieldGuard.authorizeWrite`).
    if (marked.size > 0 && this._isCaller() && !this._mayMark(id, [...marked])) {
      marked.forEach((n) => refused.add(n));
    }
    if (refused.size > 0) {
      throw new FieldNotWritableError({
        entity: this.definition.fqn,
        id,
        fields: [...refused],
      });
    }
  }

  /**
   * Whether the call is a caller's: one from outside the service (HTTP, GraphQL, WebSocket, gRPC)
   * or an authenticated one, as `fieldGuard.authorizeWrite` of `@leyyo/core` decides it; jobs,
   * tasks, the startup and events without a token write as the system.
   */
  private _isCaller(): boolean {
    const scope = callScope();
    return (
      scope?.isActive === true &&
      (CALLER_KINDS.includes(scope.kind ?? '') || scope.find(AUTH_SCHEME) !== undefined)
    );
  }

  /**
   * What the caller of the active call may see, read once per call from the field rules of a
   * security package (`fieldGuard.viewerOf` of `@leyyo/core`, once per class): `undefined` without
   * a security package, and for jobs, tasks, the startup and events without a token, which read as
   * the system (`_isCaller`, as for writes).
   */
  private _viewer(): CallerViewer | undefined {
    if (!fieldGuard.hasHook || !this._isCaller()) {
      return undefined;
    }
    const byClass = new Map<AnyClass, (field: string) => boolean>();
    const sees = (cls: AnyClass, field: string): boolean => {
      let viewerOf = byClass.get(cls);
      if (viewerOf === undefined) {
        viewerOf = fieldGuard.viewerOf(cls);
        byClass.set(cls, viewerOf);
      }
      return viewerOf(field);
    };
    const root: AnyClass = this.cls;
    return {
      sees,
      isVisible: (path) => {
        // Each step is a field of the entity it is in: the entity, then the target of a relation.
        // On the way to a part (`@EntityPart`) the steps are objects; in it, fields of its class.
        let current = root;
        let prefix = '';
        for (const segment of path.replaceAll('[]', '').split('.')) {
          const parts = entityParts.read(current);
          const part = prefix === '' ? undefined : parts.find((p) => p.path === prefix);
          if ((prefix === '' || part !== undefined) && !sees(part?.cls ?? current, segment)) {
            return false;
          }
          const name = prefix === '' ? segment : `${prefix}.${segment}`;
          const target = entityMeta.of(current).fields.get(name)?.relation?.target;
          if (target !== undefined) {
            current = target;
            prefix = '';
          } else if (parts.some((p) => p.path === name || p.path.startsWith(`${name}.`))) {
            prefix = name;
          } else {
            return true;
          }
        }
        return true;
      },
    };
  }

  /**
   * Leaves the fields the caller may not see out of the refs of grouped relations in report
   * rows (the ref of the related entity, filled like in views), as a copy; `id` stays.
   */
  private _hideInGroups(
    rows: readonly ReportRow[],
    groups: readonly { name: string; node: RefFieldNode | undefined }[],
    viewer: CallerViewer,
  ): void {
    for (const { name, node } of groups) {
      const target = node?.kind === 'enum' ? undefined : node?.target;
      if (target === undefined) {
        continue;
      }
      for (const row of rows) {
        const ref = row[name];
        if (!isObject(ref)) {
          continue;
        }
        row[name] = Object.fromEntries(
          Object.entries(ref).filter(([field]) => field === 'id' || viewer.sees(target, field)),
        );
      }
    }
  }

  /** Whether the caller may set the marked fields (`set-marker`); a permitted write is logged. */
  private _mayMark(id: unknown, fields: readonly string[]): boolean {
    const fqn = this.definition.fqn;
    // Closed unless a security package says yes.
    if (!permissionCheck.has(SET_MARKER, fqn, { fallback: false })) {
      return false;
    }
    log.warn('record markers are written with the permission set-marker', {
      entity: fqn,
      id,
      fields,
      user: entityContext.user(),
    });
    return true;
  }

  /**
   * The owner of a record a caller inserts (`@Owner`): the caller's user when it is left empty;
   * another user only with the permission `set-marker`.
   * @throws {FieldNotWritableError}
   */
  private _own(doc: EntityDocument): void {
    const owner = markerFields.of(this.cls).owner;
    if (owner === undefined || !this._isCaller()) {
      return;
    }
    const given = doc[owner];
    const user = entityContext.user();
    const isEmpty = given === undefined || given === null || given === '';
    if (isEmpty) {
      if (user !== undefined && user !== '') {
        doc[owner] =
          this.definition.fields.get(owner)?.relation === undefined ? user : { id: user };
      }
      return;
    }
    if ((user !== undefined && scalar(given) === user) || this._mayMark(doc['id'], [owner])) {
      return;
    }
    throw new FieldNotWritableError({
      entity: this.definition.fqn,
      id: doc['id'],
      fields: [owner],
    });
  }

  /**
   * Refuses a parent (`@Parent`) the caller may not see, when a caller sets or changes it: a
   * record of the relation's target, else of an entity that may contain this one (`@ContainsRecord`),
   * read with the query filter of the call; a hidden parent is not found, like a missing one.
   * Without a relation or a containing entity with a repository, the parent is not checked.
   * @throws {RelationNotFoundError}
   */
  private async _checkParent(
    doc: EntityDocument,
    previous: EntityDocument | undefined,
  ): Promise<void> {
    const parent = markerFields.of(this.cls).parent;
    if (parent === undefined || !this._isCaller()) {
      return;
    }
    const value = doc[parent];
    if (value === undefined || value === null || value === '') {
      return;
    }
    const id = scalar(value);
    const before = previous?.[parent];
    if (before !== undefined && before !== null && scalar(before) === id) {
      return;
    }
    const target = this.definition.fields.get(parent)?.relation?.target;
    const repos = registry
      .list()
      .filter((r) =>
        target === undefined
          ? markerFields.containersOf(this.cls, [r.cls]).length > 0
          : r.cls === target,
      );
    if (repos.length === 0) {
      return;
    }
    for (const repo of repos) {
      if ((await repo.find(id)) !== undefined) {
        return;
      }
    }
    throw new RelationNotFoundError({ entity: this.definition.fqn, field: parent, id });
  }

  private _isProtected(name: string): boolean {
    const def = this.definition;
    return (
      name.startsWith('_') ||
      SYSTEM.includes(name) ||
      def.isolation.includes(name) ||
      // Date parts are written by the repository.
      (name.endsWith('Parts') && def.dateParts.includes(name.slice(0, -'Parts'.length)))
    );
  }

  /** Writes the parts of every date that keeps them, or removes them when the date is gone. */
  private _writeParts(doc: EntityDocument): void {
    for (const name of this.definition.dateParts) {
      const parts = datePartsTool.of(doc[name]);
      if (parts === undefined) {
        Reflect.deleteProperty(doc, `${name}Parts`);
      } else {
        doc[`${name}Parts`] = parts;
      }
    }
  }

  /**
   * Writes the exchange fields among `changed`: `values` and `rateAt` at the rates of the day of
   * `at` (or of today), kept from `current` while the amount, the currency and that day stay.
   * @throws {InvalidExchangeError}, {ExchangeRateMissingError}.
   */
  private async _exchange(
    doc: EntityDocument,
    current: EntityDocument | undefined,
    changed: readonly string[],
  ): Promise<void> {
    for (const field of this.definition.fields.values()) {
      const at = field.exchange?.at;
      if (
        field.exchange === undefined ||
        !(changed.includes(field.name) || (at !== undefined && changed.includes(at)))
      ) {
        continue;
      }
      const value = doc[field.name];
      if (value === undefined || value === null) {
        continue;
      }
      const source = entityContext.exchange();
      const { currency, amount } = this._exchangeInput(field.name, value, source.currencies);
      const day = datePartsTool.dayOf(at === undefined ? undefined : doc[at]) ?? this._today();
      const before = current?.[field.name] as StoredExchange | undefined;
      if (
        before?.amount === amount &&
        before.currency.id === currency &&
        (at === undefined || before.rateAt === day)
      ) {
        doc[field.name] = before;
        continue;
      }
      doc[field.name] = {
        currency: { id: currency },
        amount,
        rateAt: day,
        values: await this._exchangeValues(currency, amount, day, source.currencies),
      } satisfies StoredExchange;
    }
  }

  /**
   * Writes the quantities of `@Units` among `changed`: `values`, the quantity in every unit of its
   * kind at their fixed factors; input for `values` is ignored.
   * @throws {InvalidUnitError} for a unit not of the kind or a quantity that is not finite.
   */
  private _units(doc: EntityDocument, changed: readonly string[]): void {
    for (const field of this.definition.fields.values()) {
      const kind = field.units?.kind;
      const value = doc[field.name];
      if (
        kind === undefined ||
        !changed.includes(field.name) ||
        value === undefined ||
        value === null
      ) {
        continue;
      }
      const unit = isObject(value) && isObject(value['unit']) ? value['unit']['id'] : undefined;
      const quantity = isObject(value) ? value['quantity'] : undefined;
      if (
        typeof unit !== 'string' ||
        !unitTable.has(kind, unit) ||
        typeof quantity !== 'number' ||
        !Number.isFinite(quantity)
      ) {
        throw new InvalidUnitError({ entity: this.definition.fqn, field: field.name, kind });
      }
      doc[field.name] = {
        unit: { id: unit },
        quantity,
        values: unitTable.valuesOf(kind, unit, quantity),
      } satisfies UnitDimension;
    }
  }

  /**
   * The currency and amount of an exchange input.
   * @throws {InvalidExchangeError}.
   */
  private _exchangeInput(
    field: string,
    value: unknown,
    currencies: readonly string[],
  ): { readonly currency: string; readonly amount: number } {
    const currency = isObject(value) && isObject(value['currency']) ? value['currency']['id'] : '';
    const amount = isObject(value) ? value['amount'] : undefined;
    if (
      typeof currency !== 'string' ||
      !currencies.includes(currency) ||
      typeof amount !== 'number' ||
      !Number.isFinite(amount)
    ) {
      throw new InvalidExchangeError({ entity: this.definition.fqn, field });
    }
    return { currency, amount };
  }

  /**
   * The amount in each of `targets` at the rates of `day`, rounded to 2 decimals.
   * @throws {ExchangeRateMissingError}.
   */
  private async _exchangeValues(
    currency: string,
    amount: number,
    day: string,
    targets: readonly string[],
  ): Promise<Record<string, number>> {
    const others = targets.filter((c) => c !== currency);
    const rates = others.length === 0 ? {} : await entityContext.exchange().rates(day, currency);
    const values: Record<string, number> = {};
    for (const target of targets) {
      const rate = target === currency ? 1 : rates?.[target];
      if (rate === undefined || !Number.isFinite(rate)) {
        throw new ExchangeRateMissingError({ day, currency: target });
      }
      values[target] = Math.round(amount * rate * 100) / 100;
    }
    return values;
  }

  private _today(): string {
    return new Date().toISOString().slice(0, 10);
  }

  /** The input without repository fields, after the entity's policy for unknown fields. */
  private _clean(
    input: EntityDocument,
    issues: FieldIssueList,
    current?: EntityDocument,
  ): EntityDocument {
    const def = this.definition;
    const parts = new Map<string, PartsWrite>();
    const declared = [...this._declared(), 'ext'];
    const doc: EntityDocument = {};
    const unknown: string[] = [];
    for (const [k, v] of Object.entries(input)) {
      if (this._isProtected(k)) {
        continue;
      }
      if (!declared.includes(k)) {
        if (def.unknownFields === 'strip') {
          continue;
        }
        unknown.push(k);
      }
      doc[k] = structuredClone(v);
      // A field with parts of other packages: only the parts given are checked and written.
      if (isObject(v) && entityParts.isRoot(this.cls, k)) {
        const write = entityParts.given(this.cls, k, doc[k], current?.[k]);
        parts.set(k, write);
        doc[k] = write.value;
      }
    }
    if (unknown.length > 0 && def.unknownFields === 'reject') {
      throw new UnknownFieldError({ entity: def.fqn, fields: unknown });
    }
    this._typed(doc, issues);
    for (const [name, write] of parts) {
      if (doc[name] !== undefined) {
        const typed = { ...write, value: doc[name] };
        doc[name] = entityParts.merged(this.cls, name, current?.[name], typed);
      }
    }
    return doc;
  }

  /**
   * Takes the values of the entity's `@Field`s through the input pipeline of `@leyyo/core`, as the
   * HTTP layer does with a body: types, casts, pipes and validators. A write through the
   * repository is checked the same way, whoever calls it. Only the given values are checked
   * (every field optional, as in a patch); `null` and `undefined` clear a field and pass, and
   * relations and enums are left to the refs (`InvalidRefError`). The
   * checked values replace the given ones, so a trimming pipe trims here too. A wrong value or
   * a broken rule goes to `issues` (thrown after the `before*` hook, with its errors), and its
   * field is left out of `doc`; the other values stay as given, since the write fails anyway.
   */
  private _typed(doc: EntityDocument, issues: FieldIssueList): void {
    const meta = this.definition.fields;
    // Relations and enums are checked by the repository itself (InvalidRefError).
    const names = fieldsOf(this.cls)
      .map((f) => f.name)
      .filter((n) => meta.get(n)?.relation === undefined && meta.get(n)?.enum === undefined);
    const given = Object.fromEntries(
      Object.entries(doc).filter(([k, v]) => names.includes(k) && v !== undefined && v !== null),
    );
    if (Object.keys(given).length === 0) {
      return;
    }
    let parsed: EntityDocument;
    try {
      parsed = parseInput<EntityDocument>(given, this._inputDtoOf());
    } catch (e) {
      if (!(e instanceof ValidationError)) {
        throw e;
      }
      for (const field of issues.addPipeline(e)) {
        Reflect.deleteProperty(doc, field);
      }
      return;
    }
    for (const name of Object.keys(given)) {
      doc[name] = parsed[name];
    }
  }

  /** Every field of the entity optional, as the input pipeline checks a write (`_typed`). */
  private _inputDtoOf(): DtoClass {
    this._inputDto ??= PartialType(this.cls as DtoClass<EntityDocument>);
    return this._inputDto;
  }

  /**
   * The params of the 422 of a write whose only field errors came from a `before*` hook: the
   * type the input pipeline names in its own 422 (`type`).
   */
  private _issueParams(): ErrorParams {
    return { type: contractNames.nameOf(this._inputDtoOf()) };
  }

  private _derive(
    doc: EntityDocument,
    current: EntityDocument | undefined,
    changed: readonly string[],
  ): void {
    for (const field of this.definition.fields.values()) {
      const rollup = field.rollup;
      if (rollup !== undefined) {
        // A write body never sets a rollup: one on read is not stored, a stored one starts empty
        // and only `refreshRollups` writes it.
        if (
          rollup.when === 'read' ||
          (current !== undefined && current[field.name] === undefined)
        ) {
          Reflect.deleteProperty(doc, field.name);
        } else {
          doc[field.name] =
            current === undefined ? (rollup.fn === 'count' ? 0 : null) : current[field.name];
        }
        continue;
      }
      const derived = field.derived;
      if (derived === undefined) {
        continue;
      }
      if (field.part !== undefined) {
        this._derivePart(doc, current, field, field.part, derived);
        continue;
      }
      const isNew = current === undefined;
      const sourceChanged = derived.from.some((n) => changed.includes(n));
      if (derived.when === 'read') {
        // Computed while an answer is made, never stored; a value in a write body is ignored.
        Reflect.deleteProperty(doc, field.name);
        continue;
      }
      const run =
        (derived.when === 'insert' && isNew) ||
        (derived.when === 'always' && (isNew || sourceChanged)) ||
        (derived.when === 'if-empty' && (doc[field.name] === undefined || doc[field.name] === ''));
      if (run) {
        doc[field.name] = this._compute(field.name, derived, doc);
      } else if (current !== undefined && derived.when === 'insert') {
        doc[field.name] = current[field.name];
      }
    }
  }

  /**
   * `_derive` for a field of a part: a part is written whole, so a value that is not computed
   * again is the stored one, never what the body says; a part the record lacks gets none.
   */
  private _derivePart(
    doc: EntityDocument,
    current: EntityDocument | undefined,
    field: EntityField,
    part: EntityFieldPart,
    derived: DerivedField,
  ): void {
    const { name } = field;
    if (!isObject(fieldPath.get(doc, part.path))) {
      return;
    }
    if (derived.when === 'read') {
      fieldPath.delete(doc, name);
      return;
    }
    const isNew = !isObject(fieldPath.get(current, part.path));
    const given = fieldPath.get(doc, name);
    const run =
      derived.when === 'if-empty'
        ? given === undefined || given === ''
        : isNew ||
          (derived.when === 'always' &&
            derived.from.some(
              (n) => !isDeepStrictEqual(fieldPath.get(current, n), fieldPath.get(doc, n)),
            ));
    const value = run ? this._computeField(field, derived, doc) : fieldPath.get(current, name);
    if (derived.when === 'if-empty' && !run) {
      return;
    }
    if (value === undefined) {
      fieldPath.delete(doc, name);
    } else {
      fieldPath.set(doc, name, value);
    }
  }

  /**
   * Refuses a code (`@Unique({ isCode: true })`) among `names` that has the form of the entity's id,
   * so a related value is always told apart.
   * @throws {InvalidCodeError}.
   */
  private _checkCode(doc: EntityDocument, names: readonly string[]): void {
    const code = this.definition.code;
    const value = code === undefined ? undefined : doc[code];
    if (code !== undefined && names.includes(code) && value !== undefined && value !== null) {
      if (this._isIdForm(value)) {
        throw new InvalidCodeError({ entity: this.definition.fqn, field: code });
      }
    }
  }

  /**
   * Whether a related value has the form of this entity's id: a UUID for `uuid` ids, an integer
   * (or its text) for `counter` ids; every value for given ids, which have no form.
   */
  private _isIdForm(value: unknown): boolean {
    const mode = this._options.ids ?? 'uuid';
    if (mode === 'uuid') {
      return typeof value === 'string' && UUID.test(value);
    }
    if (mode === 'counter') {
      return (
        (typeof value === 'number' && Number.isSafeInteger(value)) ||
        (typeof value === 'string' && INTEGER.test(value))
      );
    }
    return true;
  }

  /**
   * Turns the relation, enum and polymorphic fields among `names` into what is stored. Going in a
   * single value is one object and a list an array (else `InvalidRefError`); an empty single
   * value (`null`) is removed and an empty list is `[]`; a list keeps its order and drops repeated
   * ids. Only the first level's `id` is read (a name sent with it is dropped); it is an id in the
   * form of the target's ids, else a code of the target (read through its code field). The
   * targets are read once each, all at the same time (`_resolve`); a missing record fails the
   * write. A caller's write reads a target it newly relates (not in `previous`) with the target's
   * query filter: a hidden one is not found, like a missing one (finding 05a-02), so a write never
   * tells whether a record the caller cannot see exists. A target the record already held is not
   * checked again, so a write that sends the record back as it is still passes.
   * @throws {InvalidRefError}, {RelationNotFoundError}.
   */
  private async _refs(
    doc: EntityDocument,
    names: readonly string[],
    previous?: EntityDocument,
  ): Promise<void> {
    const def = this.definition;
    const kept = new Set<string>();
    const items = new Map<string, RelatedItem[]>();
    const fields: EntityField[] = [];
    for (const field of def.fields.values()) {
      const isRelated =
        field.relation !== undefined || field.enum !== undefined || field.polymorphic !== undefined;
      const value = fieldPath.get(doc, field.name);
      if (!isRelated || !names.includes(fieldPath.rootOf(field.name)) || value === undefined) {
        continue;
      }
      const before = fieldPath.get(previous, field.name);
      // The write named the top-level field, not this part of it: the ref stays as stored.
      if (field.part !== undefined && isDeepStrictEqual(before, value)) {
        continue;
      }
      const isMany =
        field.relation?.isMany ?? field.enum?.isMany ?? field.polymorphic?.isMany ?? false;
      if (value === null) {
        if (isMany) {
          fieldPath.set(doc, field.name, []);
        } else {
          fieldPath.delete(doc, field.name);
        }
        continue;
      }
      // A polymorphic parent is the URN of its parent, a text (entity-827).
      const isParent = field.polymorphic?.role === 'parent';
      const isShaped = isParent
        ? typeof value === 'string'
        : isMany
          ? Array.isArray(value)
          : isObject(value);
      if (!isShaped) {
        throw new InvalidRefError({ entity: def.fqn, field: field.name });
      }
      const list = (isMany ? value : [value]) as unknown[];
      if (field.enum !== undefined) {
        fieldPath.set(doc, field.name, this._enumRef(field, list, isMany));
        continue;
      }
      fields.push(field);
      for (const item of list) {
        const related = this._related(field, item);
        items.set(related.entity, [...(items.get(related.entity) ?? []), related]);
      }
      const parent = isParent ? polymorphicParents.parse(field, before) : undefined;
      if (parent !== undefined) {
        kept.add(`${parent.entity}\u0000${parent.id}`);
      }
      for (const item of (Array.isArray(before) ? before : [before]) as unknown[]) {
        if (isObject(item) && item['id'] !== undefined && item['id'] !== null) {
          const entity =
            field.relation === undefined
              ? String(item['entity'])
              : entityMeta.of(field.relation.target).fqn;
          kept.add(`${entity}\u0000${scalar(item['id'])}`);
        }
      }
    }
    if (fields.length === 0) {
      return;
    }
    const resolved = new Map(
      await Promise.all(
        [...items].map(
          async ([entity, list]) => [entity, await this._resolve(entity, list, kept)] as const,
        ),
      ),
    );
    for (const field of fields) {
      const isMany = field.relation?.isMany ?? field.polymorphic?.isMany ?? false;
      const value = fieldPath.get(doc, field.name);
      const list = (isMany ? value : [value]) as unknown[];
      const seen = new Set<string>();
      const out: unknown[] = [];
      for (const item of list) {
        const related = this._related(field, item);
        const ref = resolved.get(related.entity)?.get(String(related.value));
        if (ref === undefined) {
          throw new RelationNotFoundError({
            entity: def.fqn,
            field: field.name,
            id: related.value,
          });
        }
        const key = `${related.entity}\u0000${scalar(ref['id'])}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        if (field.polymorphic === undefined) {
          out.push(ref);
        } else if (field.polymorphic.role === 'parent') {
          // Stored with the id, also when the URN named a code.
          out.push(polymorphicParents.urnOf(related.entity, scalar(ref['id'])));
        } else {
          out.push({ entity: related.entity, id: ref['id'] });
        }
      }
      fieldPath.set(doc, field.name, isMany ? out : out[0]);
    }
  }

  /**
   * Turns the file fields among `names` into what is stored (`entityFiles.normalize`) and checks
   * that the files the write gains (not in `before`) exist: one `lookups` of every new id per hook.
   * Claiming them is left to the outbox (`entity.files-changed`), after the write.
   * @throws {InvalidRefError}, {RelationNotFoundError} for a file the hook does not have;
   * {DeveloperError} `leyyo.entity.file-hook-missing`.
   */
  private async _files(
    doc: EntityDocument,
    names: readonly string[],
    before: EntityDocument | undefined,
  ): Promise<void> {
    const def = this.definition;
    const fields = entityFiles
      .fieldsOf(def)
      .filter((f) => names.includes(f.name) && doc[f.name] !== undefined);
    if (fields.length === 0) {
      return;
    }
    entityFiles.assertHooks(def);
    for (const field of fields) {
      const value = entityFiles.normalize(def, field, doc[field.name]);
      if (value === undefined) {
        Reflect.deleteProperty(doc, field.name);
      } else {
        doc[field.name] = value;
      }
    }
    const known = before === undefined ? [] : entityFiles.itemsOf(def, before);
    const gained = entityFiles
      .itemsOf(def, doc)
      .filter((i) => !known.some((k) => k.hook === i.hook && k.id === i.id));
    for (const hook of new Set(gained.map((i) => i.hook))) {
      const items = gained.filter((i) => i.hook === hook);
      const source = lookupSources.file(hook);
      const found = new Set(
        (source === undefined ? [] : await source.lookupsOf(items.map((i) => i.id))).map(
          (p) => p.id,
        ),
      );
      const missing = items.find((i) => !found.has(i.id));
      if (missing !== undefined) {
        throw new RelationNotFoundError({ entity: def.fqn, field: missing.field, id: missing.id });
      }
    }
  }

  /**
   * The `entity.files-changed` event of a write, when it changed the files of the record: keyed by
   * the record's URN with `#files`, so the claims and releases of a record keep their order among
   * themselves without waiting behind its other events while a file hook is down.
   */
  private _filesEvent(
    iso: readonly string[],
    doc: EntityDocument,
    changes: readonly FileChange[],
  ): OutboxDraft | undefined {
    if (changes.length === 0) {
      return undefined;
    }
    const def = this.definition;
    const id = scalar(doc['id']);
    const data: FilesEventData = {
      entity: def.fqn,
      id,
      revision: doc['_revision'] as number,
      ...(def.isolation.length === 0 ? {} : { isolation: this._isolationOf(iso) }),
      owner: { urn: [def.fqn, ...iso].join(':'), id },
      changes,
    };
    return {
      id: randomUUID(),
      topic: ENTITY_TOPICS.filesChanged,
      key: `${this.urn(doc as T)}#files`,
      data,
      dataVersion: 1,
    };
  }

  /**
   * An enum value going in: `{ id }` of a known key; a list without repeated keys.
   * @throws {InvalidRefError}.
   */
  private _enumRef(field: EntityField, list: readonly unknown[], isMany: boolean): unknown {
    const keys = field.enum?.keys ?? [];
    const out: EntityDocument[] = [];
    for (const item of list) {
      const id = isObject(item) ? item['id'] : undefined;
      if (typeof id !== 'string' || !keys.includes(id)) {
        throw new InvalidRefError({ entity: this.definition.fqn, field: field.name });
      }
      if (!out.some((o) => o['id'] === id)) {
        out.push({ id });
      }
    }
    return isMany ? out : out[0];
  }

  /**
   * A related value going in: its entity (the relation's target, the `entity` of a polymorphic
   * value, or the entity a parent's URN names) and its id or code. A polymorphic value names an
   * entity of its targets (`polymorphicParents.targetsOf`).
   * @throws {InvalidRefError}.
   */
  private _related(field: EntityField, item: unknown): RelatedItem {
    const bad = (): never => {
      throw new InvalidRefError({ entity: this.definition.fqn, field: field.name });
    };
    if (field.polymorphic?.role === 'parent') {
      const parent = polymorphicParents.parse(field, item);
      return parent === undefined ? bad() : { field, entity: parent.entity, value: parent.id };
    }
    if (!isObject(item)) {
      return bad();
    }
    const value = item['id'];
    const isValue =
      (typeof value === 'string' && value !== '') ||
      (typeof value === 'number' && Number.isFinite(value));
    if (!isValue) {
      return bad();
    }
    if (field.relation !== undefined) {
      return { field, entity: entityMeta.of(field.relation.target).fqn, value };
    }
    const entity = item['entity'];
    if (typeof entity !== 'string' || entity === '') {
      return bad();
    }
    if (
      field.polymorphic?.targets !== undefined &&
      !polymorphicParents.targetsOf(field).includes(entity)
    ) {
      return bad();
    }
    return { field, entity, value };
  }

  /**
   * Reads the records the related values of one entity name, once: from the local repository the
   * ids with one `getMany` (in parts, joined with the other reads of the tick) and the codes
   * through the code field; from a `@Remote` every value as an id with one `refsOf`, then
   * what it did not find as a code with one `refsByCode` (when the entity has a code field and
   * the remote the route). Returns the ref of each value found, by the value as sent. In a
   * caller's call a local record that the target's query filter (`read`) hides is left out, unless
   * its `{entity}\u0000{id}` is in `kept` (a target the record already held).
   * @throws {InvalidRefError} for a polymorphic value of an unknown entity or of another
   * isolation; {DeveloperError} `leyyo.entity.no-lookup-source` for a relation without a source.
   */
  private async _resolve(
    entity: string,
    items: readonly RelatedItem[],
    kept: ReadonlySet<string> = new Set(),
  ): Promise<Map<string, EntityDocument>> {
    const first = items[0];
    const values = [...new Set(items.map((i) => String(i.value)))];
    const out = new Map<string, EntityDocument>();
    const local = registry.findByFqn(entity);
    if (local !== undefined) {
      if (first?.field.polymorphic !== undefined && !this._fits(local.definition.isolation)) {
        throw new InvalidRefError({ entity: this.definition.fqn, field: first.field.name });
      }
      const code = local.definition.code;
      const ids = values.filter((v) => code === undefined || local._isIdForm(v));
      const codes = values.filter((v) => !ids.includes(v));
      const [byId, byCode, filter] = await Promise.all([
        local._getMany(ids),
        Promise.all(codes.map((c) => local._findBy(code ?? '', c))),
        this._isCaller() ? local._filter('read') : Promise.resolve(undefined),
      ]);
      const isVisible = (doc: EntityDocument | undefined): doc is EntityDocument =>
        doc !== undefined &&
        (kept.has(`${entity}\u0000${scalar(doc['id'])}`) ||
          local._readable(filter, doc) !== undefined);
      ids.forEach((v, i) => {
        const doc = byId[i];
        if (isVisible(doc)) {
          out.set(v, local.ref(doc));
        }
      });
      codes.forEach((v, i) => {
        const doc = byCode[i];
        if (isVisible(doc)) {
          out.set(v, local.ref(doc));
        }
      });
      return out;
    }
    const source = lookupSources.find(entity);
    if (source === undefined) {
      if (first?.field.polymorphic !== undefined) {
        throw new InvalidRefError({ entity: this.definition.fqn, field: first.field.name });
      }
      throw new DeveloperError(
        'leyyo.entity.no-lookup-source',
        `${this.definition.fqn}.${first?.field.name ?? '?'}: the relation targets ${entity}, which has no repository or remote (lookupSources.remote)`,
        {
          entity: this.definition.fqn,
          field: first?.field.name,
          target: entity,
          hint: 'A relation reads the refs of its target from the local repository or from the remote of the service that owns it.',
          fix: 'Create the target repository in this service, or register the owner: lookupSources.remote(Product, inject(ProductRemote)).',
        },
      );
    }
    const target = first?.field.relation?.target;
    const shape = target === undefined ? {} : entityMeta.ref(target);
    // An id never holds `::`; such a value can only be a code.
    const asIds = values.filter((v) => !v.includes('::'));
    for (const ref of asIds.length === 0 ? [] : await source.refsOf(asIds)) {
      out.set(scalar(ref['id']), this._pick(ref, shape));
    }
    // The owner tells ids and codes apart (only it knows the form of its ids): what was not found
    // as an id is asked for as a code, when the entity has a code field and the remote the route.
    const rest = values.filter((v) => !out.has(v));
    const code = source.code;
    if (rest.length > 0 && code !== undefined && source.refsByCode !== undefined) {
      for (const ref of await source.refsByCode(rest)) {
        const value = ref[code];
        if (typeof value === 'string' && rest.includes(value)) {
          out.set(value, this._pick(ref, shape));
        }
      }
    }
    if (out.size > 0 && this._isBound(source)) {
      // The refs are a read of the service: whether the caller sees the records is asked apart.
      const ids = [...new Set([...out.values()].map((ref) => scalar(ref['id'])))];
      const asked = ids.filter((id) => !kept.has(`${entity}\u0000${id}`));
      const seen = new Set(
        (asked.length === 0 ? [] : await source.lookupsOf(asked)).map((l) => l.id),
      );
      for (const [value, ref] of [...out]) {
        const id = scalar(ref['id']);
        if (asked.includes(id) && !seen.has(id)) {
          out.delete(value);
        }
      }
    }
    return out;
  }

  /** Whether a record of an entity with these isolation names may be related: global, or ours. */
  private _fits(isolation: readonly string[]): boolean {
    const own = this.definition.isolation;
    return (
      isolation.length === 0 ||
      (isolation.length === own.length && isolation.every((n) => own.includes(n)))
    );
  }

  private _pick(value: EntityDocument, shape: RefShape): EntityDocument {
    const out: EntityDocument = { id: value['id'] };
    for (const [name, node] of Object.entries(shape)) {
      const nested = value[name];
      if (Array.isArray(nested)) {
        out[name] = nested.filter(isObject).map((n) => this._pick(n, node.shape));
      } else if (isObject(nested)) {
        out[name] = this._pick(nested, node.shape);
      }
    }
    return out;
  }

  private _uniques(doc: EntityDocument, iso: readonly string[]): UniqueEntry[] {
    const out: UniqueEntry[] = [];
    for (const field of this.definition.fields.values()) {
      const value = fieldPath.get(doc, field.name);
      if (field.unique === undefined || value === undefined || value === null || value === '') {
        continue;
      }
      const withValues = field.unique.with.map((n) => scalar(fieldPath.get(doc, n)));
      const text = scalar(value);
      out.push({
        field: field.name,
        value: this._linkValue(text, withValues),
        key: this._uniqueKey(field.name, iso, [text, ...withValues]),
      });
    }
    return out;
  }

  private async _removeKeys(tx: StoreTransaction, uniques: readonly UniqueEntry[]): Promise<void> {
    const col = this._collection();
    for (const u of this._keyed(uniques)) {
      const read = await tx.get(col, u.key);
      if (read !== undefined) {
        await tx.remove(col, read);
      }
    }
  }

  /**
   * The caller's work of a write that changes nothing: run in a transaction that still finds the
   * record at the revision it was read at, so it never goes with a record changed meanwhile.
   * @throws {RevisionConflictError} When another write came between.
   */
  private async _alongsideOnly(
    key: string,
    current: EntityDocument,
    alongside: (tx: StoreTransaction) => Promise<void>,
  ): Promise<void> {
    const col = this._collection();
    await this._transaction(async (tx) => {
      const read = await tx.get(col, key);
      if (read === undefined || read.value['_revision'] !== current['_revision']) {
        throw new RevisionConflictError({
          entity: this.definition.fqn,
          id: String(current['id']),
          ...this._revisionParam(read?.value['_revision']),
        });
      }
      await alongside(tx);
    });
  }

  /**
   * Runs the work in a transaction. A store that buffers its writes (DynamoDB) reports a taken key
   * only when it commits, after `_claim` returned; that conflict is mapped to its field here.
   */
  private async _transaction(work: (tx: StoreTransaction) => Promise<void>): Promise<void> {
    const running = entityTransactions.current();
    if (running !== undefined) {
      await this._joinedWrite(running, work);
      return;
    }
    let claims = new Map<string, string>();
    try {
      await this._store().transaction(async (tx) => {
        claims = new Map();
        this._claims.set(tx, claims);
        await work(tx);
      });
    } catch (e) {
      throw this._claimConflict(e, claims) ?? e;
    }
  }

  /**
   * Runs the work of a write in the transaction of the call (`repositories.transaction`), which
   * commits or rolls back with the other writes of the call. A write that fails ends the
   * transaction: it rolls back with that error, also when the caller's work catches it.
   * @throws {DeveloperError} `leyyo.entity.transaction.other-store` for a repository of another
   * store, `leyyo.entity.transaction.ended` for a write after the transaction's end.
   */
  private async _joinedWrite(
    unit: EntityUnit,
    work: (tx: StoreTransaction) => Promise<void>,
  ): Promise<void> {
    const store = this._store();
    if (unit.store !== store) {
      entityTransactions.refuseStore(unit, store, this.definition.fqn);
    }
    unit.assertOpen(this.definition.fqn);
    let claims = this._claims.get(unit.tx);
    if (claims === undefined) {
      const own = new Map<string, string>();
      claims = own;
      this._claims.set(unit.tx, own);
      // A store that buffers its writes reports a taken key when the transaction commits.
      unit.onCommitError((e) => this._claimConflict(e, own));
    }
    try {
      await work(unit.tx);
    } catch (e) {
      const error = this._claimConflict(e, claims) ?? e;
      unit.fail(error);
      throw error;
    }
  }

  /** A taken key of a transaction as the conflict of the field that claimed it, else `undefined`. */
  private _claimConflict(e: unknown, claims: ReadonlyMap<string, string>): unknown {
    const field =
      e instanceof StoreExistsError
        ? (this._indexField(e) ?? claims.get(String(e.params['key'])))
        : undefined;
    return field === undefined
      ? undefined
      : new UniqueConflictError({ entity: this.definition.fqn, field });
  }

  /** Inserts a key that a field claims (the record's own key claims `id`) inside a transaction. */
  private async _claim(
    tx: StoreTransaction,
    col: StoreCollection,
    key: string,
    value: StoreValue,
    field: string,
  ): Promise<void> {
    this._claims.get(tx)?.set(key, field);
    await tx.insert(col, key, value).catch((e: unknown) => this._conflict(e, field));
  }

  /** A taken key or unique value as the conflict of its field: the index's, else `field`. */
  private _conflict(e: unknown, field: string): never {
    if (e instanceof StoreExistsError) {
      throw new UniqueConflictError({
        entity: this.definition.fqn,
        field: this._indexField(e) ?? field,
      });
    }
    throw e;
  }

  /**
   * Whether the store keeps unique values itself (`hasUniqueIndexes`): then the unique indexes of
   * `entitySchema` do, made by `leyyo run entity.schema`, and no key documents are written.
   */
  private _hasUniqueIndexes(): boolean {
    return this._store().capabilities.hasUniqueIndexes;
  }

  /** The unique values that need key documents: none where the store has unique indexes. */
  private _keyed(uniques: readonly UniqueEntry[]): UniqueEntry[] {
    return uniques.length === 0 || this._hasUniqueIndexes() ? [] : [...uniques];
  }

  /** The field of the unique index a write broke, when it is one of the records'. */
  private _indexField(e: StoreExistsError): string | undefined {
    const index = e.params['index'];
    if (typeof index !== 'string') {
      return undefined;
    }
    this._uniqueIndexes ??= new Map(entitySchema.uniques(this).map((u) => [u.index.name, u.field]));
    return this._uniqueIndexes.get(index);
  }

  /**
   * The id of the live record whose unique field has the value (and its `with` fields theirs, in
   * their order), read through its key document.
   */
  private async _idByKey(
    iso: readonly string[],
    field: string,
    texts: readonly string[],
  ): Promise<string | undefined> {
    const keyDoc = await this._recordAt(this._uniqueKey(field, iso, texts));
    return keyDoc === undefined ? undefined : String(keyDoc.value['id']);
  }

  /**
   * The id of the live record whose unique field has the value, read by a query on the field and
   * its `with` fields (the values in their order; its unique index answers it); a ref is found
   * by its id.
   */
  private async _idByIndex(
    iso: readonly string[],
    field: string,
    values: readonly unknown[],
  ): Promise<string | undefined> {
    this._uniquePaths ??= new Map(
      entitySchema.uniques(this).map((u) => [u.field, [u.path, ...u.withPaths]]),
    );
    const paths = this._uniquePaths.get(field) ?? [field];
    const where: StoreWhere[] = [];
    for (const [at, value] of values.entries()) {
      const raw = isObject(value) && value['id'] !== undefined ? value['id'] : value;
      if (!['string', 'number', 'boolean'].includes(typeof raw)) {
        return undefined;
      }
      where.push({
        path: paths[at] ?? field,
        op: 'eq',
        values: [raw as string | number | boolean],
      });
    }
    const [found] = await this._collection().find({
      where: [...this._baseWhere(iso), ...where],
      limit: 1,
      isConsistent: true,
    });
    return found === undefined ? undefined : scalar(found.value['id']);
  }

  /** The answer of the query filter for a read of this entity in the active call. */
  private _filter(use: QueryUse): Promise<QueryFilterAnswer> {
    return queryFilters.isSet
      ? queryFilters.ask({ cls: this.cls, entity: this.definition.fqn, use })
      : Promise.resolve(undefined);
  }

  /**
   * Refuses an action the state of the record does not allow (`actionsOf`).
   * @throws {RecordActionDeniedError}
   */
  /**
   * Refuses a change that moves a field with `@Transitions` of `@leyyo/core` along a transition
   * its map does not have, from the stored state to the new one; clearing a stored state is no
   * transition. A field without a stored state takes any state (doc-203).
   * @throws {StateTransitionDeniedError}
   */
  private _checkTransitions(
    id: string | number,
    current: EntityDocument,
    patch: EntityDocument,
    unset: readonly string[],
  ): void {
    for (const [field, map] of this._transitions()) {
      const from = fieldPath.get(current, field);
      const root = fieldPath.rootOf(field);
      const isCleared = unset.includes(root);
      if (typeof from !== 'string' || (!isCleared && !Object.hasOwn(patch, root))) {
        continue;
      }
      const to = isCleared ? undefined : fieldPath.get(patch, field);
      if (to === from) {
        continue;
      }
      if (typeof to !== 'string' || !(map[from] ?? []).includes(to)) {
        throw new StateTransitionDeniedError({
          entity: this.definition.fqn,
          id,
          field,
          from,
          to: typeof to === 'string' ? to : '(none)',
        });
      }
    }
  }

  /** The fields with `@Transitions` and their maps, read once. */
  private _transitions(): ReadonlyMap<string, TransitionMap> {
    if (this._transitionMaps === undefined) {
      const maps = new Map<string, TransitionMap>();
      const read = (cls: AnyClass, prefix: string): void => {
        for (const spec of fieldsOf(cls)) {
          const rule = spec.validators.find((v) => v.spec.fqn === 'leyyo.core.Transitions');
          if (rule !== undefined) {
            maps.set(`${prefix}${spec.name}`, rule.options as TransitionMap);
          }
        }
      };
      read(this.cls, '');
      for (const part of entityParts.read(this.cls)) {
        read(part.cls, `${part.path}.`);
      }
      this._transitionMaps = maps;
    }
    return this._transitionMaps;
  }

  private _checkState(action: string, doc: T): void {
    if (this.actionsOf !== undefined && !this.actionsOf(doc, [action]).includes(action)) {
      throw new RecordActionDeniedError({ entity: this.definition.fqn, id: doc['id'], action });
    }
  }

  /** The record when the answer of the query filter lets the call read it. */
  private _readable(filter: QueryFilterAnswer, doc: T | undefined): T | undefined {
    if (doc === undefined || filter === undefined) {
      return doc;
    }
    return filter !== 'none' && storeMatcher.matches(doc, filter) ? doc : undefined;
  }

  /**
   * Refuses a write whose record, as it would be stored, the answer of the query filter (`write`)
   * does not let the call act on: an insert outside the caller's reach, or an update moving a
   * record out of it.
   * @throws {RecordOutOfReachError}
   */
  private _keepInReach(filter: QueryFilterAnswer, doc: EntityDocument): void {
    if (this._readable(filter, doc as T) === undefined) {
      throw new RecordOutOfReachError({ entity: this.definition.fqn, id: doc['id'] });
    }
  }

  private _baseWhere(iso: readonly string[]): StoreCondition[] {
    const where: StoreCondition[] = this.definition.isolation.map((name, i) => ({
      path: `${name}.id`,
      op: 'eq',
      values: [iso[i] ?? ''],
    }));
    return [...where, ...this._liveWhere()];
  }

  /**
   * The conditions of live records: only records have a revision (unique key documents and
   * counters share the collection), and none is in the trash.
   */
  private _liveWhere(): StoreCondition[] {
    return [
      { path: '_revision', op: 'not-undefined' },
      { path: '_trashId', op: 'undefined' },
    ];
  }

  /**
   * The store condition of a filter. A path through the elements of a list, `tags[].id`, is a
   * condition on one element (`StoreAny`): `{ any: 'tags', where: [{ path: 'id', ... }] }`, so
   * `tags[].id in [a, b]` matches a record with a tag `a` or `b`; lists in lists nest
   * (`lines[].parts[].sku`). Every store runs it natively.
   */
  private _conditionOf(
    name: string,
    op: FilterOp,
    values: readonly unknown[] | undefined,
    iso?: readonly string[],
  ): StoreWhere {
    const def = this.definition;
    if (
      def.fields.get(name)?.flags.isEncryptedSearchable === true &&
      !op.endsWith('null') &&
      !op.endsWith('undefined')
    ) {
      // A searchable encrypted field is found by its blind index, in the caller's isolation.
      const where =
        iso === undefined ? undefined : encryptedFields.blindWhere(def, iso, name, op, values);
      if (where === undefined) {
        throw new FilterFieldError({ entity: def.fqn, field: name, use: 'filter' });
      }
      return where;
    }
    return this._nestedCondition(name, op, values, this._isRegexField(name));
  }

  /** `_conditionOf` below a list path; the root field decided whether a regex is allowed. */
  private _nestedCondition(
    name: string,
    op: FilterOp,
    values: readonly unknown[] | undefined,
    isRegex: boolean,
  ): StoreWhere {
    const at = name.indexOf('[].');
    if (at < 0) {
      return {
        path: name,
        op,
        ...(values === undefined ? {} : { values: values as readonly StoreScalar[] }),
        // `filterCheck` let a regular expression through only on such a field.
        ...(isRegex && op.endsWith('matches') ? { isRegexAllowed: true } : {}),
      };
    }
    return {
      any: name.slice(0, at),
      where: [this._nestedCondition(name.slice(at + 3), op, values, isRegex)],
    };
  }

  /** The window of a list or a report, corrected into range (`LIMIT`); see `ListWindow`. */
  private _window(window: ListWindow): { limit: number; offset: number } {
    const { limit, offset } = window;
    return {
      limit:
        limit === undefined || !Number.isFinite(limit)
          ? LIMIT.default
          : Math.min(LIMIT.max, Math.max(LIMIT.min, Math.trunc(limit))),
      offset:
        offset === undefined || !Number.isFinite(offset)
          ? 0
          : Math.min(LIMIT.maxOffset, Math.max(0, Math.trunc(offset))),
    };
  }

  /** What `filterCheck` asks of the fields of a filter: regular expressions and types. */
  private _fieldPolicy(): FilterFieldPolicy {
    return {
      isRegex: (name) => this._isRegexField(name),
      typeOf: (name) => (SYS_USER_PATHS.has(name) ? 'text' : filterCheck.typeOf(this.cls, name)),
    };
  }

  /** Whether `matches` takes a regular expression on the field (`@Filterable({ isRegex: true })`). */
  private _isRegexField(name: string): boolean {
    return this._fieldAt(name.replaceAll('[]', ''))?.flags.isRegexFilterable === true;
  }

  /**
   * The field a dotted path is in: its first segment, or the field of a part (`@EntityPart`) that
   * the path names or goes into.
   */
  private _fieldAt(path: string): EntityField | undefined {
    const { fields } = this.definition;
    const own = fields.get(fieldPath.rootOf(path));
    if (own !== undefined) {
      return own;
    }
    for (let at = path.length; at > 0; at = path.lastIndexOf('.', at - 1)) {
      const field = fields.get(path.slice(0, at));
      if (field !== undefined) {
        return field;
      }
    }
    return undefined;
  }

  /**
   * Refuses a path a list may not filter, sort or group by: one without `@Filterable` or
   * `@Sortable`, or one the caller may not see (`viewer`, the field rules of a security package),
   * with the same error, so a caller cannot tell a hidden field from one that is not listed.
   * @throws {FilterFieldError}
   */
  private _checkListField(
    field: string,
    use: 'filter' | 'sort' | 'group',
    viewer?: CallerViewer,
  ): void {
    // Only a filter goes through the elements of a list (`tags[].id`); its root field decides.
    if (
      field.includes('[]') &&
      (use !== 'filter' || !LIST_PATH.test(field) || field.endsWith('[]'))
    ) {
      throw new FilterFieldError({ entity: this.definition.fqn, field, use });
    }
    let path = field.replaceAll('[]', '');
    let root = path.split('.')[0] ?? path;
    // The parts of a date (`saleDateParts.month`) are listed like the date.
    const date = root.slice(0, -'Parts'.length);
    if (root.endsWith('Parts') && this.definition.dateParts.includes(date)) {
      root = date;
      path = date;
    }
    const flags = this._fieldAt(path)?.flags;
    const ok =
      ALWAYS_LISTABLE.includes(path) ||
      // Found by equality through its blind index (`_conditionOf`), never sorted or grouped.
      (use === 'filter' && path === root && flags?.isEncryptedSearchable === true) ||
      (use === 'filter' && SYS_USER_PATHS.has(path)) ||
      (use === 'sort' ? flags?.isSortable : flags?.isFilterable) === true;
    // A date's parts are hidden with the date.
    if (!ok || viewer?.isVisible(field) === false || viewer?.isVisible(path) === false) {
      throw new FilterFieldError({ entity: this.definition.fqn, field, use });
    }
  }

  /** Whether the entity has `@Encrypted` fields. */
  private _isEncrypted(): boolean {
    return encryptedFields.namesOf(this.definition).length > 0;
  }

  /**
   * A stored document as the code sees it: its encrypted fields unprotected (`@Encrypted`), then
   * upgraded, so upgrades see clear values.
   */
  private _live(doc: EntityDocument): T {
    return this._upgrade(this._opened(doc));
  }

  /** Unprotects the encrypted fields of a stored document; the caller's isolation when it has none. */
  private _opened(doc: EntityDocument): EntityDocument {
    return this._isEncrypted()
      ? this._unreadable(() => encryptedFields.open(this.definition, doc, () => this._iso()))
      : doc;
  }

  /** Runs `work` on one stored record; its error is marked as the record's own (`UNREADABLE`). */
  private _unreadable<R>(work: () => R): R {
    try {
      return work();
    } catch (e) {
      const error = e instanceof Error ? e : BaseError.cast(e);
      UNREADABLE.add(error);
      throw error;
    }
  }

  /** A document as it is written: its encrypted fields protected. */
  private _sealed(doc: EntityDocument): EntityDocument {
    return this._isEncrypted() ? encryptedFields.seal(this.definition, doc) : doc;
  }

  /** Upgrades an older document to the entity's schema version. */
  private _upgrade(doc: EntityDocument): T {
    const { schema, upgrades, fqn } = this.definition;
    const version = (doc['_schema'] as number | undefined) ?? 1;
    if (schema === undefined || version === schema) {
      return doc as T;
    }
    if (version > schema) {
      throw new DeveloperError(
        'leyyo.entity.newer-schema',
        `A record of ${fqn} has schema ${String(version)}, newer than this code (${String(schema)})`,
        {
          entity: fqn,
          version,
          schema,
          hint: 'Records are only upgraded, never downgraded; a newer version was written by a newer deploy of the service.',
          fix: `Deploy the code with schema: ${String(version)} (and its upgrades) to every pod, or roll the records back; never lower the schema of @Entity.`,
        },
      );
    }
    const out = structuredClone(doc);
    this._unreadable(() => {
      for (let v = version + 1; v <= schema; v++) {
        upgrades?.[v]?.(out);
      }
    });
    out['_schema'] = schema;
    return out as T;
  }

  private _text(value: unknown): string | undefined {
    if (typeof value === 'string') {
      return value;
    }
    if (!isObject(value)) {
      return undefined;
    }
    const language = entityContext.language();
    const found =
      (language === undefined ? undefined : value[language]) ??
      value['en'] ??
      Object.values(value)[0];
    return typeof found === 'string' ? found : undefined;
  }

  /** Reads a record of the isolation; see `_fetch`. */
  private async _load(iso: readonly string[], id: string): Promise<T | undefined> {
    return (await this._fetch(iso, [id])).get(id) as T | undefined;
  }

  /**
   * Reads records of the isolation: what the call's memo holds from there, the rest through the
   * reads of the tick (`_enqueue`); the memo of the call keeps them for the rest of the call. An
   * id no record can have (empty, or with `::`, e.g. from a route) is missing.
   */
  private async _fetch(
    iso: readonly string[],
    ids: readonly string[],
    broken?: Map<string, unknown>,
  ): Promise<Map<string, EntityDocument | undefined>> {
    const col = this._collection();
    const unit = this._unit();
    if (unit !== undefined) {
      return this._fetchIn((key) => unit.tx.get(col, key), iso, ids, broken);
    }
    if (entityTransactions.isJoined(this._store())) {
      return this._fetchIn((key) => col.get(key), iso, ids, broken);
    }
    const memo = this._memo();
    const out = new Map<string, EntityDocument | undefined>();
    const misses: string[] = [];
    for (const id of ids) {
      if (!this._isId(id)) {
        out.set(id, undefined);
        continue;
      }
      const key = this._memoKey(iso, id);
      if (memo?.has(key) === true) {
        const doc = memo.get(key);
        out.set(id, doc === undefined ? undefined : structuredClone(doc));
      } else if (!misses.includes(id)) {
        misses.push(id);
      }
    }
    if (misses.length > 0) {
      const read = await this._enqueue(iso, misses);
      for (const id of misses) {
        const doc = this._readOf(id, read.get(id), broken);
        // The read is shared with every caller that asked meanwhile: each gets a copy of its own.
        out.set(id, doc === undefined ? undefined : structuredClone(doc));
        // Left out for this caller only: a later `get` of the call throws its error.
        if (broken?.has(id) === true) {
          continue;
        }
        memo?.set(this._memoKey(iso, id), doc === undefined ? undefined : structuredClone(doc));
      }
    }
    return out;
  }

  /**
   * Reads records of the isolation inside the transaction of the call (`repositories.transaction`,
   * or one of the database the store joins): through the transaction, so a record it wrote is read as written; never the memo, the cache or
   * the reads of the tick, which other calls share and which would keep a value that rolls back.
   */
  private async _fetchIn(
    read: (key: string) => Promise<StoreRecord | undefined>,
    iso: readonly string[],
    ids: readonly string[],
    broken: Map<string, unknown> | undefined,
  ): Promise<Map<string, EntityDocument | undefined>> {
    const out = new Map<string, EntityDocument | undefined>();
    for (const id of ids) {
      if (out.has(id)) {
        continue;
      }
      const record = this._isId(id) ? await read(this._docKey(iso, id)) : undefined;
      out.set(
        id,
        record === undefined || record.value['_trashId'] !== undefined
          ? undefined
          : this._readOf(id, this._tryLive(record.value), broken),
      );
    }
    return out;
  }

  /** The live form of a stored record, or its own failure. */
  private _tryLive(doc: EntityDocument): T | FailedRecord {
    try {
      return this._live(doc);
    } catch (e) {
      return new FailedRecord(e);
    }
  }

  /**
   * The record of a read, for one caller: its failure is thrown to the caller that asked for it;
   * with `broken` one that cannot be read is put there instead, as missing.
   */
  private _readOf(
    id: string,
    read: ReadRecord,
    broken: Map<string, unknown> | undefined,
  ): EntityDocument | undefined {
    if (!(read instanceof FailedRecord)) {
      return read;
    }
    if (broken === undefined || !this._isUnreadable(read.error)) {
      throw read.error;
    }
    broken.set(id, read.error);
    return undefined;
  }

  private _isUnreadable(e: unknown): boolean {
    return typeof e === 'object' && e !== null && UNREADABLE.has(e);
  }

  /** One line for the records a read left out, with their ids. */
  private _logUnreadable(broken: ReadonlyMap<string, unknown> | undefined): void {
    const [error] = broken?.values() ?? [];
    if (broken !== undefined && broken.size > 0) {
      log.error('stored records cannot be read; they are left out', {
        entity: this.definition.fqn,
        ids: [...broken.keys()],
        error,
      });
    }
  }

  /**
   * The transaction of the call (`repositories.transaction`) when it runs on the store of this
   * repository, else `undefined`: its reads by id and its writes go through it.
   */
  private _unit(): EntityUnit | undefined {
    const unit = entityTransactions.current();
    return unit?.store === this._store() ? unit : undefined;
  }

  /** A stored record by its key: through the transaction of the call when there is one. */
  private async _recordAt(key: string): Promise<StoreRecord | undefined> {
    const col = this._collection();
    const unit = this._unit();
    return unit === undefined ? col.get(key) : unit.tx.get(col, key);
  }

  /**
   * Runs a write of one record with the tries of `RevisionSettings`, a random wait between them.
   * Two failures are tried again: another write that came between the read and the write
   * (`RevisionConflictError`), unless the caller named the revision it read (`isConditional`: the
   * conflict is the answer then), and the store's own abort of the write (`StoreAbortedError` of
   * `@leyyo/record`: a deadlock, a serialization failure, an aborted transaction; nothing of the
   * write was kept), also for a write with a revision, since the abort says nothing about the
   * record. The same for another record the work alongside read and wrote in the transaction, which
   * another write changed in between (`StoreChangedError`; Firestore and MongoDB abort there). After
   * the last try the error comes out as it is: a `RevisionConflictError`, or the
   * `StoreAbortedError` with the driver's error as its cause. Never inside a transaction of the
   * call (`_conflictRetries`): the caller owns it.
   */
  private async _retried<R>(
    id: string | number | undefined,
    isConditional: boolean,
    message: string,
    once: () => Promise<R>,
  ): Promise<R> {
    const retry = settings.get(RevisionSettings);
    const run = retryTool.run(once, {
      times: this._conflictRetries(retry.conflictRetries),
      delayMs: Math.max(0, Math.trunc(retry.retryDelayMs)),
      maxDelayMs: Math.max(0, Math.trunc(retry.maxRetryDelayMs)),
      jitter: 'full',
      isRetryable: (e) =>
        e instanceof StoreAbortedError ||
        // A record of the work alongside; one of this repository came out as a revision conflict.
        e instanceof StoreChangedError ||
        (!isConditional && e instanceof RevisionConflictError),
      onRetry: ({ attempt, delayMs, error }) => {
        log.debug(message, {
          entity: this.definition.fqn,
          id,
          attempt,
          delayMs,
          isAbort: error instanceof StoreAbortedError,
        });
      },
    });
    return id === undefined ? run : this._forgetting(id, run);
  }

  /**
   * Waits for a write of the record. When it fails because the record is not what the call read
   * (another write came between, the record is gone or its id is taken), the record is forgotten as
   * after a write that succeeded, so the call that reads it again and tries again gets the record
   * as it is now, not the one that just lost. A conflict that names the current revision retires an
   * older copy in the shared cache too: the clear of the other write may still be on its way. Not
   * inside a transaction of the call, whose own revision may roll back.
   */
  private async _forgetting<R>(id: string | number, write: Promise<R>): Promise<R> {
    try {
      return await write;
    } catch (e) {
      if (READ_AGAIN.some((c) => e instanceof c)) {
        const iso = this._iso();
        this._forget(iso, String(id));
        const revision = e instanceof RevisionConflictError ? e.params['revision'] : undefined;
        if (
          e instanceof RevisionConflictError &&
          typeof revision === 'number' &&
          e.params['entity'] === this.definition.fqn &&
          String(e.params['id']) === String(id) &&
          this._unit() === undefined &&
          !entityTransactions.isJoined(this._store())
        ) {
          await this._invalidateNow(iso, String(id), revision, []);
        }
      }
      throw e;
    }
  }

  /**
   * How often a write that met another write is tried again: never inside a transaction of the
   * call, whose first failed write rolls it back, nor in one of the database the store joins,
   * where what the failed try wrote stays until its end.
   */
  private _conflictRetries(configured: number): number {
    return entityTransactions.current() === undefined && !entityTransactions.isJoined(this._store())
      ? Math.max(0, Math.trunc(configured))
      : 0;
  }

  /**
   * Joins the reads of one tick: every id asked for in the isolation before the tick ends is read
   * in one batch (`_read`). The batch is flushed after the promise jobs of the tick, like a data
   * loader.
   */
  private _enqueue(
    iso: readonly string[],
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, ReadRecord>> {
    const isoKey = iso.join('::');
    let batch = this._batches.get(isoKey);
    if (batch === undefined) {
      const wanted = new Set<string>();
      const result = new Promise<void>((resolve) => {
        void Promise.resolve().then(() => {
          process.nextTick(resolve);
        });
      }).then(() => {
        this._batches.delete(isoKey);
        return this._read(iso, [...wanted]);
      });
      batch = { ids: wanted, result };
      this._batches.set(isoKey, batch);
    }
    for (const id of ids) {
      batch.ids.add(id);
    }
    return batch.result;
  }

  /**
   * Reads records of the isolation: the cache (one read), then the store for the rest (one read per
   * part), with negative entries for missing ones and one store read per key at a time in the
   * process.
   */
  private async _read(
    iso: readonly string[],
    rest: readonly string[],
  ): Promise<Map<string, ReadRecord>> {
    const out = new Map<string, ReadRecord>();
    const cacheKeys = rest.map((id) => this._cacheKey(iso, '@', id));
    const cached = await this._cacheGetMany(cacheKeys);
    const unread: string[] = [];
    const waits: Promise<void>[] = [];
    // A record whose upgrade throws ends the read here: the joined flights taken so far are
    // observed first, so none of them rejects unobserved.
    this._observeOnThrow(waits, () => {
      rest.forEach((id, index) => {
        const key = cacheKeys[index] ?? '';
        // The cache holds a copy from before a write it did not hear of: the store is read until
        // the clear is done again.
        const value = this._isLost(key) ? undefined : cached[index];
        // A text that cannot be read is a miss, like no text.
        const doc =
          value === undefined || value === NEGATIVE ? undefined : this._parseCached(key, value);
        if (value === NEGATIVE) {
          out.set(id, undefined);
        } else if (doc !== undefined) {
          out.set(id, doc);
        } else {
          const running = this._flights.get(key);
          if (running === undefined) {
            unread.push(id);
          } else {
            waits.push(running.then((doc) => void out.set(id, doc)));
          }
        }
      });
    });
    if (unread.length > 0) {
      const flight = this._readStore(iso, unread);
      const ones = new Map<string, Promise<ReadRecord>>();
      for (const id of unread) {
        const key = this._cacheKey(iso, '@', id);
        const one = flight.then((m) => m.get(id));
        // A failed read rejects its callers through `flight`; the copies only keep the key busy.
        one.catch(() => undefined);
        this._flights.set(key, one);
        ones.set(key, one);
      }
      waits.unshift(
        flight
          .then((read) => {
            for (const id of unread) {
              out.set(id, read.get(id));
            }
          })
          .finally(() => {
            // Only its own: a write may have dropped it, and a later read started another.
            for (const [key, one] of ones) {
              if (this._flights.get(key) === one) {
                this._flights.delete(key);
              }
            }
          }),
      );
    }
    // Every read is awaited, also when one failed first: a joined read that fails later would
    // otherwise reject with no one listening. The first failure, the own read's before the joined
    // ones, is thrown.
    const settled = await Promise.allSettled(waits);
    for (const result of settled) {
      if (result.status === 'rejected') {
        throw result.reason;
      }
    }
    return out;
  }

  /** Runs `fill`; when it throws, the promises it collected get a handler before the throw goes on. */
  private _observeOnThrow(pending: readonly Promise<unknown>[], fill: () => void): void {
    try {
      fill();
    } catch (e) {
      for (const promise of pending) {
        promise.catch(() => undefined);
      }
      throw e;
    }
  }

  /** Reads records from the store, one key with `get`, more in parts with `getMany`; fills the cache. */
  private async _readStore(
    iso: readonly string[],
    ids: readonly string[],
  ): Promise<Map<string, ReadRecord>> {
    const col = this._collection();
    const keys = ids.map((id) => this._docKey(iso, id));
    const records =
      keys.length === 1
        ? [await col.get(keys[0] ?? '')]
        : (await Promise.all(partsOf(keys).map((part) => col.getMany(part)))).flat();
    const out = new Map<string, ReadRecord>();
    const writes: Promise<void>[] = [];
    // A record that cannot be read fails alone: the others of the batch, which other callers of
    // the tick may have asked for, are answered.
    ids.forEach((id, index) => {
      const [doc, write] = this._fromStore(iso, id, records[index]);
      out.set(id, doc);
      writes.push(write);
    });
    await Promise.all(writes);
    return out;
  }

  /**
   * The live record of a stored record (upgraded), `undefined` for none or a trashed one, and the
   * write that keeps it in the cache under the revision read.
   */
  private _fromStore(
    iso: readonly string[],
    id: string,
    record: StoreRecord | undefined,
  ): [ReadRecord, Promise<void>] {
    const key = this._cacheKey(iso, '@', id);
    if (record === undefined || record.value['_trashId'] !== undefined) {
      // Under the revision read (0 for none), like a record: an insert that
      // retired the key meanwhile wins, so "not found" never outlives the record's arrival.
      const revision = record === undefined ? 0 : (record.value['_revision'] as number);
      return [undefined, this._cacheGuarded(key, NEGATIVE, revision, NEGATIVE_TTL)];
    }
    const doc = this._tryLive(record.value);
    if (doc instanceof FailedRecord) {
      return [doc, Promise.resolve()];
    }
    // A record with encrypted fields is cached as stored, never in clear.
    const cached = this._isEncrypted() ? record.value : doc;
    if (encryptedFields.hasAcceptedClear(this.definition, record.value)) {
      return [doc, Promise.resolve()];
    }
    return [doc, this._cacheGuarded(key, JSON.stringify(cached), doc['_revision'] as number, TTL)];
  }

  /**
   * The request memo of the running call (`asl.memo`): what was read stays for the rest of the
   * call. None outside a call and in the long-lived `app` context of the startup.
   */
  private _memo(): Map<string, EntityDocument | undefined> | undefined {
    return asl.isActive && asl.kind !== 'app' ? asl.memo(MEMO, () => new Map()) : undefined;
  }

  private _memoKey(iso: readonly string[], id: string): string {
    return `${this.definition.fqn}\u0000${entityNames.isolationKey(iso)}\u0000${id}`;
  }

  /**
   * After a write of this process: the call's memo and the local lookup cache forget the record, and
   * a store read of it that started before the write is no longer joined: a read after the write
   * reads the store itself.
   */
  private _forget(iso: readonly string[], id: string): void {
    this._memo()?.delete(this._memoKey(iso, id));
    this._flights.delete(this._cacheKey(iso, '@', id));
    lookupCache.clear(this.definition.fqn, entityNames.isolationKey(iso), id);
  }

  /**
   * After a write: the record's key remembers the new revision; its links and negatives go. A clear
   * the unavailable cache refused is kept and done again when the cache answers (`_lose`).
   */
  private async _invalidate(
    iso: readonly string[],
    id: string,
    revision: number,
    uniques: readonly UniqueEntry[],
  ): Promise<void> {
    await this._committed(iso, id, () => this._invalidateNow(iso, id, revision, uniques));
  }

  /**
   * Runs the cache work of a write once the write is committed: at once, or, inside a transaction
   * of the call (`repositories.transaction`, or one of the database its store joins), after its
   * commit and never after a rollback; until then only the process forgets the record (`_forget`), so the caches never learn a revision
   * that rolls back. From the commit until the work ended this process reads the record from
   * the store (`_isLost`), so the caller never reads its own committed write stale.
   */
  private async _committed(
    iso: readonly string[],
    id: string,
    work: () => Promise<void>,
  ): Promise<void> {
    this._forget(iso, id);
    const key = this._cacheKey(iso, '@', id);
    let endLookup: (() => void) | undefined;
    await entityTransactions.afterCommit(this._store(), {
      kind: 'clear',
      begin: () => {
        this._forget(iso, id);
        this._clearing.set(key, (this._clearing.get(key) ?? 0) + 1);
        endLookup = lookupCache.beginClear(this.definition.fqn, entityNames.isolationKey(iso), id);
      },
      run: async () => {
        try {
          await work();
        } finally {
          const left = (this._clearing.get(key) ?? 1) - 1;
          if (left > 0) {
            this._clearing.set(key, left);
          } else {
            this._clearing.delete(key);
          }
          endLookup?.();
        }
      },
    });
  }

  /** The cache work of `_invalidate`, now. */
  private async _invalidateNow(
    iso: readonly string[],
    id: string,
    revision: number,
    uniques: readonly UniqueEntry[],
  ): Promise<void> {
    this._forget(iso, id);
    const isLookup = !(await sharedLookupCache.retire(
      this.definition.fqn,
      entityNames.isolationKey(iso),
      id,
    ));
    const conn = this._cache();
    const links = uniques.map((u) =>
      this._cacheKey(iso, `#${encodeURIComponent(u.field)}`, u.value),
    );
    const isRecord =
      conn !== undefined &&
      !(await this._cacheWrite(async () => {
        await conn.retire(this._cacheKey(iso, '@', id), revision, TTL);
        // One atomic command on Redis: the reference with every link it holds, and the links of
        // the new values (their entries of "not found").
        await conn.purge([this._cacheKey(iso, '$', id)], links);
      }));
    if (isRecord || isLookup) {
      this._lose({ iso, id, revision, links, isRecord, isLookup });
    }
  }

  /**
   * Whether the cache may hold the record from before a write of this process: a clear of its key
   * runs or waits, or some were dropped past `lostMax` (then no key is known to be clean).
   */
  private _isLost(key: string): boolean {
    return (
      this._lostDropped > 0 || this._clearing.has(key) || this._lost.get(key)?.isRecord === true
    );
  }

  /**
   * Keeps a clear the unavailable cache refused, merged with one kept for the record before, as the
   * newest; past `EntityCacheSettings.lostMax` the oldest are dropped and counted.
   */
  private _lose(lost: LostClear): void {
    const key = this._cacheKey(lost.iso, '@', lost.id);
    const before = this._lost.get(key);
    const revisions = [before?.revision, lost.revision].filter((r) => r !== undefined);
    this._lost.delete(key);
    this._lost.set(key, {
      iso: lost.iso,
      id: lost.id,
      revision: revisions.length === 0 ? undefined : Math.max(...revisions),
      links: [...new Set([...(before?.links ?? []), ...lost.links])],
      isRecord: lost.isRecord || before?.isRecord === true,
      isLookup: lost.isLookup || before?.isLookup === true,
    });
    const max = Math.max(1, settings.get(EntityCacheSettings).lostMax);
    for (const oldest of this._lost.keys()) {
      if (this._lost.size <= max) {
        break;
      }
      this._lost.delete(oldest);
      this._lostDropped++;
    }
    const waiting = (): number => this._lost.size;
    this._lostSource ??= {
      entity: this.definition.fqn,
      get waiting() {
        return waiting();
      },
      replay: () => this._replayNow(),
    };
    lostClears.add(this._lostSource);
  }

  /**
   * Does the lost clears again in the background after a cache call succeeded, at most once per
   * `EntityCacheSettings.replayIntervalMs`: an answer is the first sign that the cache is back.
   */
  private _replay(): void {
    if (
      (this._lost.size === 0 && this._lostDropped === 0) ||
      Date.now() - this._replayedAt < settings.get(EntityCacheSettings).replayIntervalMs
    ) {
      return;
    }
    void this._replayNow();
  }

  /** Does the lost clears again, once at a time; a failure is logged, never thrown. */
  private _replayNow(): Promise<void> {
    this._replayedAt = Date.now();
    this._replaying ??= this._replayLost()
      .catch((e: unknown) => {
        log.warn('lost cache clears could not be done again', BaseError.cast(e), {
          entity: this.definition.fqn,
        });
      })
      .finally(() => {
        this._replaying = undefined;
      });
    return this._replaying;
  }

  /** Does the lost clears again, oldest first, until the cache fails again; logs what it did. */
  private async _replayLost(): Promise<void> {
    const conn = this._cache();
    let replayed = 0;
    let isDown = false;
    for (const [key, lost] of [...this._lost]) {
      let isLookup = lost.isLookup;
      try {
        if (lost.isRecord && conn !== undefined) {
          if (lost.revision !== undefined) {
            await conn.retire(key, lost.revision, TTL);
          }
          await conn.purge(
            [this._cacheKey(lost.iso, '$', lost.id)],
            lost.revision === undefined ? [key, ...lost.links] : lost.links,
          );
        }
        if (isLookup) {
          isLookup = !(await sharedLookupCache.retire(
            this.definition.fqn,
            entityNames.isolationKey(lost.iso),
            lost.id,
          ));
        }
      } catch (e) {
        // A cache that fails is skipped (see `_isCacheSkipped`); the rest waits for its return.
        if (this._isCacheSkipped(e)) {
          isDown = true;
          break;
        }
        throw e;
      }
      // Kept again meanwhile: the newer one waits for the next replay.
      if (this._lost.get(key) === lost) {
        this._lost.delete(key);
        if (isLookup) {
          this._lost.set(key, { ...lost, links: [], isRecord: false });
        }
      }
      if (!isLookup) {
        replayed++;
      }
    }
    // While the cache is down no key is known to be clean after a drop (`_isLost`).
    const dropped = isDown ? 0 : this._lostDropped;
    if (!isDown) {
      this._lostDropped = 0;
    }
    const fields = { entity: this.definition.fqn, replayed, dropped, waiting: this._lost.size };
    if (dropped > 0) {
      log.warn(
        'cache clears lost while the cache was unavailable were dropped past lostMax; those records leave the cache with their TTL',
        fields,
      );
    } else if (replayed > 0) {
      log.info('cache clears lost while the cache was unavailable are done again', fields);
    }
  }

  /**
   * Runs a write of the cache; whether it was done. An unavailable cache is `false` (the caller
   * keeps the clear for later), never thrown.
   */
  private async _cacheWrite(call: () => Promise<unknown>): Promise<boolean> {
    const done = await this._cacheCall(async () => {
      await call();
      return true;
    });
    return done === true;
  }

  private async _cacheGetMany(keys: readonly string[]): Promise<(string | undefined)[]> {
    const conn = this._cache();
    if (conn === undefined || keys.length === 0) {
      return keys.map(() => undefined);
    }
    const found =
      keys.length === 1
        ? [await this._cacheCall(() => conn.get(keys[0] ?? ''))]
        : await this._cacheCall(() => conn.getMany(keys));
    return found ?? keys.map(() => undefined);
  }

  private async _cacheGuarded(
    key: string,
    value: string,
    revision: number,
    ttl: number,
  ): Promise<void> {
    const conn = this._cache();
    if (conn !== undefined) {
      await this._cacheCall(() => conn.setIfNewer(key, value, revision, ttl));
    }
  }

  private async _cacheLink(
    iso: readonly string[],
    id: string,
    keys: readonly string[],
  ): Promise<void> {
    const conn = this._cache();
    if (conn !== undefined) {
      // The links hold the full key of the record; the reference keeps them, in one command.
      await this._cacheCall(() =>
        conn.setLinked(
          { target: this._cacheKey(iso, '@', id), links: keys, ref: this._cacheKey(iso, '$', id) },
          TTL,
        ),
      );
    }
  }

  /** The record a link leads to, in one command on Redis; `undefined` without it. */
  private async _cacheFollow(link: string): Promise<string | undefined> {
    const conn = this._cache();
    return conn === undefined ? undefined : this._cacheCall(() => conn.follow(link));
  }

  private async _cacheDelete(keys: readonly string[]): Promise<void> {
    const conn = this._cache();
    if (conn !== undefined && keys.length > 0) {
      await this._cacheCall(() => conn.delete(keys));
    }
  }

  /**
   * Runs a cache call; an unavailable cache only costs a store read. Nothing is logged here: the
   * connection itself tells when it is lost and when it is back, never once per call.
   */
  private async _cacheCall<R>(call: () => Promise<R>): Promise<R | undefined> {
    try {
      const result = await call();
      // The cache answers: the clears it refused while it was down are done again.
      this._replay();
      return result;
    } catch (e) {
      if (this._isCacheSkipped(e)) {
        return undefined;
      }
      throw e;
    }
  }

  /**
   * Whether a failed cache call is skipped as a miss (`cas.1.3`: the cache only keeps copies, the
   * store is the truth): every failure but a `DeveloperError`, a mistake in the code. A cache that
   * is down (503), timed out (504) or busy (429) is skipped silently, since the connection tells
   * its state itself; any other failure (a server error, a conflict, an error of the client
   * library) is logged as a warning.
   */
  private _isCacheSkipped(e: unknown): boolean {
    if (e instanceof DeveloperError) {
      return false;
    }
    if (
      !(e instanceof ServiceUnavailableError) &&
      !(e instanceof GatewayTimeoutError) &&
      !(e instanceof TooManyRequestsError)
    ) {
      log.warn('a cache call failed; it is skipped and the store is read', BaseError.cast(e), {
        entity: this.definition.fqn,
      });
    }
    return true;
  }

  // endregion
}

// The registry finds the repositories declared but not made yet by this base (`makeDeclared`).
registry.useBase(Repo.prototype);
