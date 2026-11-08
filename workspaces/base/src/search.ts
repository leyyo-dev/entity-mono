import {
  DeveloperError,
  HookSet,
  isHookTransport,
  type HookTransport,
  type TransportHookOptions,
  testResets,
} from '@leyyo/core';

/** Names a record in search: its entity, its id and its isolation values. */
export interface EntityDocumentKey {
  /** The FQN of the entity. */
  readonly entity: string;
  readonly id: string;
  /** The isolation values of the record, by name; `{}` for a global entity. */
  readonly isolation: Readonly<Record<string, string>>;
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
   * The record's view, its relations as search pairs: `{ id, name, code? }` with `name` in every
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
  /** `all`: a list search over every text; `suggest`: a pair search over `high` and `middle`. */
  readonly scope: 'all' | 'suggest';
  /** How many ids at most, 1 to 1000. */
  readonly limit: number;
}

/** What a search of ids found. */
export interface EntityIdSearchResult {
  /** The ids, best first. */
  readonly ids: readonly string[];
  /** Whether more records matched than `ids` holds. */
  readonly more: boolean;
}

/** A model as `announced` tells a server about it. */
export interface EntityModelInfo {
  /** The FQN of the entity. */
  readonly entity: string;
  readonly isolation: readonly string[];
  /** The pair keys and the fields they come from; computed keys are named without a field. */
  readonly pair: Readonly<Record<string, string | null>>;
  /** The fields of the portion other entities embed. */
  readonly portion: readonly string[];
  /** The search paths by level. */
  readonly search: { readonly high: readonly string[]; readonly middle: readonly string[] };
  readonly filterable: readonly string[];
  readonly sortable: readonly string[];
}

/** The models of a process, sent at start. */
export interface EntityAnnounced {
  /** The service, its package name without the scope; `undefined` when it has none. */
  readonly service: string | undefined;
  /** The version of the service's package. */
  readonly version: string | undefined;
  readonly models: readonly EntityModelInfo[];
  /** ISO 8601, UTC. */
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
}

/**
 * What only the packages of leyyo use of the entity hooks (`nam.1.6`).
 * @internal
 */
export interface EntityHooksLeyyo {
  /** Whether a hook takes search documents: one with `documentUpserted`, or a transport. */
  readonly hasDocuments: boolean;
  /** Whether a hook answers searches of ids. */
  readonly hasSearch: boolean;
  /** Sends the models, best-effort. */
  announce(event: EntityAnnounced): void;
  /** Sends a search document to every hook and waits; rejects when one fails. */
  upserted(document: EntitySearchDocument): Promise<void>;
  /** Tells every hook a record left search and waits; rejects when one fails. */
  deleted(key: EntityDocumentKey): Promise<void>;
  /**
   * Asks the hook that answers searches.
   * @throws {DeveloperError} `leyyo.entity.no-search` when none answers.
   */
  searchIds(request: EntityIdSearch): Promise<EntityIdSearchResult>;
}

/** The hooks of the entity area: `entities.hook(searchIndexHook(searches.get('main')))`. */
export interface EntityHooks {
  /**
   * Attaches a hook: an `EntityHook`, or a transport whose `send` takes the events on
   * `entity.{event}` and whose `request` answers `entity.search-ids`. Only the application
   * attaches.
   * @throws {DeveloperError} `leyyo.entity.search-answered-twice` when a second hook would answer
   * searches (a hook with `searchIds`, or a transport); the errors of `attachGuard`.
   */
  hook(value: EntityHook | HookTransport, options?: TransportHookOptions): void;
  /** Only for tests: forgets every hook. */
  $testReset(): void;
  /**
   * The view for the packages of leyyo.
   * @internal
   */
  readonly $leyyo: EntityHooksLeyyo;
}

class EntityHooksImpl implements EntityHooks {
  private readonly _set = new HookSet<EntityHook>('entity', '@leyyo/entity');
  private _answerer: EntityHook | HookTransport | undefined;
  private _hasDocuments = false;
  private readonly _view: EntityHooksLeyyo;

  constructor() {
    const hasDocuments = (): boolean => this._hasDocuments;
    const hasSearch = (): boolean => this._answerer !== undefined;
    this._view = {
      get hasDocuments(): boolean {
        return hasDocuments();
      },
      get hasSearch(): boolean {
        return hasSearch();
      },
      announce: (event) => {
        this._set.$leyyo.emit('announced', () => event);
      },
      upserted: (document) => this._set.$leyyo.deliver('documentUpserted', () => document),
      deleted: (key) => this._set.$leyyo.deliver('documentDeleted', () => key),
      searchIds: (request) => this._searchIds(request),
    };
  }

  get $leyyo(): EntityHooksLeyyo {
    return this._view;
  }

  hook(value: EntityHook | HookTransport, options: TransportHookOptions = {}): void {
    const isTransport = isHookTransport(value);
    const answers = isTransport || typeof value.searchIds === 'function';
    if (answers && this._answerer !== undefined) {
      throw new DeveloperError(
        'leyyo.entity.search-answered-twice',
        'Only one entity hook may answer searches; one is attached already',
      );
    }
    this._set.add(value, options);
    if (answers) {
      this._answerer = value;
    }
    if (isTransport || typeof value.documentUpserted === 'function') {
      this._hasDocuments = true;
    }
  }

  $testReset(): void {
    this._set.$testReset();
    this._answerer = undefined;
    this._hasDocuments = false;
  }

  private async _searchIds(request: EntityIdSearch): Promise<EntityIdSearchResult> {
    const answerer = this._answerer;
    if (answerer === undefined) {
      throw new DeveloperError(
        'leyyo.entity.no-search',
        'No entity hook answers searches; attach one with entities.hook(...)',
        { entity: request.entity },
      );
    }
    if (isHookTransport(answerer)) {
      return answerer.request<EntityIdSearchResult>('entity.search-ids', request);
    }
    if (answerer.searchIds === undefined) {
      // Not reached: a hook is taken as the answerer only when it has the method.
      throw new DeveloperError(
        'leyyo.entity.no-search',
        'The entity hook does not answer searches',
        {
          entity: request.entity,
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
