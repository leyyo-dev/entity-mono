# Search (decided, 2026-11-08)

Decided by the user on 2026-11-08 (section 5); written on 2026-11-08 (section 6). The "Search" item of `todo.md` points here. The hooks of
leyyo/common-mono (`docs/hooks.md`) are the base: an entity area gets its own hook interface,
attached like every other one, and a search server that comes later (a Leyyo app, or one the
developer writes) is one of its implementations.

## 1. What search does here

- A list with a `query` (`FilterRequest.query`) and the lookup search (`GET .../lookups?query=`, autosuggest)
  ask the search side for **ids only**, then read the records from the store by those ids with
  the filters, the sort and the paging of the request. Search never answers a list and never sees
  the user's filters.
- The search side holds a **search document** per record, sent by the entity's service after each
  write and removed after trash or remove. It is a projection; the store stays the source.
- Fields have two levels, `high` and `middle`; every other text of the document is low. The lookup
  search looks at `high` and `middle` only (prefix), a list search at every level.
- At most 1000 ids per search, the best ones, with `more` when more matched (`pag.2.7`). Without
  `orderBy`, a list with a `query` keeps the order of the ids (relevance).
- Literals and enums never go to search: their lookup search runs in memory over their values and
  texts.

## 2. Where it can run

The library doesn't pick an engine. The application attaches one of these:

| Mode   | What                                                                                          | Engine                                                                                                            |
| ------ | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Local  | `searchIndexHook(search, { index? })` of `@leyyo/entity` over a connection of `@leyyo/search` | any of its drivers (memory, Meilisearch, OpenSearch, Elastic, Typesense, Postgres, ...), the application's choice |
| Remote | a `HookTransport` (`httpHookTransport`, `brokerHookTransport`, or the application's own)      | whatever the server behind it uses                                                                                |
| Own    | an object implementing `EntityHook`                                                           | the developer's                                                                                                   |

Tests run the shared suite on the memory index of `@leyyo/search` always, and on one real driver
when its keys are set (Meilisearch through `ly-meilisearch` is proposed).

## 3. The hook

```ts
interface EntityHook {
  /** The models of the process, at start: a server keeps a registry of them. */
  announced?(event: EntityAnnounced): void | Promise<void>;
  /** A record's search document, after it was written; awaited and retried (section 4). */
  documentUpserted?(document: EntitySearchDocument): Promise<void>;
  /** A record left search: trashed or removed; awaited and retried. */
  documentDeleted?(key: EntityDocumentKey): Promise<void>;
  /** Answers an id search. Exactly one attached hook may answer. */
  searchIds?(request: EntityIdSearch): Promise<EntityIdSearchResult>;
}

entities.hook(searchIndexHook(searches.get('main')));
entities.hook(transport, { digestKey }); // channels below
```

```ts
interface EntityDocumentKey {
  readonly entity: string; // the FQN; leyyo has no URN
  readonly id: string;
  readonly isolation: Readonly<Record<string, string>>; // {} for a global entity
  readonly revision?: number; // documentDeleted: the revision it left search with
}

interface EntitySearchDocument extends EntityDocumentKey {
  readonly revision: number; // an older one never replaces a newer one
  readonly high: readonly string[]; // paths: 'name', 'code', 'brand.name', 'tags.name'
  readonly middle: readonly string[];
  readonly data: object; // the record's view; relations as search lookups
}

interface EntityIdSearch {
  readonly entity: string;
  readonly isolation: Readonly<Record<string, string>>;
  readonly query: string; // trimmed, 1..200 characters
  readonly scope: 'all' | 'suggest'; // list search, or lookup search (high and middle, prefix)
  readonly limit: number; // 1..1000
  readonly hidden?: readonly string[]; // paths the caller may not see: 'salaryBand', 'brand.name'
}

interface EntityIdSearchResult {
  readonly ids: readonly string[]; // best first
  readonly more: boolean;
  readonly isNarrowed?: boolean; // the search was kept outside `hidden` (entity-731)
}

interface EntityAnnounced {
  readonly service: string;
  readonly version: string;
  readonly models: readonly EntityModelInfo[]; // FQN, path, isolation, lookup, ref, search levels, filterable and sortable fields
  readonly at: string;
}
```

Over a transport: `entity.announced`, `entity.document-upserted`, `entity.document-deleted` are
sent; `entity.search-ids` is a request (`request('entity.search-ids', search)`), answered by
`EntityIdSearchResult`. Over the broker the topics are `leyyo.entity.*`, keyed by
`{entity}:{isolation}:{id}`, so the documents of one record stay in order.

- `data` is the view with relations turned into **search lookups**: `{ id, name, code? }` with `name`
  in every language the source has (`I18nText` or a string), so names of other models are
  searchable without the server knowing them. A remote model's search lookups come through
  `@Remote`. Search lookups exist only in search documents; answers keep the flattened lookup. The
  related records are read once per target entity over every relation field, all targets at the
  same time (design 4.5).
- The server indexes strings, i18n texts (each language its own analyzer) and the `name` and
  `code` of lookups; numbers, dates, booleans and ids are skipped.
- Fields are marked on the model: `@Search('high')`, `@Search('middle')`; a model without them
  sends no documents and refuses a `query` (`FilterFieldError`), as today.

## 4. Delivery

Search documents must not be lost, so they don't take the best-effort path of the other hooks:

1. The repo writes `entity.record-written` to the outbox in the record's transaction (trash and
   remove write `{entity}.record-trashed` and `{entity}.record-removed`: a fed entity is a reader
   of its delete events; the feeder skips `record-created` and `record-updated`).
2. A feeder (`EntitySearchFeeder`, started by the host when a hook with documents is attached)
   reads these events (from the broker, or from the outbox relay when there is none), reads the
   current record, skips it when the event's revision is older than the stored one, builds the
   document and calls `documentUpserted` / `documentDeleted` of every hook, **awaited**.
3. A failure goes back to the broker's retry and dead letter topic (`<topic>.dlq`); the record's
   events stay in order.
4. `documentDeleted` gets the revision of the trash or remove event (`EntityDocumentKey.revision`,
   2026-11-15). `searchIndexHook` keeps it as a tombstone in `{index}_tombstone` (the revision and
   when the record left) before it deletes the documents, and refuses a later document of that
   revision or an older one written before the record left: a document the feeder read just
   before the trash and wrote just after it no longer brings the record back. A record recovered
   comes back with a newer revision; one removed and inserted again with its id starts at revision
   1 with a later `updatedAt`, and comes back too. The writes of one record run one after another
   in the process, so two documents in flight never overtake each other there. `@leyyo/search` has
   no conditional write, so two processes writing one record at the same moment can still land out
   of order; the shared consumer group of the feeder and the claims of the outbox relay make that
   rare, and `writeTurn` closes it: the read of the stored revision and the write of a record run
   in a turn among the processes (`searchWriteTurn()` of `@leyyo/entity-trash/lock`, a lock of
   `@leyyo/lock` per record; entity-24, 2026-12-19, entity-t976, entity-t981). The tombstones are
   deleted by their own age: `purgeTombstones(before)` of the hook, which `EntityTrash` of
   `@leyyo/entity-trash` calls at intervals with `SearchTombstoneSettings.retentionDays` (7 days,
   above the longest redelivery of an event), for entities with and without a trash
   (entity-t975, entity-t977).

This needs an awaited emit in core's `HookSet` (`$leyyo.deliver(event, data)`, rejecting when a
hook fails), next to today's fire-and-forget `emit`.

- **Relation renames:** when a related record's ref changes, `{entity}.ref-changed` already
  updates the owners; their revision changes, so their documents are sent again. A renamed brand
  is found under its new name in the bikes that point to it. (Accepted as stale in other
  designs; here it comes for free.)
- **Reindex:** `repo.reindex()` sends every document of a model again (a new index, changed
  levels); `searchIndexHook` creates the index when it is missing.
- **Isolation:** every search is filtered by the caller's isolation values; a document of another
  tenant is never answered.

## 5. Decisions (2026-11-08)

1. Documents go through the outbox and are retried (section 4); the other hook events stay
   best-effort.
2. Levels are marked on the field: `@Search('high')`, `@Search('middle')`.
3. `announced` sends the full model list from the first version.
4. Exactly one attached hook answers `searchIds`; attaching a second one that answers is a
   developer error (`leyyo.entity.search-answered-twice`).
5. Development and tests use Meilisearch (`ly-meilisearch`) besides the memory index; applications
   choose their own engine.

## 6. As written (2026-11-08)

- `@Search('high' | 'middle')` replaces the old `@InSearch`, which had no effect; a relation is
  searched by its target's name (`brand.name`). `entityMeta.of(cls).search` holds the paths.
- `entities.hook(...)` takes an `EntityHook` or a transport; a hook with `searchIds`, or a
  transport, answers searches, and a second one is refused (`leyyo.entity.search-answered-twice`).
  Documents go to every hook with `documentUpserted` and to every transport.
- A searched entity (it has `@Search` fields and a hook takes documents) writes
  `entity.record-written` in the record's transaction on insert and update, and on the bulk
  writes of the workers (ref refresh, marks, schema upgrades, exchange fills) and `setInternal`
  (built on 2026-11-13: one event per changed live record, each record in a transaction of its
  own); trash, recover and remove write their events for it too.
- `EntitySearchFeeder` needs `entity.record-written` and the `{entity}.record-trashed`,
  `.record-recovered` and `.record-removed` topics of the entities with search fields from the hub
  of `@leyyo/core` (`shared` mode, since 2026-11-10; it consumed four shared topics in the group
  `entity-search` before) and delivers through the awaited `deliver` of core's `HookSet`. It is started by
  the application, like `EntityWorker` (not by a host). Without a broker the outbox relay hands the events to the feeder in the process (`EntityOutbox.create().configure({ handlers: [new EntitySearchFeeder()] }).attach()`); a rejected event stays in the outbox and is tried again in the next round, in order (2026-11-08).
- `EntityHookHost` sends `announced` when the application is ready.
- `searchIndexHook(engine, { index })` keeps two indexes in an engine of `@leyyo/search`:
  `entity_search` (high, middle and every other text) and `entity_search_suggest` (high and
  middle); the document id is a digest of the entity, the isolation and the id; isolation values
  are keywords (`tenant=t1`) every search is limited to.
- **Hidden fields** (2026-12-02, entity-719). A search of a caller who may not see every field
  (the field rules of a security package) carries `hidden`: fields of the entity and keys of a
  relation's search lookup. Whoever answers `entity.search-ids` (a server behind a transport, a
  hook of the application) finds a record only by a text outside these paths and what is below
  them, or answers no ids. `searchIndexHook` keeps a third index for it, `entity_search_fields`:
  one document per field of a record (`paths`: the field and, below an object, `field.key`;
  `level`; `text`), written while a security package is installed and removed with the record;
  such a search asks it with `paths not-intersects hidden` (and `level in [high, middle]` for a
  lookup search). A document there holds one field, so a text of one word is one search; a text
  of several words is searched word by word (2026-12-19, entity-731 part 1, entity-t974): the
  field documents of each word are counted, the records of the rarest word are read (the first
  1000 documents) and kept while every other word stands in a visible field of theirs too
  (`rid in [...]`, 100 records at a time). So the words of a text may stand in different fields
  the caller sees, as they may for a caller who sees every field, and never in a hidden one.
  Each word is asked on its own, so the engine takes each as a prefix, not only the last one
  (the result is never narrower than the other caller's on the visible fields); the order is the
  rarest word's; a text of more than eight different words is searched by its first eight. An
  engine that limits a query to some fields would do it in one search; `@leyyo/search` has no
  such option on its eighteen engines, so it is done here. `repo.reindex()` writes the
  fields of the records indexed before (entity-t723, entity-t724). The texts by field stay
  written only while a security package is installed (decided by the user, 2026-12-23,
  entity-731); the first narrowed search of an entity looks in the main index for records of it
  with texts and `parts: 0` (one page) and logs one warning with the entity, the index and
  `repo.reindex()` as the fix, once per entity and hook (entity-t988). The answerer says it narrowed
  with `isNarrowed: true` (2026-12-18, entity-731); the repository refuses the ids of a search
  with hidden paths whose answer does not, since it cannot see what an answerer did with
  `hidden` (`FilterFieldError` of the `query`, developer warning
  `leyyo.entity.search.not.narrowed`, entity-t968). A server behind a transport sets the field in
  its answer to `entity.search-ids`.
- `repo.list({ query })` asks for up to 1000 ids, then reads the records by id with the filters;
  without `orderBy` the order of the ids is kept. The lookup route passes `scope: 'suggest'`.
  `repo.reindex()`, `repo.searchDocument(doc)` and `repo.searchLookup(isolation, id)` are public.
- Hook levels (2026-11-08, as `docs/hooks.md` section 1.1 of leyyo/common-mono):
  `entities.hook(h, { override? })` is a default of every entity; `entities.hook(h, { models:
[Bike] })` gives those entities hooks of their own. An entity with hooks of its own sends its
  documents only to them and is searched through them; a default with `override: true` takes every
  entity and their own hooks are skipped then. `override` with `models` is refused
  (`leyyo.entity.invalid-hook`); a second hook that answers searches for the same entities too
  (`leyyo.entity.search-answered-twice`). Hooks are attached on `entities`, never in a repo, since
  repos are made while the container builds instances, where attaching is refused.
