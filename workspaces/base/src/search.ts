import {
  DeveloperError,
  HookSet,
  isHookTransport,
  testResets,
  type AnyClass,
  type HookAddOptions,
  type HookEmitScope,
  type HookTransport,
} from '@leyyo/core';
import { entityReads, type EntityReadHealth, type EntityReadNeed } from './entity-reads.ts';
import { entityMeta } from './meta.ts';
import type { EntityLifecycleNeed, LifecycleEvent } from './outbox.ts';
import type { RelationKind } from '@leyyo/entity-types';
import type { RelationRole } from '@leyyo/entity-types';

/** Names a record in search: its entity, its id and its isolation values. */
export interface EntityDocumentKey {
  /** The FQN of the entity. */
  readonly entity: string;
  readonly id: string;
  /** The isolation values of the record, by name; missing for a global entity. */
  readonly isolation?: Readonly<Record<string, string>>;
  /**
   * The revision of the record when it left search (`documentDeleted`); a hook keeps it as a
   * tombstone, so a late document of that revision or an older one does not bring the record back.
   * Missing when the sender does not know it.
   */
  readonly revision?: number;
}

/** The search document of a record, sent after each write (`docs/search.md`, section 3). */
export interface EntitySearchDocument extends EntityDocumentKey {
  /** The record's revision; an older document never replaces a newer one. */
  readonly revision: number;
  /** The paths of the `high` fields: `name`, `code`, `brand.name`. */
  readonly high: readonly string[];
  /** The paths of the `middle` fields. */
  readonly middle: readonly string[];
  /**
   * The record's view, its relations as search lookups: `{ id, name, code? }` with `name` in every
   * language the target has.
   */
  readonly data: Readonly<Record<string, unknown>>;
}

/** What a search of ids asks. */
export interface EntityIdSearch {
  /** The FQN of the entity. */
  readonly entity: string;
  /** The caller's isolation values; a document of another tenant is never answered. */
  readonly isolation: Readonly<Record<string, string>>;
  /** The search text, trimmed, 1 to 200 characters. */
  readonly query: string;
  /** `all`: a list search over every text; `suggest`: a lookup search over `high` and `middle`. */
  readonly scope: 'all' | 'suggest';
  /** How many ids at most, 1 to 1000. */
  readonly limit: number;
  /**
   * The paths of the search document the caller may not see (the field rules of a security
   * package): a field of the entity (`salaryBand`) or a key of a relation's search lookup
   * (`brand.name`). Whoever answers finds a record only by a text outside these paths and what
   * is below them, so the ids never tell what a hidden field holds, and says so with
   * `isNarrowed: true` in its answer; an answerer that cannot narrow a search by path answers no
   * ids. Missing when the caller sees every field.
   */
  readonly hidden?: readonly string[];
}

/** What a search of ids found. */
export interface EntityIdSearchResult {
  /** The ids, best first. */
  readonly ids: readonly string[];
  /** Whether more records matched than `ids` holds. */
  readonly more: boolean;
  /**
   * Whether the answerer kept the search outside the `hidden` paths of the request (entity-731).
   * The repository refuses the ids of a search with hidden paths whose answer does not say so (a
   * hook of the application or a server that ignores `hidden`), as they may tell what a hidden
   * field holds: `FilterFieldError` of the `query`. Not needed when the request had no hidden
   * paths.
   */
  readonly isNarrowed?: boolean;
}

/** A relation of a model as `announced` tells a server about it. */
export interface EntityRelationInfo {
  /** The field of the entity. */
  readonly field: string;
  /** The FQN of the target entity. */
  readonly target: string;
  readonly kind: RelationKind;
  readonly role: RelationRole;
  /** The target's field of the relation this side mirrors (`@Inverse`); stored when missing. */
  readonly inverseOf?: string;
}

/** What a history gets of a field, and why it keeps a secret. */
export interface EntityFieldHistory {
  readonly mode: 'never' | 'masked' | 'kept';
  /** The reason of `@KeepHistory`. */
  readonly reason?: string;
}

/** A model as `announced` tells a server about it. */
export interface EntityModelInfo {
  /** The FQN of the entity. */
  readonly entity: string;
  readonly isolation: readonly string[];
  /** The lookup keys and the fields they come from; computed keys are named without a field. */
  readonly lookup: Readonly<Record<string, string | null>>;
  /** The fields of the ref other entities embed. */
  readonly ref: readonly string[];
  /** The relations, stored and inverse, with their kind and role. */
  readonly relations: readonly EntityRelationInfo[];
  /** The search paths by level. */
  readonly search: { readonly high: readonly string[]; readonly middle: readonly string[] };
  readonly filterable: readonly string[];
  readonly sortable: readonly string[];
  /** The fields whose values go in the lifecycle events (`@InEvent`); missing without one. */
  readonly inEvent?: readonly string[];
  /**
   * What a history gets of the fields that say so: `never` (`@IgnoreHistory`, a `@Secret` without a
   * mark), `masked` (`@MaskHistory`) or `kept` with the developer's reason (`@KeepHistory`); missing
   * without one. The values of every other field go there.
   */
  readonly history?: Readonly<Record<string, EntityFieldHistory>>;
}

/** The models of a process, sent at start. */
export interface EntityAnnounced {
  /** The service, its package name without the scope; `undefined` when it has none. */
  readonly service: string | undefined;
  /** The version of the service's package. */
  readonly version: string | undefined;
  readonly models: readonly EntityModelInfo[];
  /**
   * ISO 8601, UTC.
   * @see ISO 8601
   */
  readonly at: string;
}

/**
 * The hook of the entity area (`docs/search.md`): a search index of the process
 * (`searchIndexHook`), a server behind a transport, or the application's own object.
 */
export interface EntityHook {
  /** The models of the process, at start; best-effort. */
  announced?(event: EntityAnnounced): void | Promise<void>;
  /** A record's search document, after it was written; awaited and retried. */
  documentUpserted?(document: EntitySearchDocument): Promise<void>;
  /** A record left search (trashed or removed); awaited and retried. */
  documentDeleted?(key: EntityDocumentKey): Promise<void>;
  /** Answers a search of ids; exactly one attached hook may answer. */
  searchIds?(request: EntityIdSearch): Promise<EntityIdSearchResult>;
  /**
   * The lifecycle events of records the hook's side reads from the outbox (a consumer of the
   * broker the relay publishes to, a handler of the relay): the repositories of the hook's
   * entities write them from the attach on (`{ models }` narrows the entities; without it every
   * entity). It is a declaration, not a callback: the events travel through the outbox relay, in
   * the order of each record. Without a hook that has it (and without a need leyyo derives itself:
   * a relation that marks or cascades, a stored rollup, a feed) no lifecycle event is written.
   */
  readonly lifecycle?: EntityLifecycleNeed;
  /**
   * The hook's side keeps who read what: the repositories of the hook's entities write their reads
   * to the outbox from the attach on (`{entity}.records-read`, `EntityReadsData`), `{}` for each of
   * them. A declaration like `lifecycle`, and a transport declares none; without it no read is kept.
   */
  readonly reads?: EntityReadNeed;
  /**
   * The reads of an entity that wait to be written are in trouble, or out of it: a write failed,
   * reads were lost, or a write works again. Best-effort, whatever the log level is.
   */
  readsHealth?(health: EntityReadHealth): void | Promise<void>;
}

/**
 * What only the packages of leyyo use of the entity hooks (`nam.1.6`). Each takes the FQN of the
 * entity: a model with hooks of its own (`entities.hook(h, { models })`) uses only them, unless a
 * default was attached with `override` (`docs/hooks.md`, section 1.1).
 * @internal
 */
export interface EntityHooksLeyyo {
  /** Whether a hook of the entity takes search documents: one with `documentUpserted`, or a transport. */
  hasDocuments(entity: string): boolean;
  /** Whether a hook of the entity answers searches of ids. */
  hasSearch(entity: string): boolean;
  /**
   * Whether something declared a need of the lifecycle event of the entity: a hook with
   * `lifecycle` (a default, or one of the entity's own; a need adds up, so both count), or a
   * package of leyyo (`needLifecycle`). A transport declares none.
   */
  hasLifecycle(entity: string, event: LifecycleEvent): boolean;
  /** Whether a hook keeps the reads of the entity (`reads`), and the code is not inside `withoutReads`. */
  hasReads(entity: string): boolean;
  /** Whether a declared need of the entity keeps a history (`hasValues`). */
  hasHistory(entity: string): boolean;
  /**
   * A package of leyyo reads lifecycle events of an entity (its FQN) from now on, until the
   * returned function is called: the one way a package declares its need, as an application does
   * with `entities.hook({ lifecycle })`.
   */
  needLifecycle(entity: string, need: EntityLifecycleNeed): () => void;
  /** Whether a hook takes `announced`: the models are built only then. */
  hasAnnounced(): boolean;
  /** Sends the models to every hook, best-effort. */
  announce(event: EntityAnnounced): void;
  /** Sends a search document to the hooks of its entity and waits; rejects when one fails. */
  upserted(document: EntitySearchDocument): Promise<void>;
  /** Tells the hooks of its entity that a record left search and waits; rejects when one fails. */
  deleted(key: EntityDocumentKey): Promise<void>;
  /**
   * Asks the hook of the entity that answers searches.
   * @throws {DeveloperError} `leyyo.entity.no-search` when none answers,
   * `leyyo.entity.search-answered-twice` when several do.
   */
  searchIds(request: EntityIdSearch): Promise<EntityIdSearchResult>;
}

/** Where an entity hook is attached (`docs/hooks.md`, section 1.1). */
export interface EntityHookOptions extends HookAddOptions {
  /**
   * The entity classes this hook belongs to: they send only to their own hooks, the defaults are
   * skipped for them. Without it the hook is a default of every entity.
   */
  readonly models?: readonly AnyClass[];
}

/** The hooks of the entity area: `entities.hook(searchIndexHook(searches.get('main')))`. */
export interface EntityHooks {
  /**
   * Attaches a hook: an `EntityHook`, or a transport whose `send` takes the events on
   * `entity.{event}` and whose `request` answers `entity.search-ids`. Without `models` it is a
   * default of every entity (`override`: also of the models with hooks of their own, which are
   * skipped then); with `models` it belongs to those entities only. Only the application attaches.
   * @throws {DeveloperError} `leyyo.entity.search-answered-twice` when a second hook of the same
   * entities would answer searches (a hook with `searchIds`, or a transport),
   * `leyyo.entity.invalid-hook` for `override` together with `models`; the errors of `attachGuard`.
   */
  hook(value: EntityHook | HookTransport, options?: EntityHookOptions): void;
  /**
   * Runs `work`; the reads inside it are not kept (`EntityHook.reads`): for a route or a job that
   * reads records but shows them to no one, such as a health check or an export of counts.
   */
  withoutReads<T>(work: () => Promise<T>): Promise<T>;
  /**
   * How the reads of each entity this process read are doing (`EntityHook.reads`): how many wait,
   * how long the oldest does, how many writes failed and how many reads were lost since the start.
   */
  readsHealth(): readonly EntityReadHealth[];
  /** Only for tests: forgets every hook. */
  $testReset(): void;
  /**
   * The view for the packages of leyyo.
   * @internal
   */
  readonly $leyyo: EntityHooksLeyyo;
}

/** An attached hook, as the answerer and the document checks see it. */
interface EntityHookEntry {
  readonly value: EntityHook | HookTransport;
  readonly isOverride: boolean;
}

/** Whether a hook answers searches: a transport, or a hook with `searchIds`. */
const answers = (value: EntityHook | HookTransport): boolean =>
  isHookTransport(value) || typeof value.searchIds === 'function';

/** Every lifecycle event, what a need without `events` asks for. */
const LIFECYCLE: readonly LifecycleEvent[] = [
  'record-created',
  'record-updated',
  'record-trashed',
  'record-removed',
];

/** The needs of every entity are kept under this key. */
const EVERY = '*';

/** The declared needs of one entity (or of every entity), summed up. */
interface LifecycleSum {
  readonly events: ReadonlySet<LifecycleEvent>;
  readonly hasValues: boolean;
}

/** Whether a hook takes documents: a transport, or a hook with `documentUpserted`. */
const takesDocuments = (value: EntityHook | HookTransport): boolean =>
  isHookTransport(value) || typeof value.documentUpserted === 'function';

class EntityHooksImpl implements EntityHooks {
  private readonly _defaults = new HookSet<EntityHook>('entity', '@leyyo/entity');
  private _defaultEntries: readonly EntityHookEntry[] = [];
  private readonly _own = new Map<string, HookSet<EntityHook>>();
  private readonly _ownEntries = new Map<string, readonly EntityHookEntry[]>();
  /** The declared lifecycle needs by FQN (`EVERY` for every entity), and their sums. */
  private readonly _needs = new Map<string, readonly EntityLifecycleNeed[]>();
  private readonly _sums = new Map<string, LifecycleSum>();
  /** Who keeps reads: the entities named, and the ones a need of every entity leaves out. */
  private readonly _reads = new Set<string>();
  private readonly _readsOfAll: ReadonlySet<string>[] = [];
  private readonly _view: EntityHooksLeyyo;

  constructor() {
    entityReads.onHealth((health) => {
      this._defaults.$leyyo.emit('readsHealth', () => health, this._scope(health));
    });
    this._view = {
      hasDocuments: (entity) => this._targets(entity).some((e) => takesDocuments(e.value)),
      hasSearch: (entity) => this._targets(entity).some((e) => answers(e.value)),
      hasLifecycle: (entity, event) =>
        this._sums.get(EVERY)?.events.has(event) === true ||
        this._sums.get(entity)?.events.has(event) === true,
      hasReads: (entity) =>
        (this._reads.has(entity) || this._readsOfAll.some((left) => !left.has(entity))) &&
        !entityReads.isOff,
      hasHistory: (entity) =>
        this._sums.get(EVERY)?.hasValues === true || this._sums.get(entity)?.hasValues === true,
      needLifecycle: (entity, need) => this._need(entity, need),
      hasAnnounced: () =>
        [...this._defaultEntries, ...[...this._ownEntries.values()].flat()].some(
          (e) => isHookTransport(e.value) || typeof e.value.announced === 'function',
        ),
      announce: (event) => {
        this._defaults.$leyyo.emit('announced', () => event);
        for (const set of this._own.values()) {
          set.$leyyo.emit('announced', () => event);
        }
      },
      upserted: (document) =>
        this._defaults.$leyyo.deliver('documentUpserted', () => document, this._scope(document)),
      deleted: (key) =>
        this._defaults.$leyyo.deliver('documentDeleted', () => key, this._scope(key)),
      searchIds: (request) => this._searchIds(request),
    };
  }

  get $leyyo(): EntityHooksLeyyo {
    return this._view;
  }

  hook(value: EntityHook | HookTransport, options: EntityHookOptions = {}): void {
    const { models, ...add } = options;
    const entry: EntityHookEntry = { value, isOverride: add.override === true };
    if (models === undefined) {
      this._checkAnswer(value, this._defaultEntries);
      this._defaults.add(value, add);
      this._defaultEntries = [...this._defaultEntries, entry];
      this._needOf(value, [EVERY]);
      return;
    }
    if (entry.isOverride) {
      throw new DeveloperError(
        'leyyo.entity.invalid-hook',
        'A hook of some models cannot override; override is for the defaults',
        {
          models: models.map((m) => m.name),
          hint: 'override makes a default hook win over the models own hooks; a hook of some models is already their own.',
          fix: 'Either entities.hook(hook, { models: [Product] }) or entities.hook(hook, { override: true }), not both options.',
        },
      );
    }
    const fqns = models.map((m) => entityMeta.of(m).fqn);
    for (const fqn of fqns) {
      this._checkAnswer(value, this._ownEntries.get(fqn) ?? []);
    }
    for (const fqn of fqns) {
      let set = this._own.get(fqn);
      if (set === undefined) {
        set = new HookSet<EntityHook>('entity', '@leyyo/entity');
        this._own.set(fqn, set);
      }
      set.add(value, add);
      this._ownEntries.set(fqn, [...(this._ownEntries.get(fqn) ?? []), entry]);
    }
    this._needOf(value, fqns);
  }

  withoutReads<T>(work: () => Promise<T>): Promise<T> {
    return entityReads.without(work);
  }

  readsHealth(): readonly EntityReadHealth[] {
    return entityReads.health();
  }

  $testReset(): void {
    this._reads.clear();
    this._readsOfAll.length = 0;
    this._defaults.$testReset();
    this._defaultEntries = [];
    this._own.clear();
    this._ownEntries.clear();
    this._needs.clear();
    this._sums.clear();
  }

  /** Declares the needs of an attached hook (`lifecycle`, `reads`), if it has one; a transport has none. */
  private _needOf(value: EntityHook | HookTransport, keys: readonly string[]): void {
    if (isHookTransport(value)) {
      return;
    }
    if (value.reads !== undefined) {
      const left = new Set((value.reads.except ?? []).map((m) => entityMeta.of(m).fqn));
      for (const key of keys) {
        if (key === EVERY) {
          this._readsOfAll.push(left);
        } else if (!left.has(key)) {
          this._reads.add(key);
        }
      }
    }
    if (value.lifecycle === undefined) {
      return;
    }
    for (const key of keys) {
      this._need(key, value.lifecycle);
    }
  }

  /** Adds a need of an entity (or of every entity); returns what drops it. */
  private _need(key: string, need: EntityLifecycleNeed): () => void {
    this._needs.set(key, [...(this._needs.get(key) ?? []), need]);
    this._sum(key);
    let isDropped = false;
    return () => {
      if (isDropped) {
        return;
      }
      isDropped = true;
      const left = (this._needs.get(key) ?? []).filter((n) => n !== need);
      if (left.length === 0) {
        this._needs.delete(key);
      } else {
        this._needs.set(key, left);
      }
      this._sum(key);
    };
  }

  /** Sums the needs of a key up again, so a write asks with two map reads. */
  private _sum(key: string): void {
    const needs = this._needs.get(key);
    if (needs === undefined) {
      this._sums.delete(key);
      return;
    }
    this._sums.set(key, {
      events: new Set(needs.flatMap((n) => n.events ?? LIFECYCLE)),
      hasValues: needs.some((n) => n.hasValues === true),
    });
  }

  /** Refuses a second hook that answers searches among the hooks it would join. */
  private _checkAnswer(
    value: EntityHook | HookTransport,
    others: readonly EntityHookEntry[],
  ): void {
    if (answers(value) && others.some((e) => answers(e.value))) {
      throw new DeveloperError(
        'leyyo.entity.search-answered-twice',
        'Only one entity hook may answer searches; one is attached already',
        {
          hint: 'A search returns the ids of one index; two answering hooks among the same targets would give two answers.',
          fix: 'Attach one search hook per scope: entities.hook(searchIndexHook(searches.get(name))) once, or give the others { models: [...] } of their own.',
        },
      );
    }
  }

  /** The scope of an entity's events: its own hooks, if it has any. */
  private _scope(key: { readonly entity: string }): HookEmitScope<EntityHook> {
    const own = this._own.get(key.entity);
    return own === undefined ? {} : { own };
  }

  /** The hooks an entity's events go to, by the rule of `HookSet` (section 1.1). */
  private _targets(entity: string): readonly EntityHookEntry[] {
    const own = this._ownEntries.get(entity) ?? [];
    if (own.length === 0) {
      return this._defaultEntries;
    }
    const overrides = this._defaultEntries.filter((e) => e.isOverride);
    return overrides.length > 0 ? overrides : own;
  }

  private async _searchIds(request: EntityIdSearch): Promise<EntityIdSearchResult> {
    const answerers = this._targets(request.entity).filter((e) => answers(e.value));
    const [first] = answerers;
    if (first === undefined) {
      throw new DeveloperError(
        'leyyo.entity.no-search',
        `No entity hook answers searches of ${request.entity}; attach one with entities.hook(...)`,
        {
          entity: request.entity,
          hint: 'A search text and the lookup search ask a search hook for ids; the entity has @Search fields but no hook answers.',
          fix: "Attach a search hook at startup: entities.hook(searchIndexHook(searches.get('main'))), or a transport to a search server.",
        },
      );
    }
    if (answerers.length > 1) {
      throw new DeveloperError(
        'leyyo.entity.search-answered-twice',
        `Several entity hooks would answer searches of ${request.entity}`,
        {
          entity: request.entity,
          hint: 'A search returns the ids of one index, so one hook answers the searches of an entity.',
          fix: 'Keep one search hook for the entity: its own ({ models: [...] }) or a default; mark one default with { override: true }.',
        },
      );
    }
    const answerer = first.value;
    if (isHookTransport(answerer)) {
      return answerer.request<EntityIdSearchResult>('entity.search-ids', request);
    }
    if (answerer.searchIds === undefined) {
      // Not reached: only hooks with the method answer.
      throw new DeveloperError(
        'leyyo.entity.no-search',
        'The entity hook does not answer searches',
        {
          entity: request.entity,
          hint: 'Internal check: only hooks with searchIds are chosen to answer, so this is never reached.',
          fix: 'This is a bug of leyyo; report it with the stack.',
        },
      );
    }
    return answerer.searchIds(request);
  }
}

/** The hooks of the entity area of the process. */
export const entities: EntityHooks = new EntityHooksImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.entities', () => {
  entities.$testReset();
});
