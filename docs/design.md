# leyyo/entity-mono design

Status: draft, 2026-11-01. Decisions taken so far; open questions are listed at the end.

## 1. Goal and scope

A declarative entity model for Leyyo services. One entity definition, with metadata per field, drives:

- the shapes that leave the service (view, lookup, ref),
- reads without joins (relations are embedded as refs),
- cache-aside with Redis,
- isolation (tenant, region, ...) and soft delete on every query,
- system fields, schema versions and write hooks.

Hand-written `toView` / `toLookup` / `toRef` methods and per-repository flags (`useSoftDelete`, `forbiddenSet`, ...) of the legacy code are gone; everything comes from the definition.

**Stores.** Only stores that hold JSON documents: Couchbase, MongoDB, PostgreSQL `jsonb`, ClickHouse (`Tuple` / `JSON`). Flat relational tables are out of scope.

**Phase 1.** Couchbase and Redis, behind store-agnostic interfaces. ClickHouse came in phase 2 as a replica fed from the outbox (12.1); the YAML query language comes later (see `todo.md`); search is in `docs/search.md`.

## 2. Packages

| Folder                  | Package                    | Type             | Holds                                                                                                                                                                  |
| ----------------------- | -------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspaces/types`      | `@leyyo/entity-types`      | `x-js-component` | `BaseRef`, `BaseLookup`, `DisplayLookup`, `SysUser`, `RecordIdentity`, `RecordRef`, I18n and filter types; shared with front ends, no runtime code but literal lists   |
| `workspaces/base`       | `@leyyo/entity`            | `x-be-component` | decorators, metadata, projections, hydrator, repository, cache-aside, isolation, soft delete, unique, schema versions; the record store interface and its memory store |
| `workspaces/http`       | `@leyyo/entity-http`       | `x-be-component` | the standard endpoints of an entity as an `@HttpApi` contract (section 15)                                                                                             |
| `workspaces/security`   | `@leyyo/security-entity`   | `x-be-component` | the record rules of `@leyyo/security` (`@AuthorizeQuery`, `@AuthorizeRecord`) as the query filter of the repositories; moved from leyyo/security-mono on 2026-11-16    |
| `workspaces/graphql`    | `@leyyo/entity-graphql`    | `x-be-component` | the standard GraphQL fields of an entity                                                                                                                               |
| `workspaces/document`   | `@leyyo/record-document`   | `x-be-component` | record stores on a document store of `@leyyo/document`: the shared part of the document adapters                                                                       |
| `workspaces/couchbase`  | `@leyyo/record-couchbase`  | `x-be-component` | the adapter on `@leyyo/document-couchbase`                                                                                                                             |
| `workspaces/mongodb`    | `@leyyo/record-mongodb`    | `x-be-component` | the adapter on `@leyyo/document-mongodb`                                                                                                                               |
| `workspaces/firestore`  | `@leyyo/record-firestore`  | `x-be-component` | the adapter on `@leyyo/document-firestore`                                                                                                                             |
| `workspaces/dynamodb`   | `@leyyo/record-dynamodb`   | `x-be-component` | the adapter on `@leyyo/document-dynamodb`                                                                                                                              |
| `workspaces/cosmos`     | `@leyyo/record-cosmos`     | `x-be-component` | the adapter on `@leyyo/document-cosmos`                                                                                                                                |
| `workspaces/trash`      | `@leyyo/entity-trash`      | `x-be-component` | the purge loop (`EntityTrash`): the records marked deleted, the search tombstones by their age, the turn of a search write on a lock (section 9)                       |
| `workspaces/clickhouse` | `@leyyo/entity-clickhouse` | `x-be-component` | a replica store on `@leyyo/columnar-clickhouse` and the mirror that feeds it from the outbox (12.1)                                                                    |

`@leyyo/security-entity` keeps its name (no `entity-` prefix) since it moved here from leyyo/security-mono (2026-11-16): `@leyyo/entity-http` uses `@leyyo/security` at runtime and `@leyyo/security-entity` uses `@leyyo/entity`, so the two repositories depended on each other; here it depends on `@leyyo/entity` inside the repository and on `@leyyo/security` from the registry, and the dependency between the repositories runs one way.

No `entity-contracts`; an exception to `mon.2.2.5` like the other leyyo monorepos, to be added to `mon.11`.

**Entity is a layer over every kind of database** (decided on 2026-11-07). `@leyyo/entity` depends on no database package: its repositories run on the record stores of `@leyyo/record` (`RecordStore`, `StoreCollection`, `StoreTransaction`, the query AST of section 14, the pool `recordStores`), with a driver per database. The store layer and its drivers were workspaces of this repository until 2026-12-07; they moved to leyyo/record-mono, since features that are no entities (locks, jobs, deliveries) keep their records on the same stores (`docs/stores.md` of leyyo/common-mono):

```
@leyyo/record (leyyo/record-mono)  RecordStore, RecordStoreHost, memory store; drivers @leyyo/record-<database>
@leyyo/entity                    repositories on @leyyo/record; entityRepoSuite in @leyyo/entity-testing
  ├─ @leyyo/entity-clickhouse    → @leyyo/columnar-clickhouse; a replica, fed by ClickhouseEntityMirror
  ├─ @leyyo/entity-http          peers: @leyyo/entity, @leyyo/common-http, @leyyo/security
  ├─ @leyyo/security-entity      peers: @leyyo/entity, @leyyo/security; the query filter of the record rules
  └─ @leyyo/entity-graphql       peers: @leyyo/entity, @leyyo/graphql
```

- Everything entity-specific (refs, isolation, trash, unique, cache-aside, system fields) stays in `@leyyo/entity`; it expresses its conditions in the store's query AST (`_trashId` missing, the isolation values), which the adapter runs natively: every condition, order and group in the database, never filtered in the process.
- The application sets up the driver and the adapter: `DocumentCouchbase.create('main')...attach()`, then `CouchbaseRecordStore.create().store('main').attach()` of `@leyyo/record-couchbase` (the record store `main`).
- Relational databases are not document stores (leyyo/document-mono has no SQL drivers); their adapters keep one table per collection, `(key, value <json>, cas)`, with no typed columns per field: there is no BI use. The column names follow `StoreRecord`, never `id` / `doc`.
- `@leyyo/entity` knows nothing about HTTP: cron jobs, event consumers and the propagation worker use repositories without it.

## 3. Concepts

| Term          | Meaning                                                                                                                                                                                   | Stored                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| **Entity**    | the raw record in the store                                                                                                                                                               | yes                   |
| **View**      | the shape exported to clients                                                                                                                                                             | no, projected         |
| **Lookup**    | `{ id, name }` (`BaseLookup`) for combos, menus and auto-suggest, plus `icon?, color?, bgColor?, url?` (`DisplayLookup`) for an entity with a display key; texts in the caller's language | no, made when read    |
| **Ref**       | a relation embedded in another entity, so filters and groupings need no join                                                                                                              | yes, inside the owner |
| **Basic ref** | a ref that is only `{ id }`                                                                                                                                                               | yes                   |
| **Dimension** | a named projection (`view`, `lookup`, `ref`, more can be added)                                                                                                                           | no                    |

## 4. Relations and refs

### Lookups and refs (2026-11-30)

Decided by the user on 2026-11-30 (leyyo rules `nam.6`, `pag.5`): the short form of a record or an enum value is a **lookup** (formerly "pair") and a relation or an enum value stored in another record is a **ref** (formerly "portion"), in every name, with no deprecated aliases (nothing was public yet).

- Types: `Pair` became `BaseLookup` (`{ id, name }`) and `DisplayLookup` (`BaseLookup` with the optional `icon`, `color`, `bgColor`, `url`); `Portion` became `BaseRef` (`{ id }`), `RecordPortion` `RecordRef`, `PairWrap` `LookupWrap` (field `lookup`), `PairKey` `LookupKey`, `PortionMode` / `PortionShape` / `PortionNode` `RefMode` / `RefShape` / `RefNode`, `InvalidPortionError` `InvalidRefError`. The record identity that was `RecordRef` (`{ entity, id, isolation? }`) became `RecordIdentity`, and `repo.ref(doc)` `repo.identity(doc)`, so the name `RecordRef` and `repo.ref(doc)` (formerly `repo.portion(doc)`) went to the ref. Two types that were called portions but are no relations got their own names: `DatePortion` became `DateDimension`, `ExchangePortion` `MoneyDimension`.
- Routes `/pairs` and `/portions` became `/lookups` and `/refs`; the methods (`lookupsOf`, `refsOf`, `refsByCode`, ...), the decorator `@InLookup`, the option `inRef`, the `lookup` option of `@Entity`, the settings (`lookupCacheTtlMs`, `sharedLookupCache`, `lookupEvents`), the events (`{entity}.lookup-changed`, `{entity}.ref-changed`), the error keys, the text keys, the FQNs and the GraphQL types (`LookupDto`, `BrandLookup`) followed.
- **Which lookup an entity has** is not declared: it follows from its sources. An entity is on `DisplayLookup` when one of the display keys has a source (an `@InLookup('icon')` field or a `color` function in the `lookup` option of `@Entity`), else on `BaseLookup` (`entityMeta.of(cls).lookup.isDisplay`). A separate option could only repeat that, or disagree with it. The generic parts read it: `repo.lookup(doc)` fills only keys that have a source, `lookupSelect()` reads only their fields, the HTTP routes send `LookupDto` or `DisplayLookupDto`, the GraphQL lookup type of the entity implements `interface Lookup` or also `interface DisplayLookup`, and the lookup caches keep what the source gave. An enum list's lookup is a `BaseLookup` (its key and its text), or a `DisplayLookup` when its `defineLiteral` / `defineEnum` gives its values display fields (`display`, leyyo `nam.6.5`, the user, 2026-11-30): the views add the value's `icon`, `color`, `bgColor`, `url` from `valueDisplays` of `@leyyo/core`, and the GraphQL lookup type of the list implements `interface DisplayLookup`. Like the texts, they are read at every read and cached nowhere here (they are code, fixed for the process). Over HTTP an enum field stays `@Field('object')`, so it carries them with no DTO change.

### 4.1 Shape

- A relation or an enum value is **always an object**, also when it holds only an id. `brandId: string` and `status: Status` are wrong; `brand: { id }` and `status: { id }` are right.
- A ref holds **only** its `id` and nested refs. No names, texts, numbers or other plain values; those are read through lookups or the hydrator. The leaf of every path is `id`: `brand.id`, `brand.country.id`, `status.id`.
- Many relations are an array of objects: `tags: { id }[]`, never `string[]`.
- The `id` inside a ref is the bare id, never a URN. The target entity is known from the field definition.
- Every entity has **one** ref shape, used everywhere it is embedded.
- An enum's lookup is resolved from the translations instead of a store: `{ id: 'active' }` becomes `{ id: 'active', name: 'Active' }`.
- The rules are checked when the entity is defined; a violation is a `DeveloperError` at startup (`leyyo.entity.ref.invalid-field`).
- A plain `string` field whose name ends with `Id` gets a startup warning ("is this a relation?"); a field that really is a plain value is marked to silence it.

Starting with a basic ref keeps the data future-proof: `brand: { id }` can become `brand: { id, country: { id } }` without breaking readers.

### 4.2 Cycles

- While a ref is expanded, a target entity that already appears on the path becomes a **basic ref** and stops there: `category: { id, parent: { id } }`, `employee: { id, manager: { id } }`.
- A self-relation may allow more levels with `cycleDepth` (default `0`): it is how many more times the same entity is expanded; with `1`, `category: { id, parent: { id, parent: { id } } }`.
- The shape is fixed at definition time (indexes, ClickHouse tuples and filter whitelists need it); the cycle depth is part of the definition, never derived from data.
- At write time, a chain that reaches an id already seen on it (a root pointing to itself, `A → B → A` in data) stops there; the deeper fields stay empty.
- Hierarchies of unknown depth use an ancestor list instead: `category: { id, ancestors: { id }[] }`, queried with `includes` on `category.ancestors[].id`.
- A depth above 3 gives a startup warning.

### 4.3 Historical or current

Every nested ref is either:

| Mode         | When the source changes                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------- |
| `historical` | nothing; the value stays as it was written (a sale keeps the bike group of the day it was sold) |
| `current`    | every document that embeds it is updated (a bike follows the current group of its brand)        |

- The mode is set on the nested ref; the `id` leaf of the relation itself never changes and takes no mode.
- There is no library default: the entity sets one, a field may override it. Typical: fact entities `historical`, master data `current`.
- Renaming an enum key is a migration, not a propagation.
- System fields (`id`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy`) and isolation fields are never relations or enums of their entity (`leyyo.entity.system-ref`), so no source change ever rewrites them; an isolation stays `{ id }` as written.

#### 4.3.0 Two settings per edge

Every relation (an edge from an owner field to a source entity) carries two settings:

| Setting    | Question                                                    | Values                                                  |
| ---------- | ----------------------------------------------------------- | ------------------------------------------------------- |
| `mode`     | a field of the source's ref changed: does the owner follow? | `historical`, `current`                                 |
| `onDelete` | the source was deleted: what happens to the owner?          | `keep` (default), `mark`, `cascade`, `restrict` (4.3.3) |

They sit on the edge, not on the source, because one source answers differently to different owners: a deleted `Bike` is kept by `Sale.bike` (history), marked by `Cart.bike` (show "no longer sold"), and cascades into `BikeImage.bike` (a part of it). The owner entity's options give the defaults of its edges; a field overrides them.

```ts
@Relation(() => Bike, { mode: 'historical', onDelete: 'keep' })
bike!: BikeRef;
@Relation(() => Order, { mode: 'current', onDelete: 'cascade' })
order!: OrderRef;
```

#### 4.3.4 The dependency graph

`entityMeta.graph()` builds it from every entity definition (implemented; `edgesFrom`, `edgesTo`, `pathsTo`, `currentPathsTo`, `indexPathsOf`):

- **Nodes** are entities; **edges** are relations with their owner field, `mode`, `onDelete`, `isMany`, `inRef`, `cycleDepth`, and since 2026-12-02 their `kind` and `role` (4.9).
- **Paths**: for each source, every place it is stored in another entity, nested ones included, with the settings along the way. `Country` is stored at `Brand.country` and, through Brand's ref, at `Bike.brand.country`; that second path is `current` only when both hops are.
- Cycles are cut as the refs are (4.2), so the graph is finite.

Everything that crosses entities reads it instead of walking decorators again:

| User          | Reads                                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------------------------ |
| propagation   | the `current` paths of a changed source                                                                      |
| delete        | the `mark` and `cascade` edges of a deleted source, level by level (an order's lines, then the lines' notes) |
| indexes       | one index per path id (`brand.id`, `brand.country.id`)                                                       |
| checks        | isolation of every path, depth, unknown targets                                                              |
| documentation | the graph itself, e.g. as a diagram                                                                          |

#### 4.3.1 Propagation

- **The mode belongs to the owner, not to the source.** One source can be embedded `historical` in one entity (a sale keeps the brand's country of its day) and `current` in another (a bike follows it). The source only learns from the metadata which owners embed which of its fields.
- **Paths.** From every entity definition a reverse index is built: for each source entity, the owner paths whose every hop is `current`, e.g. `Country` → `Brand.country`, `Bike.brand.country`. A `historical` hop stops the path.
- **Trigger.** A write of the source that changes a field of its own ref (only ids, so rarely) emits `entity.ref-changed` through the outbox (4.3.5): `{ entity, id, revision, isolation?, fields }`. A change outside the ref emits nothing.
- **Worker.** A consumer group per service handles the events. For each owner path it reads the source's current ref (not the event's copy, so an old event never writes an old value) and updates the owners in batches on the store:

  ```sql
  UPDATE bikes SET brand.country = $ref, _revision = _revision + 1
  WHERE brand.id = $id AND brand.country != $ref
  LIMIT 1000 RETURNING META().id
  ```

  It repeats the batch until no row changes. The `!= $ref` condition makes every batch idempotent and the whole run resumable: a crash or a redelivered event continues where it stopped, with no checkpoint and no offset paging, so 5 million owners are 5,000 batches of fixed cost. Each batch's returned keys are cleared from the cache.

- **Load.** The worker limits batches per second and in flight; a large fan-out is slow, never heavy. Each path needs an index on its id field (`brand.id`), generated with the entity's indexes.
- **Isolation.** An isolated source updates owners of its own isolation; a global source (a country) updates owners in every isolation.
- **What it does not touch.** `updatedAt` and `updatedBy` stay as they are (no user changed the owner); `_revision` rises so caches and optimistic locks see the change. Its `{entity}.record-updated` says `isSystem: true` (4.3.5), so a history tells it from a user's change.
- When a source is deleted, its refs stay by default (4.3.3).

#### 4.3.2 Bulk jobs

Propagation, cascades and schema upgrades share one shape, because each may touch millions of records:

- An event starts the job (written to the outbox, 4.3.5, and relayed to Kafka through leyyo/broker-mono); a consumer group per service runs it.
- The job works in batches of fixed size, each selected by a condition that the batch itself makes false (`brand.country != $ref`, `_trashId IS MISSING`, `_schema < 3`). A finished batch never matches again, so every batch is idempotent and the job resumes after a crash or a redelivered event: no checkpoint, no offset paging, the same cost per batch for 5 million records.
- Batches are limited per second and in flight, so a large job is slow, never heavy; each batch clears the cache keys of the records it changed.
- **No loop pages by offset over records that change** (2026-12-23, todo record-60 of leyyo/common-mono; decided by proposal, by the session that works the todo, not by the user yet). A loop that reads page after page by `offset` passes records when the set shrinks while it runs: every record that leaves a page already read (removed, trashed, moved out of the condition, by another pod or by the loop's own handler) pulls the later ones one place forward, and the next offset starts past one of them. Reviewed, loop by loop:
  - The jobs whose batch makes its own condition false (`_bulk`: propagation, cascade, upgrades, fills) and the purges (`purgeTrash`, `purgeTombstones`) read the first page again every round and have no offset: nothing to pass.
  - The jobs that cannot close their condition (`_page`: `refreshRefs` of a list of ids, `encryptStored`, `reindex`) paged by offset; a passed record was an owner left with an old ref, a stored value left unprotected (it then fails to read), or a record missing in the search index. They page by keyset now: after the isolation ids and the id of the last record read (`listPageToken.after`, the condition a page token makes). A record without one of those keys ends the job with `leyyo.entity.page.no-key` (entity-t1027).
  - `updateMany` read its ids by offset through `list`; a passed record kept its old values, and past the highest offset of a list (10 000) the same page came again. It reads them by page token over the id now, whatever sort the filter names (the order does not matter to it) (entity-t1028).
  - `recordAcls` (`@leyyo/security-entity`) read the records below a moved record with `limit: 500`, which the list cuts to its own most (100), and took a page shorter than 500 for the last one: a move rewrote at most 100 records below per class, and `resume` finished at most 100 moves a run. A record left out keeps its old lineage, so the allows of its old parents. Both read every page by page token now (entity-t1030).
  - `ClickhouseEntityMirror.copyAll` paged the source store by offset; a passed record was missing in the replica until its next write. Keyset now, written out in the mirror (same condition) (entity-t1031, on a fake table).
  - A page token across isolations (`across().list`) ended its order with the id alone, which names no single record when ids are per isolation (`counter`, `given`): the page after a token passed the records of the other isolations with the id of its last record. The isolation ids follow the id in that order now (entity-t1029); inside one isolation, and for uuid ids, the order ends with the id as before. Without an `orderBy` a list is ordered by the id (and those ties), so it is total and takes a token.
  - Left as they are, with the reason in their comments: the two searches of `searchIndexHook` page a search engine by offset in the order of relevance, which has no keyset; a document indexed or deleted between two pages can cost that one answer a match, nothing is written from it. `list` and `report` with a caller's own `offset`, and the inbox list, are one page per call: paging over a changing list is the caller's choice, and the page token is the answer for it.
  - Seen and not changed: `page token` checks the type of the id against the `@Field` type, so an entity with `ids: 'counter'` (numbers) whose `id` is declared as a text refuses its own tokens; `updateMany` writes a record that left the filter after its id was read.

| Job            | Trigger                                                                     | Batch                                                                                                              | Ends when          |
| -------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------ |
| propagation    | a source's ref changed                                                      | `UPDATE ... SET path = $ref WHERE path.id = $id AND path != $ref LIMIT n`                                          | no owner differs   |
| cascade        | a record was trashed                                                        | `UPDATE ... SET _trashId = $t WHERE parent.id = $id AND _trashId IS MISSING LIMIT n`, unique keys freed per record | no child is live   |
| schema upgrade | a deploy with a higher `schema` (`entity.schema-outdated`, at worker start) | read `n` records with `_schema < v`, run `upgrades` in code, replace with CAS                                      | no record is older |

A cascade gives every child the parent's trash id: one delete, named once. Nothing here brings them back (section 9); a reader of the events groups what one delete took by `trashId`.

#### 4.3.3 When a source is deleted

Decided on 2026-11-01: by default the refs **stay** as they are (`onDelete: 'keep'`). Nothing is written to the owners; a deleted source is found when it is read:

- lookups and the hydrator look the source up (through its cache, negative entries included) and report it as deleted;
- a historical ref keeps meaning what it meant (a sale of a bike that no longer exists).

A relation may ask for more (decided on 2026-11-01; built on 2026-11-02 with the workers of 4.3.6):

| `onDelete`       | Owners                                                                                  | Cost                 | Fits                                                             |
| ---------------- | --------------------------------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------- |
| `keep` (default) | nothing changes                                                                         | none                 | most relations                                                   |
| `mark`           | the ref gets the source's trash id: `brand: { id: 'b1', _trashId: 't-42' }`; it stays   | a bulk job on delete | lists that filter or show "brand deleted" (`brand._trashId`)     |
| `cascade`        | the owners go to the trash with the source's trash id, and are removed with it          | a bulk job           | parts of a whole: the lines of an order                          |
| `restrict`       | nothing changes; the delete is refused while a live owner names the source (2026-12-29) | a query per relation | records that must not lose what they name: the rentals of a bike |

- `mark` writes only into `current` refs; a relation with `mark` and `historical` is refused (`leyyo.entity.mark-needs-current`).
- `mark` works on `many` relations too: only the source's element of the list gets the trash id. `cascade` works on single relations only (`leyyo.entity.cascade-many`): an owner of many sources would go to the trash with any one of them; an entity's `onDelete: 'cascade'` default therefore reaches its single relations only. `cascade` needs an owner entity with a trash (`leyyo.entity.cascade-needs-trash`).
- `_trashId` is the only field a ref may hold besides ids, and only the repository writes it, like the `_trashId` of a record.
- `detach` (remove the field) is left out: it loses data for good.
- **`restrict`, decided on 2026-12-29** (entity-1229). It was left out on 2026-11-01, since "a delete depends on millions of owners". It does not: the delete asks for one match on an indexed field (`{field}.id`), however many there are. `keep` stays the default: a check on every delete would cost a query per relation and refuse deletes that work today, and a gone record is named as gone (`?{id}`), never a broken join.
  - A caller's `trash` and `remove` fail with `RecordInUseError` (409, `{ entity, id, owner, field }`) while a live record of a repository of this service names the record: through a single relation, a list of them (no index there, so a scan of the owners in the isolation) or a polymorphic parent. It is checked after "not found", the state and the revision, before the `before*` hooks. Trashed owners and the record itself hold nothing back; a nested ref (`brand.country`) doesn't either. The owners are looked for in every isolation the record reaches and without the query filter, so the error names the relation and never the other record.
  - The purge and a cascade are never refused: they finish a delete that was accepted, and a purge that waits would never end.
  - It writes nothing into the owners, so an immutable entity may use it and it needs no worker, no event and no `current` mode. A target of another service fails the start (`leyyo.entity.restrict-not-local`): its owner would never ask.
  - **It is a check, not a foreign key, on every store.** A `StoreTransaction` reads by key, not by query, and the write of an owner does not lock the record it names, so an owner written between the check and the commit of the delete stays and names a gone record (entity-t1241). Locking the source in every write of an owner would close it on the SQL stores only, and would make the writes of all owners of one popular source wait for each other. What closes it on every store with transactions is a writer that changes the source in the same transaction as its owner: the delete holds the revision its check read, so it asks again, or the writer finds the record gone and rolls back (entity-t1243).

#### 4.3.5 Outbox

Built on 2026-11-02. An event is written to the `leyyo_broker_outbox` collection (the user's name, 2026-12-31: every table a leyyo package makes by itself starts with `leyyo_`; `outbox` before) in the same transaction as its record, so a write without its event (or an event without its write) never happens; a relay moves the events to the broker (`OutboxRelay` of this package until 2026-12-11, the relay of `@leyyo/outbox` since, see **On the engine of `@leyyo/outbox`** below).

| Topic                     | Written when                                                                                                                | Extra data                     |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `{entity}.record-created` | every `insert` (and an `upsert` that inserts)                                                                               | lifecycle, `values`            |
| `{entity}.record-updated` | every other write of a live or trashed record: `update`, `replace`, `upsert`, `setInternal`, the bulk jobs (4.3.6)          | lifecycle, `fields`, `values`  |
| `{entity}.record-trashed` | every `trash`, a cascaded one too                                                                                           | lifecycle, `trashId`, `values` |
| `{entity}.record-removed` | every `remove`, a cascaded one and the trash purge too                                                                      | lifecycle, `values`            |
| `{entity}.ref-changed`    | an update changes a field of the record's ref and a `current` path follows it                                               | `fields`                       |
| `{entity}.lookup-changed` | an update changes the record's lookup, a `trash` or a `remove` of a live record, with `RelationSettings.lookupEvents` (4.5) |                                |
| `entity.record-written`   | a write of a fed entity (search, `recordFeeds`; 12.1)                                                                       |                                |

- **Lifecycle events, only for a reader** (the decision of 2026-11-18, todo [27], changed on 2026-12-23). On 2026-11-18 every write of every entity began to write its lifecycle event, whether or not anything read it, so that a history could be kept somewhere else. The rule `prd.11` (the user, 2026-12-23: a feature whose other side is outside leyyo is without any effect while no hook is defined for it) changes that: a lifecycle event is written only when something reads it. What that cost every application before, with no reader at all: one more document per write that nothing ever deleted, a deep compare of the record on every update, a copy of every history value before and after (an encryption for a protected one), a transaction around every write, two indexes of an outbox collection, and a repository that refused to work when a history field was `@Pii` without data protection. **What counts as a reader** (decided by proposal, by the session that worked the todo, not by the user yet; 2026-12-23; the rule itself is the user's). (a) leyyo's own readers are derived per entity and per event from what is declared and attached in the process (`repo.hasLifecycle(event)`): a relation to the entity with `onDelete` `mark` or `cascade` among the repositories of the service, and a polymorphic parent that may name it, turn on `record-trashed` and `record-removed`; a feed does the same (the entity has `@Search` fields and a hook takes documents, or `recordFeeds` follows it: the ClickHouse mirror); a stored rollup (`@Rollup({ when: 'always' })`) of a repository of the service turns on all four events of the entity it counts. This is what was written before 2026-11-18, plus the rollups (entity-830). (b) Every other reader declares its need, in one place, the hook set of the entity area: the application with `entities.hook({ lifecycle: { events?, hasValues? } }, { models? })` (a hook with the property `lifecycle`; without `models` for every entity, without `events` all four), a package of leyyo with `entities.$leyyo.needLifecycle(fqn, need)`, which returns what drops the need. Needs add up over the default hooks and the hooks of a model. A transport attached to the entity area declares none (it would turn every event on for a search server), and an attached outbox relay (`EntityOutbox`) alone declares none either: it is the carrier, and says nothing about which entities someone reads. A reader in another service (an owner that marks or cascades there, a stored rollup there, a consumer of the broker) is not known to the writing service, so its application declares it with the hook. **With no reader**: no outbox document, no compare, no `rollupOwners`, no value copied or protected; an `insert` is one insert and an `update` (and `setInternal`, and a job that patches an owner) one replace under the CAS the record was read with, without a transaction, as before 2026-11-18, when the write has no unique key document, no other event, no `alongside` work and no transaction of the call around it. A trash, a remove, a schema upgrade and `encryptStored` keep the transaction they need for their own documents. A record store without transactions is still refused (`leyyo.entity.no-transactions`): a trash needs one. **The values** (`values`, the fields without `@IgnoreHistory`) go only when a declared reader keeps a history (`hasValues: true`); without one an event names the changed fields and carries no value, nothing is copied or protected, and `leyyo.entity.history-without-protection` is not raised. It is raised when a reader with `hasValues` is attached and data protection is missing: at the first use of the repository, or, for a reader attached later, at the first create or update after it (the write is refused, the record stays). **Every field, but the marked ones** (the user, 2026-12-26): until then only the fields with a mark (`InHistory`) went; that mark is gone, every declared field goes (`@Pii`, `@Secret`, `@Encrypted` protected) and `@IgnoreHistory` keeps one out. The id, the isolation, the dates and the users stand in the event and are not repeated; a stored field the class does not declare and an internal one (`_auth`) are only named, since nothing says whether they are private. The price, accepted: larger events for a history reader, and a field added later is in the history unless it is marked. **A reader attached later** counts from its attach on: the need is asked at every write (two map reads). The writes made before left no event and none is written for them afterwards, so a history that starts later first sees an older record as a `record-updated` at its current revision, without a `record-created`. **The outbox collection** is planned by `entitySchema` only for a repository whose writes may leave an event by what is declared and attached when the plan is made (`repo.hasEvents`: a lifecycle reader, a followed ref, a feed, `RelationSettings.lookupEvents`, a `@FileRelation`, a schema version, an `@Exchange` field, a stored rollup), or when a relay is attached to the collection (`EntityOutbox.attach()` calls `entitySchema.useOutbox(store, collection)`); an application with neither gets no outbox collection and no outbox index. The events only a call brings (`events` of a write, `ctx.notify`) are not known to the plan: an application that sends them attaches the relay, which it needs anyway to send them. **Such an event without the outbox collection** (common-2070; decided by proposal (2026-12-23)): on a SQL store it failed inside the write with the database's own error (`SqlQueryError`, caused by `no such table: outbox`). Now the repository asks the store's catalog before the write (`StoreCollection.inspect`, until the collection is found once per repository and store; a store that makes a collection on first use, or cannot tell, passes) and refuses with the developer error `leyyo.entity.outbox.no-collection`: the message names the event, the entity, the store and whether a relay is attached to the collection in this process (`entitySchema.hasOutbox`), the `fix` says to attach `EntityOutbox` and to run the schema step, or only the step when the relay is attached. A clear error, not a lazy ensure: a table is made by the schema step, never by a write. And an error, not a silent skip, although `prd.11.2` writes nothing without a reader: that rule is about a feature whose other side is outside leyyo and that the application did not ask for (the lifecycle events above); an event of `events` or `ctx.notify` is asked for by the call itself, its reader is leyyo's own relay, and that relay may run in another process of the service on the same collection (its claims are leased for several relays), so the writing process cannot know that nobody reads: dropping the event would lose what the caller was promised with its record. So it is the collection that is checked, not the relay of the process. A store that cannot tell its collections (it makes one on first use) takes the event, and `leyyo.entity.outbox.unrelayed` warns once per repository and store when no relay of the process sends from it (2026-12-24, entity-t1109); `entitySchema.useOutbox(store, collection)` names a relay of another process. A notification of an `after*` hook fails after the write, so its error is logged with the hook's failure and the write stays, as every `after*` failure. entity-t1080, entity-t1081, entity-t1086, on SQLite in memory, PostgreSQL and MySQL. On a store that makes nothing by itself (the SQL stores) a need that appears after the schema step needs the step again. Recovery and the trash list left on 2026-12-23 (`prd.11.5`, section 9); the notifications inbox is untouched. The lifecycle data adds to the identity (below): `at` (when, ISO 8601), `by` (`[client, user, actor]` of the call, as `updatedBy`, section 7) and `isSystem` (the repository wrote it on its own: the workers' ref refreshes and marks, schema upgrades, exchange fills, cascades and the trash purge; `false` for a write a caller or the application's code asked for). `record-updated` names the stored fields that changed (`fields`, sorted; `updatedAt`, `updatedBy`, `_revision`, `_schema` and the date parts left out) and both carry `values`, the fields without `@IgnoreHistory`: of a create those written (`{ after }`), of an update those that changed (`{ before, after }`). A changed field with `@IgnoreHistory` stays named in `fields` without values, so the event says "changed" without leaking the value, and `record-created` stays as it is (entity-779, decided 2026-12-23). **The writes without a transaction, on every store** (2026-12-23, verification): `test/plain-writes.test.ts` (entity-t1045 to t1050) runs on the store of the run (`test/stores.ts`): no transaction and no outbox document for insert, update, replace and `setInternal`, the revision and `updatedAt` advancing; twelve concurrent `change` calls and six concurrent `setInternal` calls of one record lose no write (each lands or ends in `RevisionConflictError`); a stale revision, a record gone and a taken id refused as before; the same writes joining `repositories.transaction`; a unique value claimed in a transaction where the store keeps key documents and by its index elsewhere. Passed on the memory store, PostgreSQL, MySQL, SQLite, MongoDB, Couchbase, the Firestore emulator, DynamoDB Local, SQL Server 2025 and Oracle; Cosmos DB not run. Every one of these stores gives a CAS on read, so none takes the fallback to a transaction (a record read without a CAS is still replaced in one).
- **Who read what** (2026-12-26, entity-d1195; Claude's proposal, kept by the user). `entities.hook({ reads })` makes the repositories write `{entity}.records-read`. Off without a reader, as for the lifecycle events. It is no `EntityEvent`: those are about one record at one revision, these are about a call, so they have a topic and a shape of their own and no consumer of the lifecycle sees them. One event holds many reads, because one outbox row per read would turn every read into a write. A list holds the ids it showed, as "who saw this record" cannot be answered from its filter; the values of the filter stay out. The reads are written outside the call's transaction and tenant, and never fail a read; a caller that must be refused when the trace cannot be kept needs a check of its own.
- **`@InEvent`: values in every event** (2026-12-24, entity-d1119). A subscriber that decides by a field (a status, a location) got only its name and had to read the record back, which by then may have moved on. A marked field travels in every lifecycle event: `current`, its value after the write, changed or not, and `previous`, its old value when the write changed it, without which a subscriber of one location never hears that a record left it. Fields of their own, not `values`: that one is the history's, goes only to a reader with `hasValues`, holds only what changed and may be protected; mixing them would make every reader ask which kind an entry is. The mark writes no event by itself (`prd.11`) and costs a copy of the marked values per event. The values go in clear to every subscriber, so a `@Pii`, `@Secret` or `@Encrypted` field is refused (`leyyo.entity.in-event-field`, at the first use of the repository, where decorators of the project that add `@Pii` are seen too; `leyyo/in-event-field` finds the written ones while editing), and so is a field that is not stored. The marked fields are in the manifest (`model.inEvent`) and the announced model, so a removed mark can be told apart as breaking. The name is not `@Propagate`: propagated fields are baggage in core.
- **Protected values.** The value of a field that is `@Pii`, `@Secret` (both of `@leyyo/core`) or `@Encrypted`, or whose DTO has a `@Pii` or `@Secret` field at any depth (2026-12-25: until then a `@Secret` field and a private field inside a DTO went in clear; the whole value is protected, so a history stays complete), goes as a payload of `@leyyo/protect` (`isProtected: true`): the JSON text of the value, protected with the nested purposes `entity`, `history`, the FQN and the field and one more per isolation value, the path `@Encrypted` takes for the record (`encryptedFields`, the optional peer found on `globalThis`). A service with the key ring of the producer reads it; nothing else does. Such a field without data protection is the developer error `leyyo.entity.history-without-protection` when the repository is first used, like an `@Encrypted` field without it (`leyyo.entity.encrypted-without-protection`): masking was the other choice, but a masked value can never be read again, and a history must be.
- **Secrets in a history, three ways** (2026-12-26, decided by the user; entity-d1204). A `@Secret` value went into the history protected, like a `@Pii` one. A history lives longer than the record and more people open it, so now a secret is not written at all unless its field says so: `@MaskHistory()` writes `***`, `@KeepHistory({ reason })` writes the value protected, with a reason the type requires. This replaces what the item above says of `@Secret`; `@Pii` and `@Encrypted` keep their default (protected) and may use the marks. The mask is always the full one: the last characters of a secret already say too much. Masked values carry `isMasked` and a DTO whose `@Secret` fields were left out carries `isPartial`, so a restore never writes a mask or a gap over a real value. The reason stands in the announced model, not in every event. The price: an old secret cannot be restored from a history without `@KeepHistory`.
  Three marks instead of one with a mode: `@IgnoreHistory` exists and is common, and a decorator with a required reason in one of its modes only would hide that in a union type.
- **Purposes of protected values** (2026-12-02, entity-715, entity-716, entity-717). The purpose of an `@Encrypted` field in a record was one dotted text, `entity.<FQN>.<field>`, which the record of an entity `history.Change` shared with the history value of an entity `Change` (`entity.history.Change.x`); a payload could be moved between them by someone who may write the store. A record payload now has the nested purposes `entity`, `record`, the FQN and the field (the chain of `@leyyo/protect` keeps its parts apart). A payload the chain cannot read (`ProtectedPayloadInvalidError`) is refused, also one of the one-text purpose (entity-t725). A history value has a chain of its own (`entity`, `history`, the FQN, the field; entity-t973), which a history consumer the application attaches opens the values with, so no history value shares a purpose with a record payload. The fallbacks that read the one-text purposes (of a record until 2026-12-02, of a history value until 2026-12-19) were removed on 2026-12-23: leyyo is unpublished and only development data predated the chains. An isolation value whose purpose (`tenant=<value>`) would pass the 256 characters of a purpose goes in as `tenant#sha256=<hex of the value>`, which no purpose of a value itself equals; shorter values keep `tenant=<value>`, so no existing payload changes (a record key holds 250 bytes, so only a long isolation name with a long value gets there; entity-t726). A computed lookup key (`@Entity(fqn, { lookup: { name: { from, compute: (d) => ... } } })`) is called with the record without its `@Encrypted` and `@Secret` fields (`encryptedFields.sealedOf`), as no lookup field may be one; the name of a search lookup also without the `@Pii` fields the entity does not search itself (`privateOf`), like a name that comes from a field (entity-t727). `@Pii` fields stay readable to the lookup of the service itself (`${d.first} ${d.last}`), as a `@Pii` field may be a lookup field.
- **Notifications of the record hooks** (2026-12-18, entity-23). `ctx.notify(recipients, notification)` on every hook context, Laravel's `notify()` on the outbox: the notification is a class (`EntityNotification`) whose `via(recipient)` picks its channels (its own `channels`, narrowed by the recipient's choice) and whose `render(channel, recipient)` gives the content. The content is rendered at once and goes into the outbox, one event per recipient and channel on `entity.notification-due` (not in `ENTITY_TOPICS`, so the worker never needs it), keyed `notification:<id>`: every delivery is its own key, so a channel that keeps failing parks only its own deliveries, and a delivery's id lets a channel send it once under the at-least-once relay. Rendering later (serializing the notification, as Laravel's queued notifications do) was turned down: it needs a registry of notification classes in every process that delivers, and the record may have changed by then. In a `before*` hook the events join the write through its works (as `alongside`), so they go only with a committed write; in an `after*` hook they are inserted on their own, after the commit. The channels are interfaces (`NotificationChannel`) the application adds to `notifier`; a database inbox (`InboxNotificationChannel`, a collection of a record store, upserted by delivery id) is built here, the mail, SMS and websocket channels belong to their packages (leyyo/email-mono, leyyo/sms-mono, leyyo/websocket-mono). The notifier is a handler of the outbox relay without a broker and needs the topic from the hub with one (`listen`, mode `shared`). Not done: a notification sent outside a hook (an application without a write), and the recipient's settings read from a store (the hook passes `channels`).
- **Payloads bound to their record** (2026-12-18, protect-5). The chain of a record payload ends with the record id (`id=<id>`, or `id#sha256=<hex>` past 256 characters, which a record key of 250 bytes never reaches), so someone who may write the store cannot move a payload from one record to another of the same tenant (entity-t955). The id is the record's own, written by the repository and never changed, so no write breaks it; a record sealed or opened without its id is the developer error `leyyo.entity.encrypted-without-id` (every read path selects `id`). Older payloads stay readable: a payload the full chain cannot read is tried with the chain without the id, then with the one-text purpose; a write seals with the full chain, and `encryptStored` binds the older ones in place (the same job as for clear values, so one run after the deploy is the whole migration, entity-t956). Until it ran, an older payload can still be moved, which is why the fallbacks go together with entity-715 (2) once no record holds one. The history value is not bound to the id: its readers build its purpose (entity-715 (1)).
- **Blind indexes** (2026-12-18, protect-45). `@Encrypted({ isSearchable: true })` keeps `_blind.<field>`, the `Protector.blind` of `@leyyo/protect` of the value's JSON text under the purposes `entity`, `blind`, the FQN, the field and the isolation values: the index of one tenant never matches another's, and the record id is left out, or nothing could be found. A list filter `eq`/`in` becomes `_blind.<field> in blindAll(values)` (every key not revoked), `not-eq`/`not-in` its `not-in`, so a key rotation needs no reindexing for the search to keep working; a value indexed under a revoked key is not found, as its payload no longer opens either, and `encryptStored` adds the index a record lacks (a field made searchable later). It is computed in the caller's isolation, so a filter across isolations is refused instead of being computed per isolation. Not done: `@Unique` on such a field (an index changes with the key, so two keys would let a value in twice; it would need the index under a key that never rotates), a normalization option (the application stores one spelling), and partial matches (a blind index only tells equality).
- **Values written before a field became `@Encrypted`** (2026-12-17, protect-6). A read keeps refusing a stored value that is not a payload (`ProtectedPayloadInvalidError`): taking it as clear would let whoever writes the store choose a record's value, unauthenticated, which is what the field is encrypted against. `repo.encryptStored()` protects such values in place with the purposes of a write. A value is clear when it is not of the form of a payload (base64url text, version byte 1, at least 50 bytes; the format of `@leyyo/protect`, read here since the package is only an optional peer); a value of that form is never protected again, also when no purpose of the record opens it (it is logged by its field). It has no `request…` and no worker topic like `upgradeStored`: no store condition tells a payload from a clear value (no type operator, and a text condition can't tell base64url apart), so asking would read every record anyway; the job pages through every record with a value in an encrypted field. The application runs it, or the worker at its start with `encryptsStored: true` for the deploy that made the field encrypted (every starting pod then reads those records; the CAS keeps concurrent runs safe). Like the schema upgrade it is a system write without hooks that leaves a `record-updated` (`isSystem`, no changed fields) when something reads that event, and keeps `updatedAt`.
- **Shared reads, jobs and copies** (2026-12-25, entity-t1126 to entity-t1146). A record that cannot be read (a payload that does not open, an `upgrades` function that throws) fails its own `get` only: `getMany` and lists leave it out and log the id, a bulk job goes on. The jobs of one event (cascade, mark, refs, stored rollups) go on too, over every owner entity, and then fail the event with `BulkUnreadableError` (entity-t1151, entity-t1152): an upgrade, a purge or `encryptStored` finds the record again at its next run, an event that counts as done never does. The unfinished moves of the record ACL follow the same rule (`listInternal` with `onUnreadable`, entity-t1153): every record and move that can be written is, the one that cannot keeps `isMoving`, and the error comes at the end. Only what is shown to a caller is lenient: `listInternal` and the ids `updateMany` reads throw (entity-t1148 to entity-t1150), since a missing record may grant something: a folder that denies the caller would drop out of the parents of the record ACL, and a record below a moved one would keep the allows of its old parents. A record `getMany` left out is not kept in the memo of the call, so a later `get` throws its error instead of "not found". A record of a newer schema still fails, since it tells of an older deploy that runs. The key of a page token is the place of the record in the store (`StoreQuery.after`), so `null` and missing sort keys page too. A cached record whose clear was refused is a miss until the clear is replayed. The outbox store reads due events page after page, passing the records it decided: a parked event with a long tail hid every other record. A remote source is cached for every caller unless it says `isCallerBound`: the reader cannot know the record rules of another service. The ClickHouse mirror versions a row by the clock of the source store, taken before the read, never by the arrival of the write.
- **The change of a live field to `@Encrypted`** (2026-12-24, entity-t1121 to entity-t1123). The order could not be right without a transition: `encryptStored` knows the field only in the version that declares it `@Encrypted`, and that version refused every old record until the job was done. `@Encrypted({ acceptsClear: true })` reads a value that is not of the form of a payload as it is. It stays off by default, as the refusal is what the encryption is for (whoever writes the store could plant a value, and a forgotten migration would never be noticed); instead of a silent failure the refusal now logs what to do. On, it warns at every start and with a count. The option is one of the field, not of the process, so it goes with the deploy that needs it and is seen in a review. A record with a clear value is not cached, since the cache never holds such a field in clear. A list leaves a field it cannot open out of its record and logs it, like a field computed on read that fails: dropping the record would make `total` and the page disagree, and failing the page let one record take every list down. `encryptStored` opens each field on its own, so one it cannot open keeps neither the rest of the record nor the run from going on.
- **Cost** (changed on 2026-12-23 with the item above). A write nothing reads the events of costs the record alone: measured on 2026-12-23 over 1 000 writes one after the other on PostgreSQL (the local container), a create is 1 statement (0.26 s for the thousand), an update 2 (0.54 s), a remove 4 in its transaction (0.79 s); with a reader that keeps a history, which is what every write did before, 4 (0.82 s), 6 (1.14 s) and 5 (0.90 s), and 3 000 outbox documents. With a reader: one outbox row per event, in a transaction with the record, and the bulk jobs replace each owner in a transaction of its own with its event; they write one event per changed record (a schema upgrade of a million records of an entity with a `record-updated` reader leaves a million events). Consumers subscribe to the topics they need: `EntityWorker` needs only the ref topics of the sources a `current` path follows and the delete topics of the sources an owner marks or cascades, `EntitySearchFeeder` the delete topics of the searched entities, the ClickHouse mirror those of the entities it copies, and all of them skip `record-created` and `record-updated` when the relay hands them every event (without a broker); the worker reads no store for a delete event no owner acts on. A feed keeps `entity.record-written`: a record's write leaves both events, and nothing triggers twice. The relay creates the topics of an entity before its first event.
- **Shape of the data** (todo [25], 2026-11-18). The handlers (`EntityWorker`, `EntitySearchFeeder`, `EntityLookupListener`, the ClickHouse mirror) check the data of an event with `entityEventCheck` before reading it: an object with a text `entity` and `id`, a number `revision` and an `isolation` of texts (the shared topics their own shapes); data of another shape is logged (`warn`, the topic only) and skipped, never a native `TypeError`, since delivering it again changes nothing.
- The lookup event has a topic per entity, `{entity}.lookup-changed` (`velo.catalog.Brand` -> `velo.catalog.brand.lookup-changed`: the FQN with each part in lowercase kebab-case, `entityNames.lookupTopic(fqn)`), following the leyyo rule `nam.3` (topics of one model). Since 2026-11-10 the four events that records of other entities act on have a topic per entity too, `{entity}.{event}` (`entityNames.eventTopic(fqn, event)`, the literal `EntityEvent`); `entity.record-written`, `entity.schema-outdated` and `entity.exchange-outdated` stay shared topics (`ENTITY_TOPICS`).
- Every event carries the record's identity and revision, `{ entity, id, revision, isolation? }` (`isolation` by name, only for an isolated entity; since 2026-11-08 no `urn` in the data), `dataVersion: 1`, and the URN as its key, so the events of one record stay in one partition, in order.
- Whether an entity needs a ref event is read from the dependency graph of every entity defined at the repository's first write. Whether it needs a lifecycle event is asked at every write: the derived readers from the definitions of the repositories of the service (read again when a repository is made), the declared ones from the hook set.
- The relay reads the oldest events (by `createdAt`, then revision), publishes them one by one and deletes each after publishing.
- **Order of events** (2026-11-19). The relay sorted by `createdAt`, `revision`, `seq` (until 2026-11-26: now `createdAt` only picks the records, see the next item), three top-level fields every event is written with (never paths inside `data`). Before, it sorted by `createdAt` and `data.revision`, which failed in two ways: the events of one write share a revision (the lifecycle event, the ref and lookup events, the caller's own events of `update(..., { events })`), and the caller's events carry the caller's `data`, which has no revision at all; so events of one write in one millisecond could go out reversed (`velo.geo.country-renamed` after `velo.geo.audit-written`). Now every write gives its events one `createdAt`, the record's `revision` after the write (the revision of the removed or trashed state for a remove or a trash) and `seq` 0, 1, 2, ... in the order written: the lifecycle event, then the repository's other events (`ref-changed`, `entity.record-written`, `lookup-changed`, in that order), then the caller's events in the order given. Events about an entity rather than a record (`entity.schema-outdated`, `entity.exchange-outdated`) have revision 0 and seq 0. The writes of one record have growing revisions, so its events keep their order across writes in one millisecond too. The outbox index is `createdAt, revision, seq` (`ix_leyyo_broker_outbox_created_at_revision_seq`, `EntitySchema`). Events written before 2026-11-19 lack both fields; every store sorts a missing value first (SQL++ collation in Couchbase and the memory store, `NULLS FIRST` in SQL (native in MySQL and SQL Server, set in PostgreSQL and Oracle), `null` first in MongoDB, the in-memory sort of the scans for Firestore, DynamoDB and Cosmos DB, which leave out documents without a sort path natively and so sort this query in memory), so an old event goes before the new events of its millisecond, which were written after it. That is safe: the relay drains an outbox in seconds; only old events of one record written in one millisecond keep no order among themselves (their `data.revision` is no longer a sort key), as the caller's events had none before. Delivery is at least once: a crash between the two, or a send that outlasts its claim, sends an event again; the bulk jobs are idempotent (4.3.2), and a worker reads the source's current state, never the event's copy.
- **Targets that are down** (2026-12-25, entity-t1154). A claim takes the closed routes of the relay and leaves their events out in its query, before its limit; an event of a closed route holds the later ones of its key. An event of a repository names no target, so it is matched by the route of its outbox. No fallback for a store that scans, unlike the document store of `@leyyo/outbox`: the query of a claim holds an `or` without closed routes too.
- **Order per record, not per clock** (2026-11-26, common-1371). `createdAt` is the clock of the pod that wrote, so sorting the whole outbox by it let two pods with skewed clocks send the revisions of one record reversed (pod A, 2 s ahead, writes revision 1 at 10:00:05; pod B writes revision 2 at 10:00:03; revision 2 went first), and a page cut by `createdAt` could hold revision 2 without revision 1. Now a round reads the outbox twice: the keys of the records whose events are due, oldest first by `createdAt` (only which records it takes, so no record starves), then every unsent, unparked event of those keys by `revision`, `seq`, `createdAt` (`key in [...]`, indexed by `key, revision, seq`, `ix_leyyo_broker_outbox_key_revision_seq`). One order for all records is each record's own order, so a page of it holds the first events of every record it touches; an event that waits after a failure, or one another relay claimed, holds the later events of its record in the round, whatever their `createdAt`. Unrelated records are not slowed: one more query per round, and a held record holds only its own events. The old events without `revision` sort first (as below), then by `createdAt`.
- **Claims** (2026-11-15). Every pod may run a relay. Before it sends an event, a relay claims it under the record's CAS (`claimedBy`, `claimedUntil`, held for `OutboxSettings.leaseMs`, 60 s): a relay that finds an event claimed by another relay whose claim has not ended, or loses the CAS, sends neither it nor a later event of its record in that round. So two relays never send one event at the same time, and the events of a record keep their order across relays (pod A slow on revision 1 no longer lets pod B send revision 2 first). A failed event gives its claim back with its attempt; an unavailable target too. A relay that dies holds its event until the claim ends; then another relay sends it. Claims rather than one elected leader relay: a claim needs only the event's own record and the CAS every store already has, while an election needs a lock or a lease kept somewhere else, and a dead leader stops the whole outbox until a new one takes over; a dead relay here holds only the events it claimed, and the other relays go on.
- **Not a lock (lock-2, 2026-12-02).** The relay's claim is not moved onto `@leyyo/lock`: it is part of the event's own record (`claimedBy`, `claimedUntil`), taken and given back by writes of that record under its CAS, and the send's delete and the failure's write are CAS writes of the same record, so the claim and the event never part. A lock of `@leyyo/lock` would be a second record per due event, written apart from it, and its fence would guard nothing the CAS does not already; `@leyyo/entity` cannot depend on it either (`@leyyo/lock-records` sits on `@leyyo/record`, which sits on `@leyyo/entity`). Unlike its siblings on the record layer, the claim's time is still the clock of the relay's pod (`Date.now()` in `OutboxRelay._claim`), so pods with skewed clocks judge a claim's end differently; moving it to the store's clock is its own change.
- **Failures** (2026-11-14). An unavailable broker or handler (`ServiceUnavailableError`) stops the round, and the events wait without counting a failure. Any other failure is the event's own: it counts `attempts`, records `failure` (the error's name) and waits until `retryAt` (`OutboxSettings.retryMs`, 1000, doubling up to 5 minutes) while the round goes on with the other events; the later events of its record (the same key) wait behind it, so they keep their order (2026-11-15: a round leaves out the keys of at most 1000 waiting records by name; when more wait, it sends only the failed events whose wait is over, each the first of its record, and no new event, logged once when it starts and once when it ends, so no event passes a failed earlier one of its record). After `OutboxSettings.maxAttempts` (10) failures it is parked (`parkedAt`) and logged as an error: it stays in the outbox and is never sent again (an operator sends it again with `Outbox.unpark`, 2026-12-25, entity-t1147, or by removing `parkedAt`), and the events of its record go on without it.
- The relay creates the topics before their first publish, since events may go out before a consumer exists: the shared topics at once, a topic of an entity (its events, its lookup changes) before its first event. It is started and stopped by the service (`relay.start()`, `await relay.stop()`), or by the lifecycle: `entityLoops.add(relay)` (below); `@leyyo/broker` is an optional peer dependency, needed only by services that run it.
- **Lifecycle host** (audit 3, section 7, 2026-11-16). The relay, the worker, the search feeder and the lookup listener were started by the application, while app-mono, scheduler-mono and playbook-mono put theirs into the lifecycle with a host. Opt-in and non-breaking: `entityLoops.add(loop)` (any object with `start()` and `stop()`) hands a loop to `EntityLoopHost`, which joins the application when the package is imported, starts the loops added at `@OnReady` in the order they were added and stops them at `@OnDrain` in the reverse order (add the relay last: it stops sending before the handlers it feeds stop). A loop added after the start starts at once; a failed stop is logged and the others still stop. A loop not added is started and stopped by the application as before. The relay's wait between rounds ends at once on `stop()`, and the loops of the relay and of the trash purge are observed from their start, so an error that ends them is logged, never an unhandled rejection.
- **Ticks of a platform cron** (entity-78, 2026-11-28). On an edge runtime or under a Kubernetes CronJob nothing runs between two calls, so a loop with timers never comes round. `EntityLoop` has an optional `tick(deadline)`: one tick's work, resolved when done, without a loop of its own. `EntityLoopHost` adds the round `leyyo.entity.loops` to `scheduledRounds` of `@leyyo/core` at `@OnBootstrap` (asked of the rounds by name, not kept in a flag, since a test may reset the rounds of core in between) and removes it at `@OnShutdown`; the round calls `entityLoops.tick(deadline)`, which ticks the loops added, in order and one after the other, skips the rest once the deadline passed and logs a failed tick without failing the round. `relay.tick` sends batches until one is short (the outbox is drained, or the deadline came); `worker.tick` purges the trash at most once per `TrashSettings.intervalMs`, because a cron may tick every minute while the purge is meant hourly. A started loop does nothing at a tick: the same process would otherwise send or purge twice; the claims would keep the events safe, but the work would be doubled. The waits of the running loops moved from `setTimeout` to `backgroundWork.retryLater` of `@leyyo/core` (`leyyo.entity.OutboxRelay.wait`, `leyyo.entity.EntityWorker.wait`), so they never keep a Node.js process alive and fall due at the next call on an isolate.
- **Tick-only on an isolate** (entity-648, decided 2026-12-23). Under `isolateBackgroundWorkHost` of `@leyyo/core` (an edge or function host, where nothing may run between two calls) a started loop runs only through `tick`, driven by `scheduledRounds`, never on a loop of its own: before, its wait fell due at the next `runDue`, so a round ran inside whatever call came next, outside the deadline of a scheduled invocation, and on top of the tick of the same cron. `entityLoops.isTickOnly` says so (the host of `backgroundWork` is the isolate host, asked at `start`); `EntityWorker.start()` then starts no purge loop and `EntityTrash.start()` no round, they plan no wait, and their `tick` does the work at the interval of `TrashSettings`, since the guard "a started loop does nothing at a tick" only looks at a running loop. `start` still does the rest (the topics of the hub, the upgrade requests), and on Node.js nothing changed. `tick` is required on `EntityLoop`, so no loop can be left out of the ticks unseen: the loops with no round of their own, which only take the events handed to them (`EntitySearchFeeder`, `EntityLookupListener`, `EntityTextListener`, `ClickhouseEntityMirror`), have a `tick` that resolves at once. The relay is `@leyyo/outbox`'s and follows its own host. Still open, outside this repository: which record adapters run `request` and a request-scoped store per request (the drivers and `RecordStoreHost` of `@leyyo/record`, leyyo/record-mono). The relay of `@leyyo/outbox` is tick-only under the isolate host too (leyyo/outbox-mono, 2026-12-23).
- **The broadcast of an ACL write is deferred work** (entity-648, decided by proposal (2026-12-23); the sibling of the job below). `recordParents.forget()` of `@leyyo/security-entity` published its broadcast without awaiting it and without handing it to anyone, so an edge call that wrote an ACL could be frozen before the other pods heard of it. It goes to `backgroundWork.defer` now, like the background move of `recordAcls`: the call's `waitUntil` keeps it and the stop waits for it. The write still does not wait for the publish, and a failed one is logged as before.
- **`encryptsStored` at the ticks** (entity-648, decided by proposal (2026-12-23)). The job of `EntityWorker`'s `encryptsStored` was started by `start` and awaited by nobody; on an edge or function host the isolate is frozen when the call that started the worker ends, so the job stopped midway and no tick took it up. Under `isolateBackgroundWorkHost` `start` now starts no such job, and `worker.tick(deadline)` runs it after the purge, awaited: the repositories one by one, none started after the deadline, the one running ended between two records when the deadline comes (a signal of the time left, beside the one of `stop`). A worker never started (a CronJob on Node.js) does the same at its ticks; a started worker on Node.js keeps the job of its start, and its tick runs no second one. So a deadline shorter than the whole job cannot hold it at the first records for ever, a paged bulk job takes a `BulkOptions.progress` (`BulkProgress`: the keyset condition after the last record handled, and the count so far): the job writes it after every record, and a run given the same object reads on after it. The worker keeps one per entity in memory and forgets an entity once its job ended, so this worker reads it no more. Nothing is stored for it (`prd.11`): a new isolate starts at the first record, where protected values are read and left, which costs reads but never correctness; a stored cursor would be a write with no reader on Node.js. `tick` still returns the purge count only. Open to the user: whether a job that must outlive many short-lived isolates needs a stored place.
- The wait of a failed event is computed by `retryTool.delayOf` of `@leyyo/util-retry` (audit 3, `y:prd.5.4`, 2026-11-16; a peer dependency of `@leyyo/entity` since): `retryMs` doubled per failure up to 5 minutes, without jitter, as before.
- **On the engine of `@leyyo/outbox`** (entity-800, 2026-12-11; `docs/stores.md` of leyyo/common-mono). `OutboxRelay`, its `OutboxSettings` and its loop are gone, without deprecation (leyyo is unpublished): the relay of `@leyyo/outbox` sends the events through `EntityOutboxStore`, an `OutboxStore` on the outbox collection of the repositories, set up with `EntityOutbox.create(name = 'main').configure({ store, collection, broker | handlers, ...tuning }).attach()` of the subpath `@leyyo/entity/outbox`, which defines the target `entity:<name>` (the broker by name or itself, the topics made before their first event, or the handlers in order). The repositories write as before: the event shape (`OutboxEvent`), the collection, the keys (isolated stores prefix them, so the store keeps the keys it claimed by event id) and the order fields are unchanged, and so is the order: a due event picks its record, the record sends its first unsent event by `revision`, `seq`, `createdAt`. What changed with the engine: a claim took one event per record at first, so the second event of a write waited one `intervalMs`; since outbox-89 (2026-12-11) a claim takes the due events of a record in order, up to its batch, and stops at the first one that is not due or another relay took, and the relay gives back the later events of a record after one of them fails in the round; a parked event now holds the later events of its record (the engine's rule, `outboxStoreSuite` [outbox-t33]) instead of letting them pass; leases and retry times are counted by the record store's clock (`RecordStore.now()`), which closes the item of **Not a lock** about `Date.now()`; the tuning is `leyyo.outbox.OutboxSettings`; the lifecycle is `OutboxHost` of `@leyyo/outbox` and a cron calls `outboxes.get('main').tick(deadline)` (no longer `entityLoops`); the 1000 held keys of a round are gone, since each record's unsent events are asked by its key. Messages written through the outbox itself (`outboxes.get('main').in(tx)`, a transaction of the record store) land in the collection with their own target, connection and payload text, revision 0. The rest of the items above describe the relay of this package before that day.

#### 4.3.6 Workers

Built on 2026-11-02. `EntityWorker` needs its topics from the hub of `@leyyo/core` in the `shared` mode (since 2026-11-10; it consumed four shared topics in the group `<service>.entity-worker` before) and runs the bulk jobs of 4.3.2 through the repositories of the owners; an owner entity without a repository in the service is left to the service that has it.

| Event               | Job                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ref-changed`       | reads the source's current record; for every `current` path and every changed field, writes the ref into owners whose copy differs (`Repo.refreshRefs`) |
| `record-trashed`    | `mark`: owners get `field._trashId` (`Repo.markOwners`); `cascade`: owners go to the trash with the source's trash id (`Repo.cascadeOwners`)            |
| `record-removed`    | `cascade`: owners are deleted for good; `mark`: the marks of the trash stay                                                                             |
| `schema-outdated`   | upgrades the stored records of the entity (section 10)                                                                                                  |
| `exchange-outdated` | fills a new currency into stored exchange amounts (5.5)                                                                                                 |

- **Batches.** A batch is selected by a condition the batch makes false: `path.id = $id AND path.field.id != $new` (then `path.field.id IS MISSING`, a second pass, since the condition list is AND only); `field._trashId IS MISSING` for a mark; `_trashId IS MISSING` for a cascade. A ref field holding a list has no such condition; its owners are paged through in a fixed order and compared in code.
- **Owners.** A propagation or a mark replaces the owner in a transaction of its own with its `{entity}.record-updated` (`isSystem: true`, 4.3.5), checking that its revision did not move, raises `_revision` and clears the owner's cache key; `updatedAt` and `updatedBy` stay (it patched the owner under its CAS until 2026-11-18). An owner whose entity is fed (search, `recordFeeds`) also gets its `entity.record-written` (12.1), as do the records of a schema upgrade and an exchange fill. A mark already in a ref is kept when the ref is written again. A cascade trashes or removes each owner in a transaction of its own, with its unique keys and its own events, so a cascade goes on down the graph.
- **A handler that is unavailable** (2026-12-25). The relay holds a whole target on a 503, which fits a broker, not a list of handlers: `EntityOutboxTarget` hands a 503 on only when the worker stops or every handler that acts on the topic (`OutboxHandler.handles`) is unavailable for the same connection, and wraps the 503 of one handler (`OutboxHandlerFailedError`), so it counts as a try. A notification that may have gone is final (`NotificationUncertainError`, 422), as in `SmsSendJob` of leyyo/sms-mono; the notifier reads the counts of the SMS or mail error, since it does not depend on those packages.
- **The event id for handlers in the process** (entity-1014, 2026-12-23; decided by Claude). The relay handed an in-process handler `handle(topic, data)` only, while the broker path sends the id of the event as the `event-id` header: a handler that keeps events (a history consumer the application attaches) had nothing to drop a second copy by but the fields of the event, and a record removed and created again under its id repeats them (revision 1 again). `OutboxHandler.handle` now has an optional third parameter, `meta?: OutboxEventMeta` with `eventId`, and `EntityOutboxTarget` passes `{ eventId: message.id }`, the same `message.id` it writes into the header for a broker, so one outbox row has one id on both paths and at every try (entity-t1015). An object rather than a bare third `eventId: string`: the next thing a handler lacks against a broker consumer (the `dataVersion`, the key) is a field, not a fourth parameter. No `headers` field in it: there are no headers without a broker, and the correlation id already reaches a handler through the context the relay sends in (`asl.correlationId`); a map with one invented entry would be a second way to say the id. Optional in the interface, since the handlers are also called by hub subscriptions and by hand (`hub.need(..., (data) => this.handle(topic, data))`), where no outbox row is known: `EntityWorker`, `EntitySearchFeeder`, `EntityLookupListener`, `Notifier` and the ClickHouse mirror are idempotent by reading the store and keep their two parameters, as do the handlers of other packages (`RecordRemovedCanceller` of `@leyyo/delayed-entity`), which compile unchanged.
- **Event handlers read the store, not the cache** (2026-11-15). Whatever acts on an event (the ref worker, the search feeder, the trash checks) reads the record from the store past the cache (`Repo.readIn`, `Repo.stateIn`): the cache may still hold the revision before the event's write, when an outage of the cache made the writer's retire fail (`_cacheCall` swallows every failure of the cache but a `DeveloperError`) or the relay delivered the event between the commit and the retire, and an older copy written into owners or into search would stay there for good, since no later event comes for it. The read refreshes the cache under the revision read. A record read at an older revision than the event's (a store or replica behind the write) fails the event with `RecordBehindError` (409), so it is delivered again (the relay counts it and parks it at last; the broker retries it). A record removed and inserted again under its id starts at revision 1, so an old event of it fails until it is parked or dead-lettered, and the new record's own events do the work.
- **Failures.** An owner that changed meanwhile is read again in the next batch (a paged job, for a ref field holding a list, reads it again at once, up to five times, then fails with `BulkStalledError`; before 2026-11-15 it left it stale); a batch that only meets concurrent writes six times fails the message with `BulkStalledError` (409, the entity only, never a store key), which the broker retries. A cascaded owner whose unique value was taken meanwhile stays in the trash and is logged; a job that leaves more than 1000 records aside fails with `BulkStalledError` too, so its batches stay bounded.
- **Stale events** (2026-11-14). Before a `mark` or a `cascade`, the worker reads the source from the store (`Repo.stateIn`, past the cache): a trash whose source is live again (inserted again with its id) or in another trash, and a remove whose source exists again are skipped, since the later write's own event does the work. A trash whose source is gone is acted on (2026-12-23): the purge may remove a marked record before the worker handled its event, and the owners are still marked or cascaded by it, then removed by the remove event that follows (section 9). A source without a repository in the service cannot be read; its event is acted on. The search feeder keeps a record that is live again in search when a trash or remove event comes late.
- **Stopping.** `stop` aborts the running jobs and the trash purge between two records (`signal` of `BulkOptions`): a job left this way fails with `WorkerStoppedError` (503), so its event is tried again, and the rest of the trash waits for the next purge.
- **Isolation.** A job of an isolated source stays in its isolation; a job of a global source reaches every isolation.
- **Trash purge.** Besides the events, every worker removes expired trash at intervals (section 9); `purgesTrash: false` turns it off.
- **Settings.** `WorkerSettings` (`leyyo.entity.WorkerSettings`: `batchSize` 500, `pauseMs` 0), `TrashSettings` (`leyyo.entity.TrashSettings`: `retentionMs` 300000, `intervalMs` 60000; until 2026-12-23 `retentionDays` 30 and an hour) and `OutboxSettings` (`leyyo.entity.OutboxSettings`: `batchSize` 100, `intervalMs` 1000) are `@Settings` of `@leyyo/core`: the application's `assets/settings/default.json`, in Kubernetes its ConfigMap, or OTA change them, and the worker and the relay read them at every event and round, so a change is seen while running. A value given in the constructor's options wins over them.
- **Lists.** A path through a `many` relation (`Mall.shops.countries`, two lists) is found with `any` conditions of `@leyyo/document` (one element matches all of them: `ANY v IN shops SATISFIES ... END` in Couchbase), and only the source's elements are changed in code; the owner's first field is patched under its CAS. The closing conditions are the same, inside the `any`, so a batch still ends when nothing differs. A ref field that holds a list (a `many` relation or enum inside a ref) has no such condition: its owners are paged in a fixed order and only those that differ are written.

### 4.4 Related values in and out

Built on 2026-11-08 (decided the same day, section 17).

- **Going in** (insert, update, replace), a single related value is one object and a list an array; anything else is `InvalidRefError`. An empty single value (`null`) is removed (`undefined`), an empty list is `[]`. A list keeps its order and drops repeated ids (also an id sent once as a code and once as an id). Enum fields follow the same rules.
- Only the first level's `id` is read; a name or any other key sent with it is dropped, the ref is built from the target's record.
- The `id` sent is an id when it has the form of the target's ids (a UUID for `uuid` ids, an integer or its text for `counter` ids), else a **code**, read through the target's code field (`@Unique({ isCode: true })`, 6.3); what is stored is always the id. A target without a code field or with given ids takes ids only. For a target of another service (a remote, 4.7) only the owner knows the form of its ids, so the owner tells them apart (built on 2026-11-08): every value goes to its `refsOf` as an id (a value with `::` never is one), and what it did not find goes to `refsByCode` (`POST .../refs/find` with `{ codes }`, 15), which answers each ref with its code under the code field's name, so the caller knows which code named which record. Only when the target class declares a code field and the remote has the route; a remote of an older contract takes ids only.
- A missing record fails the write with `RelationNotFoundError`. A relation to an entity with neither a repository nor a remote is the developer error `leyyo.entity.no-lookup-source`. `EntitySourceHost` checks the relations of every repository in a verify hook (`@OnVerify` of core 2.0.126, after every ready hook and the loads they deferred, so a remote or a repository registered in an `@OnReady` hook counts; 2026-11-28), so such a relation fails the start, not its first write (2026-11-27); the usual cause is a repository module nothing imports.
- **Going out** never fails because of a relation (5.2): a source that is missing, deleted or cannot be read (its service is down) is named `?{id}`, the same in every case. A failure to read is logged as a warning, a source that is gone at debug.

### 4.5 Relations read once per target

Built on 2026-11-08. The relation fields of an entity (its `@Relation` and `@Polymorphic` fields, nested refs included) form its relation map:

- **Write path** (`Repo._refs`): the related values of a record are collected per target entity over every field, and each target is read once: its ids with one `getMany`, its codes through the code field; all targets at the same time.
- **Read path** (`views`, reports): the refs of all the records are collected per target, and each target's lookups are read once, all targets at the same time (`_fill`). Report columns (14) run at the same time, so the reads of one target at the same step are joined.
- **Search documents** (`repo.searchDocument`, `docs/search.md`): the ids of every relation field of the record are collected per target and each target is read once (one `getMany`-like read in the record's isolation), all targets at the same time; the search lookups (`{ id, name, code? }`) are made from those records (built on 2026-11-08; it read one search lookup per related value).
- `getMany` reads the cache once (`MGET`) and the store once for the rest, in parts of `RelationSettings.partSize` (500); one key still uses a plain `get`. Reads of one repository and isolation in the same tick (`find`, `getMany`, `findBy`, `readIn`, ...) are joined into one batch, flushed after the promise jobs of the tick like a data loader, and a key read by another batch is waited for (single flight).
- **Request memo** (`asl.memo`, section 13): what a call read stays in its context for the rest of the call; a write of the record in the call forgets it, also one that failed because the record is not what the call read (a revision conflict, a record gone, a taken id, an abort of the store; 2026-12-31): the call that reads it again and tries again gets the record as it is now, and a conflict that names the current revision retires an older copy in the shared cache too (entity-t1277 to entity-t1280). Outside a context, and in the long-lived `app` context of the startup, there is no memo.
- **Local lookup cache**: the lookups read for views and reports stay in the process for `RelationSettings.lookupCacheTtlMs` (5 minutes), by entity, isolation, id and language, at most `lookupCacheMax` (10 000) of them, the oldest going first. A write of this process clears its record; writes of other pods and services clear it through the lookup events below, else through the time to live. A missing record is kept as "not found" for `lookupMissTtlMs` (see Cache-aside below). The write path never reads it: going in, a source must exist now.
- **Shared lookup cache** (built on 2026-11-08, opt-in): `RelationSettings.sharedLookupCache` names a cache connection of `@leyyo/cache` (leyyo/cache-mono); lookups are read from the local lookup cache, then from it (one `getMany`), then from the lookup source, local repository or remote alike, and what the source gave is written back (TTL `sharedLookupCacheTtlMs`, 10 minutes, as `cas.1.5`). One key per record holds its lookups by language, `{ "en": { id, name }, "tr": { ... } }`:

  ```
  <prefix>:<entity>:<isolation>:lookup:<id>    e.g. lookups:velo.shop.brand:t1:lookup:42
  ```

  `<entity>` is the FQN with each part in kebab-case (the FQN is the identity; a short repository name is not unique across services and a remote has none), `<isolation>` the values joined with `.` (`-` for a global entity), as in the record keys of section 13. `<prefix>` is the connection's prefix, by default the service name; each service keeps its own (since 2026-11-08 no shared prefix is needed): the writer retires its own key, and every other service retires its own key when its `EntityLookupListener` hears the record's lookup event.

- **Invalidation**: after every write of a record (`_invalidate`: update, trash, remove, the bulk jobs) the writer retires its shared key (`retire` of `@leyyo/cache`: the value goes and the key refuses the readers' writes, made with `setIfNewer` at revision 0, for 60 seconds), so a read that started before the write cannot put the old lookup back. With `RelationSettings.lookupEvents` (off by default: the events need an outbox relay; a project turns it on in its settings), an update that changes the lookup (a lookup field's stored value, or a computed lookup key's value), a `trash` and a `remove` of a live record also write `{entity}.lookup-changed` (4.3.5, the leyyo rule `nam.3`) to the outbox, in the write's transaction, keyed by the record's URN so the events of one record keep their order; an insert never does (no cache holds a missing record). `EntityLookupListener` consumes the lookup topics of every lookup source of `lookupSources` (the local repositories, so the pods of the service hear each other, and the remotes) as a broadcast consumer (`isBroadcast`, `nam.9.7`: the group `<service>.entity-lookups.<instance>`, so every pod hears every event), and for each event clears the record from the local lookup cache and retires its key in this service's own shared lookup cache (its connection, its prefix); every pod retiring the same key is fine. It reads `lookupEvents` at `start` and whenever a lookup source is added: with it off it subscribes to nothing. A lookup source added after `start` (a repository made, a remote registered: `lookupSources.onAdded`) restarts the consumer with every topic, in the same group. Without a broker it is a handler of the relay, matching the lookup topic of the event's entity. `EntityWorker` does not consume lookup topics. An entity whose FQN gives no valid topic (a part with `_`, `$` or other signs, or starting with `leyyo.`, the broker's own topics) is refused with `leyyo.entity.invalid-topic-fqn` when its repository is made or its remote is registered (`entityNames.assertTopics`, 2026-11-12), whether `lookupEvents` is on or not: its other event topics (`{entity}.record-trashed`, ...) come from the same name, so none of its events ever stops the relay's round. Schema upgrades and ref refreshes write no lookup event; they reach other pods through the time to live.
- **Texts of the text server** (2026-11-10, leyyo/i18n-mono): the names of enum values and the texts that describe an entity (`meta`, `property`, `actions`) are read from `@leyyo/common-i18n` at every read and cached nowhere here, so a live source of `@leyyo/i18n-client` keeps them current with nothing to clear. The translated texts of records (`@I18n` fields) are the records' own: with `TextSettings.shouldTakeResourceTexts` on (off by default; a service whose texts are translated on the text server, its `server` mode) `EntityTextListener` listens to `{entity}.i18n-resources-changed` (the leyyo rule `nam.3.6`) for every repository with `@I18n` fields, through a channel shaped like `textBrokerOf(...)` of `@leyyo/i18n-broker` (no dependency on it), and writes each changed `@I18n` field of a resource into the record whole, with an ordinary update; that update's `{entity}.lookup-changed` clears the lookups other services hold. The resource key is the record's id unless `idOf` says otherwise; an isolated entity needs `within`, which runs the write in the record's isolation; a removed resource leaves the record as it is.
- **Cache-aside** (`cas`) holds here, negative caching too (2026-12-14, entity-26; the user, 2026-11-17, against the decision of 2026-11-08 to keep no missing record): a record the source did not answer (removed, trashed, never there) is kept as "not found" in both levels for `RelationSettings.lookupMissTtlMs` (5 minutes, `cas.1.5`; 0 keeps none), the shared key as `{ "!": true }` (`!` is no language tag), so a view naming a removed record reads the source once, not every time. A read that failed keeps nothing (`cas.1.6`). What brings a record back clears it everywhere (`cas.1.4`): a recover and an insert of an entity with given ids clear the local entry and retire the shared key, and with `lookupEvents` write `{entity}.lookup-changed`, so every other pod and service forgets it too. An insert of a uuid or counter id writes no event: no view can have named that id before. A key retired by a write refuses the "not found" of readers for its guard (60 seconds), like their lookups. An unavailable shared cache only costs a read of the source.

### 4.6 Polymorphic relations

Built on 2026-11-08. `@Polymorphic()` (or `@Polymorphic({ isMany: true })`) is a relation to a record of any entity, stored as `RecordRef`, `{ entity, id }` (section 17, "A record's identity"):

- No isolation is stored: the record is in the owner's isolation or global. Going in, the entity must have a repository or a remote, and a local entity of another isolation is `InvalidRefError`; the record must exist (`RelationNotFoundError`), and the id or code rules of 4.4 apply.
- It follows nothing and nothing follows it: it is not part of the dependency graph (4.3.4), so it is historical and a deleted record leaves it as it is (`onDelete: 'keep'`); going out, a missing record is `?{id}`.
- It is filtered by `entity` and `id` (`about.entity`, `about.id` when `about` is `@Filterable`).
- It is never part of a ref.

### 4.8 Files (2026-11-27)

Built on 2026-11-27 (todo file-48). A file is a record of an outside file service, behind a file
hook of `@leyyo/file` (leyyo/file-mono, `docs/design.md`, "The file hook"); the entity keeps only
its id. `@FileRelation({ hook?, isMany?, isWrapped? })` marks the field: `FileRef` (`{ id }`),
a list, or `FileRefWrap` (`{ lookup: { id }, custom }`, read as `FileWrap`); `hook` is the name
in `fileHooks`, `main` by default.

- Going in, a file sent as the lookup a read or an upload gave keeps only its id (a wrap keeps its
  `custom`), a list drops repeated ids, `null` clears; another shape is `InvalidRefError`. The
  files the write gains are checked with one `lookups` per hook; a missing one is
  `RelationNotFoundError`.
- Claims and releases go through the outbox only: one `entity.files-changed` in the record's
  transaction, with per hook the files gained (`claim`) and lost (`release`); a removed record
  (`remove`, the trash purge, a cascade) releases everything (`isReleaseAll`, a `release` without
  files); a trashed record keeps its files until it is removed (the purge, minutes later). The owner
  is `{ urn, id }`: the FQN with the isolation values, and the id. The event's key is the record's
  URN with `#files`, so the calls of a record keep their order without waiting behind its other
  events while the file service is down. `EntityWorker` handles it (every service needs the shared
  topic and acts only for its own entities); a failed call fails the event, which the relay tries
  again and parks after `maxAttempts`. A call straight after the write, with the outbox as a
  fallback, was dropped: a failed call retried later could run after the call of a later write and
  claim a file the record had already let go.
- Going out, `lookupSources.file(hook)` gives the `FileLookup`s, in parts of
  `RelationSettings.partSize`, never cached (a link may be signed and expire); a file the service
  lacks, or a hook that cannot be read, is `?{id}`.
- `@leyyo/entity` never imports `@leyyo/file`, also not as an optional peer: it reads `fileHooks`
  on `globalThis` (`Symbol.for('@leyyo/file/hooks')`) and calls a hook by its shape
  (`EntityFileHook`: `lookups`, `claim`, `release`), like `RemoteLookupSource`, so an entity
  application without files installs nothing more. An entity with file fields whose hook is not
  attached stops the start (`leyyo.entity.file-hook-missing`, `EntityRepoHost`), and its first
  use in a test.
- A file field is not a relation of the dependency graph: nothing follows it and it follows
  nothing; it is never part of a ref, filtered or searched (today).
- `upgrades` that change a file field and `setInternal` leave no `entity.files-changed`.

### 4.7 Models of another service

Built on 2026-11-08. Every entity FQN has a **lookup source** (`lookupSources` of `@leyyo/entity`): the local repository, or, for an entity of another service, its `@Remote` (section 15), registered once: `lookupSources.remote(Bike, inject(BikeRemote))` (by class, or by FQN). A remote's `lookupsOf` and `refsOf` routes answer the same shapes as a local repository (`repo.lookups(ids)`, `repo.refs(ids)`), so a relation map works the same for a local and a remote target:

- going in, the remote's `refsOf` gives the refs (cut to the shape the target class declares), then its `refsByCode` those of the values it did not find as ids (4.4);
- going out, its `lookupsOf` gives the lookups, through the local and the shared lookup cache (4.5; only for a remote given by class, whose isolation is known), which this service clears when it hears the owner's `{entity}.lookup-changed`;
- ids are sent in parts of `RelationSettings.partSize`. The address comes from the `@Remote`'s config.

**A target named by its FQN** (built on 2026-12-27, asked for by the user: in a large system a relation should not need the class of another service). `@Relation('velo.tax.TaxCode')` stands next to `@Relation(() => TaxCode)`:

- The target is the loaded entity class with that FQN, else a stand-in that declares the `id` and what the ref interface says (below), one per FQN (`src/named-targets.ts`). It is asked for on every read of the relation, so a class that loads later takes its place; the stand-in never claims the FQN and is not in the registry, so it is no entity of the service (graph, schema task, announcement).
- **The ref interface** (2026-12-27, asked for by the user: nothing of another service should need a class). The fields of the ref come from the interface `{FQN}Ref`, which `leyyo extract` records in `types.json`: `interface TaxCodeRef extends BaseRef, leyyo.Namespace<'velo.tax'> { country: CountryRef }`. Each field but the `id` is the ref of another entity, one or a list, found by its own name in the same way, so nested refs work to any depth; another type is `leyyo.entity.invalid-ref-type`. Without the interface the ref holds only the `id`. A nested ref counts as `current`; whether a copy follows its source is said by the relation. An application's merged `types.json` keeps the ref interfaces of its packages (cli-t1062).
- A code is not taken and the lookups are not cached here, because the code field and the isolation of the owner are not known; for the same reason the isolation is not checked.
- A name that is not a full FQN is `leyyo.entity.invalid-relation` when the class loads; a wrong but well-formed one has no source and fails the start (`leyyo.entity.no-lookup-source`).
- `@Inverse` and `@Rollup` keep taking a class: they read the fields of their target.

### 4.9 Kinds, inverses and roles (2026-12-02)

Built on 2026-12-02 (todo entity-657 and entity-658, set `mid` by the user on 2026-12-01).

- **Kind, derived.** A relation's kind (`RelationKind`) follows from its options and is never an
  option itself, so two sources can never disagree: `@Relation` alone is `many-to-one`, with
  `@Unique()` on the field `one-to-one`, with `isMany: true` `many-to-many`. `@Unique({ with })`
  keeps it `many-to-one` (many records may still name one target); `isMany` wins over `@Unique`.
  It is written out where the relation is read: `RelationField.kind`, the edges of the graph
  (4.3.4), the models `announced` to the entity hooks (`EntityModelInfo.relations`) and the JSON
  Schema of the field.
- **Inverse.** The one-to-many side is not stored; the many side holds the ref. `@Inverse(() =>
Order, 'company') orders` on `Company` names it, so documents, diagrams and computed fields know
  it: its kind mirrors the relation (`one-to-many` for a `many-to-one`, the same for the others),
  its role is that relation's. It is read lazily from the target, since two entities may name each
  other. It is no field of the record: no `@Field` (nothing writes, reads, filters or answers it)
  and no other entity decorator. `entityMeta.verify` (the start of the repository) refuses an
  inverse whose target is no entity or whose target field is no `@Relation` back to this entity
  (`leyyo.entity.invalid-inverse`). It is no edge of the graph: the graph holds what is stored.
- **Role.** `role: 'parent' | 'peer'` on `@Relation`, seen from the record that holds it (the
  child), `peer` by default. It could not be derived: `onDelete: 'cascade'` is close, but a peer may
  choose it too. A `parent` defaults `onDelete` to `cascade` and `mode` to `current`; the options
  of the field win, and the parent's defaults win over the entity's (the field says more than the
  entity). A parent is single (`isMany` is `leyyo.entity.invalid-role`): a record of many owners
  would go to the trash with any one of them, the reason `cascade` takes single relations only
  (4.3.3). Documents draw ownership (`parent`) apart from association (`peer`) by it.
- **Trees.** A `parent` relation to the same entity describes a tree more plainly than
  `cycleDepth` (4.2): `@Relation(() => Folder, { role: 'parent' }) parent` with `@Inverse(() =>
Folder, 'parent') children`. Trashing a folder cascades to its children level by level (4.3.6),
  under one trash id. The ref of a node keeps `{ id }` of its
  parent unless `inRef` and `cycleDepth` say more; a list of ancestors (4.2) stays the way to query
  a whole subtree.
- **JSON Schema.** `@Relation` puts a rule on its field that never fails and gives only its part
  of the schema: `x-leyyo.relation: { target, kind, role }` (an annotation in
  JSON Schema 2020-12, an `x-` extension in OpenAPI 3.1), so OpenAPI, AsyncAPI and `schemaOf` of
  `@leyyo/doc` carry it with no change in leyyo/doc-mono. The part is read when a schema is built,
  from the resolved definition, so `@Unique` counts whatever the order of the decorators; a DTO
  mapped from the entity (`PartialType(Line)`) finds the entity through the metadata of the class
  that declared the field. Only a field with `@Field` is in a schema, as before.
- **Filters in JSON Schema** (2026-12-10, asked by a front end): `@Filterable` puts the same kind of rule on its field, `x-leyyo.filter: { ops, isFavorite?, isRegex? }`, read from the resolved definition and from `filterCheck.typeOf`, so the operators in the schema are the ones the repository takes (`FIELD_TYPE_OPS`) and only the fields it allows to filter (`pag.2.8`) carry it; nothing is written by hand a second time. `isFavorite` (`@Filterable({ isFavorite: true })`) is for the front end only: the field is in the filter row by default. A field the caller may not see (`viewer`) is still in the schema, which is the same for every caller; the repository refuses it with the same error as a field that is not filterable.
- **Manifest.** The manifest of `leyyo extract` (`ManifestRelation` of leyyo/cli-mono) reads the
  decorators from the source and derives `kind` and `role` by the same rules, with the `@Inverse`
  sides and their `inverseOf` (2026-12-02); cli-mono cannot load this package, so its tests mirror
  the rules on a fixture of their own.

## 5. Fields

### 5.1 Metadata

Built on the field registry of `@leyyo/core` (`@Field`, `@Pii`, validators); every decorator is defined through `registry.define(...)`, in the `entity` category, and needs `@Entity` on its class.

```ts
@Entity('velo.catalog.Bike', { isolation: ['tenant'], mode: 'historical' })
class Bike {
  @Field('leyyo.core.PlainText')
  @Filterable()
  @Sortable()
  name!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  code!: string;
  @Field('leyyo.core.PlainText')
  @Derived((d) => slug(d.name), { from: ['name'], when: 'insert' })
  slug!: string;
  @Relation(() => Brand, { mode: 'current' })
  brand!: BrandRef;
  @Enum(StatusItems, { inRef: true })
  status!: Ref<Status>;
}
```

- A field enters the entity's own ref only through `inRef: true` on `@Relation` or `@Enum`, so a ref holds nothing but ids by construction.
- `entityMeta.of(cls)` reads a definition, `entityMeta.ref(cls)` its ref shape, `entityMeta.verify()` checks every entity (targets, isolation, `_` fields, the fields that `@Derived` and `@Unique` name) and warns about plain `...Id` text fields and refs deeper than three levels.

| Flag                               | Meaning                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------ |
| `pii`                              | personal data (from `@leyyo/core`)                                                         |
| `readonly` / `writable` / `hidden` | field access; owned by IAM, never declared on the entity                                   |
| `search`                           | `@Search('high' \| 'middle')`: the field's level in the search document (`docs/search.md`) |
| `ignoreHistory`                    | its values stay out of the lifecycle events of a reader that keeps a history, 4.3.5        |
| `maskHistory`                      | such a reader gets `***` in place of its values, 4.3.5                                     |
| `keepHistory`                      | such a reader gets its secret, protected, for the reason given, 4.3.5                      |
| `filterable` / `sortable`          | the whitelist of `FilterRequest` fields (`pag.2.8`)                                        |
| `clonable`                         | copied by clone                                                                            |
| `i18n`                             | value is an `I18n` map, flattened to the caller's language in views and lookups            |
| `@Relation` / `@Enum`              | relation or enum, with target, mode, `inRef`, `isMany` and `cycleDepth`                    |
| `@Polymorphic`                     | a relation to a record of any entity, `{ entity, id }` (4.6)                               |
| `unique`                           | see 6.3; `isCode` marks the code callers may send instead of the id                        |

### 5.1.1 Filled views

`repo.view(doc)` gives a record as stored, without `_` fields; `repo.views(docs)` (and `viewOf`) fill every ref, nested ones included, with its source's lookup:

```ts
brand: { id: 'b1', name: 'Corvelli', icon: 'corvelli.svg', country: { id: 'TR', name: 'Türkiye' } }
```

- One read per target entity for the whole list, all targets at the same time, through the lookup source of the target (4.7), the local lookup cache and the cache: no read per record (4.5).
- A source that never existed, no longer exists, has a ref marked deleted (`_trashId`) or cannot be read gives `{ id, name: '?{id}' }`, nothing more (5.2). Whether a related record never existed or was deleted is not information for the outside, least of all for front ends (decided 2026-11-19; views had `isDeleted: true` before): no view, lookup answer, HTTP or GraphQL answer tells them apart. `lookupsOf` leaves out gone and unknown ids alike, `lookup` / `GET .../lookups/:id` answer `RecordNotFoundError` for both. Inside the service the repository still knows it (debug logs, workers, cascades). The stored ref stays as it is.
- **A related record the caller's query filter hides is named by its id only** (2026-12-02, entity-689; the user, on Claude's proposal): `{ id, name: '?{id}' }`, as a gone one, never its name, its display fields or what its ref keeps (`country`, nested refs); a lookup is not display data that escapes the filter. The lookups come from the lookup cache, keyed by isolation and never by caller, so after the cache `_fill` asks each local target that has a filter for the call (`read`, `_hiddenOf`) which of the shown ids it may see: one query of the ids only (`id in [...]` under the target's isolation and filter, `select: ['id']`, in parts of `RelationSettings.partSize`) per target entity for the whole view, list or report, never cached across callers. No query for a target without a filter (or with no answer), for jobs, tasks and events without a token (`_isCaller`, the system, as for relation writes), inside `queryFilters.without`, and for a `@Remote` target, whose owner answers `lookupsOf` with its own rules; an answer `none` hides every id without a query, and a check that fails hides them all (logged). Hidden and gone look the same, so a reader does not learn that a record it may not see exists. Enum values are not filtered: a query filter restricts the records of an entity, and an enum list has none. REST and GraphQL alike (entity-t690 to t693).
- Polymorphic relations (4.6) are filled the same way, with the lookup of their record.
- The HTTP controller answers filled views.

### 5.2 Lookups

The lookup has fixed keys and types, the same for every entity, so a list item looks the same everywhere: `id`, `name` and the optional `icon`, `color`, `bgColor`, `url`, all strings.

```ts
@Entity('velo.Status', {
  lookup: { color: { from: ['isActive'], compute: (d) => (d.isActive ? '#2e7d32' : '#c62828') } },
})
class Status {
  @Field('unknown')
  @I18n()
  @InLookup('name')
  title!: I18nText;
  @Field('leyyo.core.PlainText | undefined')
  @InLookup('icon')
  icon?: string;
}
```

- A key comes from one field (`@InLookup(key)`) or one function of the entity's `lookup` option, not both; a field filling a key is a text, or an I18n text for `name`.
- Without a name source the lookup takes the `name` field, else the id; empty keys are left out.
- A lookup holds only stored fields of the record itself (2026-12-14, entity-604). A lookup is
  cached (`lookupCache`, `sharedLookupCache`) and embedded in the refs of other records and
  services, and all of them are cleared only when its own record is written. A `@Rollup` changes
  with the records of another entity and a `@Derived` of `when: 'read'` is never stored, so
  neither may fill a key: `@InLookup` on one, or a function naming one in `from`, is refused when
  the entity is read (`leyyo.entity.invalid-lookup`, entity-t874). A stored `@Derived`
  (`insert`, `always`, `if-empty`) changes only with its record and is allowed.
- A function names the fields it reads: `{ from: ['first', 'last'], compute: (d) => ... }`
  (entity-t875); a field it reads and does not name is `undefined` in it.
- So a lookup is read with only its fields: `lookupSelect()` gives `id`, the `@InLookup` fields
  and the `from` fields, used by `GET .../lookups` and by `repo.lookups(ids)`, the read behind
  the lookup caches when they miss. `repo.lookups` reads the records by their keys in parts, past
  the record cache, and takes only those fields of them (entity-t873). Before, it read whole
  records through the record cache, and a computed key made every lookup list read whole records.
- By key and never by a query (2026-12-24; from 2026-12-14 until then it was a query with
  `select`): the caches keep the answer, and a query of Couchbase or of a DynamoDB index is behind
  the writes, so a record named right after its insert was cached as "not found" for five minutes
  and an old name for ten. A consistent query is no way out: on DynamoDB it scans the table. The
  price is that the store sends whole records on a miss (entity-t1100).
- A lookup never carries a URN (2026-11-01, confirmed 2026-11-08).
- Going out never fails because of a relation (2026-11-08): a stored id whose source is missing or
  cannot be reached answers `{ id: '55', name: '?55' }`, the id with a `?` in front as its name, so a
  record keeps its relation on screen. Going in, a missing source fails the write.

### 5.2 Derived fields

```ts
@Derived((d) => textSlug.create(d.name), { from: ['name'], when: 'insert' })
slug!: string;
```

- `from` lists the fields it depends on, so a partial update of `name` knows that `slug` must be computed again.
- `when`: `insert` (once, then fixed; slugs used in URLs), `always` (every time a source changes), `if-empty`.
- The date breakdown for reports is not a `@Derived` field: it has a decorator of its own, `@DateParts` (5.6).

### 5.3 Fields the model does not know

- An entity sets a policy for fields in the store that the model does not declare:
  - `preserve` (default): left as they are on read; `replace` merges with the stored document, so they are never dropped silently,
  - `strip`: dropped on write,
  - `reject`: a write that carries one fails.
- Fields defined at run time (a tenant adds "age" to its form) live in one container, `ext: { age: 30 }`, never at the root. Their definitions (name, type, flags) come from config or a store and go through the same metadata as declared fields.

### 5.3.1 Parts of other packages (2026-12-25)

A package adds typed fields to an entity it does not own: `@EntityPart(FQN, { of, at })` on a class of its own, under a path of the entity (`extensions.doorEng`). Unlike the run-time fields of 5.3, these are known when the application starts and have everything the entity's fields have.

- The part is declared as a `@Field` of the entity's class, with a generated class for each object on the way. So the pipeline, OpenAPI, GraphQL and the field rules of `@leyyo/security` see nested DTOs and need no knowledge of parts.
- `EntityDefinition.fields` holds the decorated fields of a part under their dotted paths, with `part` naming the class. The graph, the indexes, the unique keys and the workers join paths with dots already; only the places that read a value go through `fieldPath`.
- Nested and not flat: an object per part was chosen over a name prefix at the root, so a package's fields stay together, can be removed at once and cannot meet a field the entity gets later. A path segment is camelCase without a dot; a filter name gets no quoting. Keys that are FQNs are kept in a registry above this package.
- Writes merge along the way to the parts, by key, since a caller usually knows one part and not the others: a key that is not given stays, also in `replace`; `null` removes it. A part itself is a value, replaced whole. A part equal to the stored one is not checked again, so a record written before a type grew stricter can still change elsewhere.
- Decorators not made ready for parts are refused through `requiresClass`, never ignored. `@InLookup` and the record markers speak of the whole record and stay refused for good.
- A part added after the entity's fields were read stops the start (`leyyo.entity.late-part`): an `EntityApi` reads them when its module loads, and the fields would be missing there without a word.
- `compute` of a derived field gets the part only. A value from both the record and a part is left to the application's `beforeUpdate`.
- Left open: `changed` and the values of the lifecycle events, `@IgnoreHistory`, `@InEvent` and `clone` know the top-level field only (its history value leaves the `@Secret` fields of the parts out and is one payload when a part has a `@Pii` field; a key no loaded part declares has no marks and goes in clear); the field rules of a write are checked inside the part by its class.

### 5.4 Texts (`assets/i18n`)

Labels come from one file per language, `src/assets/i18n/{language}.json` (always inside `assets`, copied to `dist/assets/i18n/` by the build), keyed by FQN:

```jsonc
// src/assets/i18n/tr.json
{
  "velo.catalog.Bike": {
    "meta": { "title": "Ürün", "title#plural": "Ürünler" },
    "property": { "title": "Başlık", "title#hint": "Buraya başlığı girmelisiniz" },
    "actions": { "clone": "Kopyala", "clone#confirm": "Bu ürün kopyalansın mı?" },
  },
  "velo.shop.Region": { "europe": "Avrupa", "europe#short": "AB", "asia": "Asya" },
  "velo.shop.error": { "OrderLockedError": "{{orderId}} numaralı sipariş kilitli" },
}
```

| Root key              | Holds                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------- |
| an entity FQN         | `meta` (the entity's own texts), `property` (field labels), `actions` (action labels) |
| an enum FQN           | one text per key                                                                      |
| `<service-fqn>.error` | the error texts of the service, by error class name                                   |

- The loader flattens every file to `key → text` of its language: `velo.shop.Region.europe`, `velo.catalog.Bike.property.title#hint`.
- `#` starts a variation, on any key: a property (`title#hint`, `title#placeholder`), an action (`clone#confirm`), the entity's own texts (`title#plural`), an enum value (`europe#short`) or an error (`OrderLockedError#hint`). A missing variation is missing; it never falls back to the plain text.
- A regional language falls back to its base (`tr-TR` → `tr`); the language is the call's (`callLanguage` of `@leyyo/core`).
- Enum values get their label as the name in views, own enum fields and enum refs at any depth alike: `region: { id: europe, name: Avrupa }`. The texts are found under the FQN of the value list, given by `defineLiteral(RegionItems, 'velo.shop.Region')` of `@leyyo/core`; a list without an FQN, or a value without a text, keeps the value as its name. The language is the entity context's (`entityContext.use({ language })`), else the call's. In GraphQL (`@leyyo/entity-graphql`) every list has its own lookup type named after its FQN, `BikeCategoryLookup` for `velo.catalog.BikeCategory`, implementing `interface Lookup` with the key as `id: ID!` (not the GraphQL enum); an enum field is typed with it (`[BikeCategoryLookup!]` for many), so a list served over GraphQL needs `defineLiteral` (else `leyyo.entity.graphql.unnamed-enum`). Each lookup type may grow fields of its own later (decided 2026-11-19).
- A class guard of an `EntityResolver` covers its own operations and the record fields (`brandRecord`, only for the relations named in `records`; none by default since 2026-12-26, because the guards of the target's own resolver don't cover them; read with the caller's query filter); the generated lookup fields (`brand`, `category`) follow the access of their parent, marked `opens-security` (`leyyo.entity.graphql.FollowsParent`), as they only hand on what the parent's view holds (graphql-229, 2026-12-02). The field rules of the parent's DTO still hide them.
- `entityMeta.texts(Bike)` gives an entity's texts by group, `{ meta, property, actions }`, each by key (`title`, `title#hint`), in the entity context's language (else the call's); `@leyyo/common-i18n` reads the groups below the entity's FQN as keys `property.title`.
- The literals of the package and of `@leyyo/entity-types` get their FQNs with `defineLiteral` in `src/literals.ts` of `@leyyo/entity` (the literal files hold only their lists), so their texts are found by their lists too.
- Reading the files is the job of `@leyyo/common-i18n` (leyyo/common-mono, built on 2026-11-02), which also takes texts from a text server and over the air. `@leyyo/entity` registers its guard with `import.meta.url`, so its `assets/i18n` is found, and registers the folder of `@leyyo/entity-types` too, which has no guard of its own (its only runtime code is its literal lists).
- Stereotypes (`stereotypes` of `@leyyo/core`): an `@Entity` class is a `dto:entity`, a subclass of `Repo` a `repository` (over `service`, so an injectable repository stays a repository). `lookup` and `ref` are types, not classes, so they have no stereotype.
- How the language of a call is found (mapping unsupported languages, e.g. `pt → es`, `az → tr`; a locale to its language; the default language) is a separate topic, for later.

### 5.5 Exchange amounts

Built on 2026-11-06. An amount is stored with its value in every exchange currency, so lists and reports sum it in any of them without rates:

```ts
@Field('object')
@Exchange({ at: 'saleDate' })
total!: MoneyDimension<ExchangeCurrency>;
// stored: { currency: { id: 'usd' }, amount: 100, rateAt: '2026-11-06',
//           values: { try: 3450, usd: 100, eur: 86.25, inr: 8625 } }
```

- `MoneyDimension` is in `@leyyo/entity-types`, generic over the currency so it needs no dependency; the currencies are `ExchangeCurrency` of `@leyyo/caller-geo` (`TRY`, `USD`, `EUR`, `INR`, upper case like the ISO 4217 codes of `CurrencyCode` they are a part of). The list may grow, never shrink; a test of caller-geo fails when a published value is gone.
- The application gives the currencies and the rates once: `entityContext.use({ exchange: { currencies: ExchangeCurrencyItems, rates: (day, from) => ... } })`; `rates` says what one unit of `from` is worth in each currency on a day. Where the rates come from (a central bank, a service) is the application's business.
- Clients write `currency` (`{ id }`, an enum value is an object) and `amount`; the repository writes `values` and `rateAt`, input for them is ignored. The day is the UTC day of the `at` field, else of the write.
- Historical: the values stay while the amount, the currency and the day stay, also when rates change later. A changed one computes them again.
- Values are rounded to 2 decimals. An unknown currency or a non-finite amount is `InvalidExchangeError` (422); a day without rates is `ExchangeRateMissingError` (503).
- A new currency: when `EntityWorker` starts, every repository with exchange fields counts the amounts that lack a currency, across every isolation; if there are any, it writes `entity.exchange-outdated` (`{ entity }`). The worker that gets it runs `repo.fillExchange()`: each record under its CAS, the missing currencies at the rates of its `rateAt`, `_revision` raised, `updatedAt` kept. A record whose rates are missing is logged and left.

### 5.6 Date parts

Built on 2026-11-06. `@DateParts()` on a date field stores its parts next to it, so lists and reports filter and group by them without date functions (and ClickHouse gets plain columns, 12.1):

```ts
@Field('leyyo.core.PlainText')
@DateParts()
@Filterable()
saleDate!: string;
// stored: saleDateParts: { dateKey: 20261106, year: 2026, quarter: 4, month: 11, week: 45,
//                          weekYear: 2026, day: 6, dayOfWeek: 5, hour: 9 }
```

- Always UTC, like the date. `week` is the ISO 8601 week, which belongs to `weekYear` (1 January 2027 is in week 53 of 2026); `dayOfWeek` is 1 (Monday) to 7.
- The repository writes them on every write, and removes them when the date is gone; input for them is ignored. An entity never declares a `...Parts` field of such a date (`leyyo.entity.invalid-date-parts`).
- System dates take the entity option: `dateParts: ['createdAt']` writes `createdAtParts`.
- The parts are filtered, sorted and grouped like their date: `saleDateParts.month` when `saleDate` is filterable; `createdAtParts.*` always.
- `datePartsTool.of(date)` gives the same parts in code.

## 6. Identity and keys

### 6.1 Ids

- An id is a `string`, an integer or a `bigint`; the entity declares which.
- JSON has no `bigint`, and Couchbase keeps numbers as doubles. A `bigint` id is stored and sent as a string and converted in the core, never in a driver.
- An id is unique **within its isolation**. The physical key includes the isolation: `t1::101` in the entity's own collection; a global entity's key is its id: `TR`. Ids never contain `::`. The same collection holds the unique key documents (`unique::code::t1::foo`, only on stores without unique indexes, 6.3) and the id counters (`counter::t1`).
- Numeric ids come from a counter per isolation (a counter document in Couchbase).
- An event, a key and a call of another service name an id as a **text**, while a ref stores a counter's id as
  the number it is, and a store compares a value with its own type only. So every job that looks for the refs
  of an id known as a text (cascade, mark, `refreshRefs`, `rollupIn`, the check of `restrict`) builds its
  condition with `idIs` / `idForms` of `repo.ts`, which asks for both forms when the text is a number
  (entity-t1244 to t1250). A polymorphic parent is a URN, a text in both places.
- String ids of `ids: 'uuid'` (the default) are UUID version 7 since 2026-11-27 (todo entity-33; `uuidTool.v7()` of `@leyyo/util-uuid`, RFC 9562): they start with the time, so new keys go into a B-tree index in order instead of splitting its pages (a clustered primary key of MySQL InnoDB above all) and sort roughly by creation. Records made before keep their version 4 ids; nothing reads the version, so both work side by side. Trash ids and outbox event ids stay version 4.
- **Keys that start with the isolation** (built on 2026-11-13, todo [6], opt-in): with `hasIsolationKeys` of the record store (`.isolationKeys(true)` of the document adapters' setups and of the memory store) every key a repository writes starts with the isolation values, `_` for a global entity: the record and its trash record (`t1::101`, `_::TR`), the unique keys (`t1::unique::code::foo`), the id counter (`t1::counter`) and the outbox events (`t1::<uuid>`; the entity-wide `entity.schema-outdated` and `entity.exchange-outdated` events `_::<uuid>`). Off by default, so existing stores keep `unique::code::t1::foo`, `counter::t1` and bare UUIDs; turning it on for a store with records needs a data move. It exists for Cosmos DB, whose transactions stay in one partition: `cosmosRecordPartitions.partitioner` of `@leyyo/record-cosmos`, given to `.native({ partitioner })` of `DocumentCosmos`, takes the first segment of the key, so each first isolation value (a tenant) gets a logical partition of its own (20 GB, about 10 000 RU/s each) and a record's transaction stays in it. Not yet run on an account (todo [6]).

### 6.2 URN

Not stored; derived from the entity's prefix, its isolation values and the id (an id is unique only within its isolation, so the URN carries it). Since 2026-11-08 it is only a derived key (event keys, logs): a record is named by `{ entity, id }` (`entity` its FQN), with `isolation` only for an isolated entity (section 17): `repo.identity(doc)` gives it (`RecordIdentity` of `@leyyo/entity-types`), `repo.urn(doc)` the derived key.

| Shape  | URN                                                                                                  |
| ------ | ---------------------------------------------------------------------------------------------------- |
| view   | no (since 2026-11-08; it was yes)                                                                    |
| lookup | no                                                                                                   |
| event  | as its key only; the data carries `{ entity, id, isolation? }`, which generic consumers read (4.3.5) |

### 6.3 Unique fields

- `@Unique()` on a field, or `@Unique(['tenant', 'code'])` for a composite one. Unique is always within the isolation.
- Read with `repo.getBy('code', 'foo')` (throws when missing) and `repo.findBy('code', 'foo')` (`undefined`); the field name is typed. No generated `getByCode` methods.
- A field unique together with other fields is read with their values too (built on 2026-11-13, todo [14]): `repo.findBy('slot', 's1', { group: 'g1' })`, a ref by its id or as `{ id }`. `withValues` names exactly the `with` fields, each with a value, else the developer error `leyyo.entity.unique-with-values`; a field without `@Unique` is `leyyo.entity.not-unique`. The key document is the one the write made (`unique::slot::t1::s1::g1`), the query of a store with unique indexes compares the field and each `with` path, and the cache link of the value carries the `with` values (`#slot:s1&g1`, each part encoded).
- Values are case-sensitive: `Foo` and `foo` differ. Normalizing (slugs, lower case) happens before the repository.
- A store with unique indexes enforces it natively (built on 2026-11-12, todo [7]): MongoDB, PostgreSQL, MySQL, Oracle and the memory store report `hasUniqueIndexes`; Couchbase, Firestore, DynamoDB, Cosmos DB and SQL Server do not. Elsewhere every unique value gets a key document (`unique::code::t1::foo` → `{ id }`), written with `insert` in the same transaction as the record.
  - The unique index of a field is `ux_<collection>_<fields>` over the isolation paths, the field (a ref by its id, `brand.id`) and its `with` fields, partial on `_trashId` missing (on MongoDB the partial filter is `_trashId: null`; a trashed record always carries the trash id, a UUID, so it is left out). `entitySchema.uniques(repo)` gives them; `leyyo run entity.schema` makes them (section 12), never the repository.
  - On such a store the repository writes and removes no key documents (insert, update, trash, remove, the upgrade and cascade jobs alike), maps a `StoreExistsError` whose `index` is one of its unique indexes to `UniqueConflictError` of the field (also inside a transaction, where `key` may be missing, and for a replace), and `findBy` reads with a consistent query on the field and the isolation instead of the key document.
  - The two ways differ at the edges: a key document compares the text of a value (`1` and `'1'` are one value; `null` and `''` are no value), a unique index the stored value (`1` and `'1'` differ; `null` and `''` are values on most stores, so two records with `null` may conflict); a record missing a `with` field is left out of the index. Unset a unique field instead of writing `null`.
  - A missing unique index is not seen (decided on 2026-11-12): neither the record stores nor `@leyyo/document` list indexes, so a repository cannot check at start, and a store with unique indexes takes duplicates while the index is missing. `entity.schema` is therefore a deploy step before the service writes (README); when duplicates got in meanwhile, the run fails with `StoreExistsError` naming the index, and the records are fixed by hand. A check at start can follow once the stores can list their indexes cheaply.
  - Key documents written before, on a store that has unique indexes now, are no longer read; they are excluded from lists (`_revision` missing) and can be removed by hand.
- A conflict throws an error class of its own, extending `ConflictError` of `@leyyo/core`, with the field in its params. A store that buffers the writes of a transaction (DynamoDB) reports a taken key only when it commits; the repository remembers which field each key of the transaction claims and maps the conflict there too (2026-11-07).
- A trashed document does not block a new one with the same value.
- A unique field that callers may send instead of the id (a `code`) never has the form of the
  entity's id (2026-11-08): no UUID for a string id, no integer for an integer or `bigint` id; it is
  checked when the record is created. So an incoming related value in the id's form is an id, any
  other value a code, read through the unique field; what is stored and answered is always the id.
  An entity without such a field takes ids only.
- Built on 2026-11-08: the field is `@Unique({ isCode: true })`, unique on its own, a text, at most
  one per entity (`leyyo.entity.invalid-code` at definition). A repository with given ids
  (`ids: 'given'`) has no id form, so a code there is the developer error
  `leyyo.entity.code-needs-id-form`. Every insert and update refuses a code in the form of the
  id (a UUID for `uuid` ids, an integer or its text for `counter` ids) with `InvalidCodeError`
  (422).

## 7. System fields

| Field                    | Type            | In answers | Notes                                                                                                                        |
| ------------------------ | --------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `createdAt`, `updatedAt` | ISO 8601 string | yes        | always UTC, always milliseconds: `2026-11-01T09:30:00.000Z`; sorts as text; drivers convert to native types where they exist |
| `createdBy`, `updatedBy` | `SysUser`       | yes        | see 7.2; sent as `SysUserView`                                                                                               |
| `_revision`              | integer         | yes        | starts at 1, raised on every write; optimistic lock; an edit page sends it back (`?revision=`)                               |
| `_actions`               | string list     | when asked | never stored; see 7.4                                                                                                        |
| `_trashId`               | string          | never      | present only when trashed; the id of a Trash entity                                                                          |
| `_schema`                | integer         | never      | schema version, present only on versioned entities                                                                           |
| `_auth`                  | object          | never      | the record ACL of `@leyyo/security-entity`; its tokens tell who holds which group or role                                    |

The fields sent are part of every entity (the leyyo rule `pag.3`, the user, 2026-11-25):
`SystemFields` of `@leyyo/entity-types` types them, the answers of `@leyyo/entity-http` carry them,
and `fields` selects them. The other `_` fields stay in the backend.

### 7.1 Fields a write may not change (2026-11-10)

- `update`, `replace` and `upsert` (and the `unset` option of `update`) refuse another value of a
  system field (`id`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy`, `_*`, the isolation
  fields, the date parts) or of an `@Immutable` field with `FieldNotWritableError` (400, the
  fields in `params.fields`). The same value as stored passes, so a record read and sent back
  unchanged is fine; `insert` writes immutable fields, never system fields.
- The values compared are those that would be stored, after the pipes of the `@Field`s (a trim,
  a case) ran (2026-11-15): a value equal to the stored one only before its pipes (a stored
  `N-1` from before a trim existed, sent back as read) is a change and is refused, and a value
  the pipes make equal to the stored one is none. System fields are compared as given, so they
  are refused, never silently dropped. The record markers below are checked on the same values.
- `@Immutable` marks a field written once (an order number, a code). A caller with the
  permission `glo:set-immutable` (every entity) or `<entity FQN>:set-immutable` (one entity) may
  change it; such a change is logged (`warn`). `set-immutable` is a reserved action of Leyyo:
  nobody declares it, and an application does not name an action of its own so. The project
  group's form (`this:set-immutable`) waits for where a service learns its group (common-mono
  todo [8]). System fields stay closed to everyone.
- Record markers (2026-11-15): a field with a record marker of `@leyyo/security` (`@Owner`,
  `@Parent`, `@Classification`, `@Boundary`; found through the registry by the tag
  `record-marker`, so `@leyyo/entity` does not depend on the security package) is closed to a
  caller's `update`, `replace` and `upsert` unless the caller has the permission `set-marker`
  (`glo:` or the entity's FQN; logged). A dedicated permission, not `set-immutable`: correcting a
  written-once code must not let anyone take a record over or declassify it. Like `set-immutable`
  it is a reserved action of Leyyo. Jobs and events without a token write the markers as the
  system (the caller rule of `fieldGuard.authorizeWrite`). A caller's `insert` fills an empty
  `@Owner` with its user and needs `set-marker` for another owner; a `@Parent` set or changed by a
  caller must be readable by it (the relation's target, else an entity that `@ContainsRecord` this one),
  else `RelationNotFoundError`. A plain-id parent of an entity that no repository `@ContainsRecord` is
  not checked.
- `replace` keeps an immutable field it is not given; it removes only the other declared fields.
- `upsert(id, input)` is an `update` when a live record has the id and an `insert` under that id
  when none has, so immutable fields are locked or set by whether the record exists; for entities
  with given ids. Its cache clearing is either case's.
- The permissions come from `entityContext.permissions()`: the `PERMISSIONS` of the call
  (`@LoadPermissions` of `@leyyo/core`) unless `entityContext.use({ permissions })` reads them
  elsewhere.

### 7.2 Who wrote (2026-11-25)

```ts
interface SysUser {
  user?: string;
  client?: string;
  actor?: string;
  kind?: string;
  source?: string;
}
```

It was the tuple `[client, user?, actor?]` (2026-11-08 to 2026-11-25), before that
`[user, client?, actor?]`. Named parts, because lists filter on them (`createdBy.user eq 'u1'`, every
store reads a JSON path; a tuple needs a position) and a new part breaks no stored record.

- `user` is `jwt.sub`, `client` is `jwt.azp`, `actor` the direct actor of `jwt.act` (RFC 8693),
  read from the call's context through `entityContext` (below); applications wire them to
  `caller.userId`, `caller.clientId` and `caller.actorId` of `@leyyo/caller`. An actor equal to the
  user is left out.
- `kind` is the kind of the call's context (`asl.kind`: `http`, `graphql`, `ws`, `grpc`, `event`,
  `mqtt`, `cron`, `cli`, `command`, `app`, `test`), or `task` while a task of `leyyo run` runs
  (`{ kind: 'task', source: 'fleet.import-bikes' }`: the lifecycle runs it in its `app` context
  at the `lock` stage, where `callHandler.source` would name the stage), `source` what names the
  call within it (the task of `leyyo run` while it runs, else `callHandler.source` of
  `@leyyo/core`, written by each transport since 2026-11-25: `PUT /users`, a topic, a job, a stage; a CQRS command keeps its caller's, and no `cli` context writes one yet).
  `entityContext.use({ source })` may read it elsewhere, and the topic of an `event` or `mqtt` call
  is read from `messaging.destination` when a transport did not write it.
- A write without an incoming client (a job, a command, the start) has no `client`; the service
  never writes its own name there: every record of its store is its own, and `kind` with `source`
  say more.
- Empty parts are left out; `{}` means nothing was known.
- Lists filter on `createdBy.*` and `updatedBy.*` (texts; `eq`, `in`, `null`, ...); they never sort
  on them.
- **Answers name them** (the user, 2026-11-25): `views` turn `user`, `actor` and `client` into
  lookups (`SysUserView`), the users through `users.hook(...)` (the users service), the clients
  through `clients.hook(...)` (the OIDC service), one ask per hook for all the views, a lookup kept
  10 minutes in the process. One object may serve both hooks. Without a hook a part is
  `{ id, name: id }`; an id the hook does not know, or a hook that fails, is `{ id, name: '?{id}' }`
  (a warning in the log). Events and history keep the ids: a name in an event would go stale.
  An exception to the ref rule on purpose: a ref is refreshed by a worker when its source
  changes; these ids come from other services and sit in every record, so they are named when read.
- **Stored tuples.** `sysUserUpgrade()` of `@leyyo/entity` is a ready step of the schema upgrades
  (section 10) that turns a tuple into the object: `[null, "u1"]` becomes `{ user: "u1" }`,
  `["billing-service"]` becomes `{ client: "billing-service" }`, `[null]` becomes `{}`; a value
  that is already an object stays. An application enables it per entity by raising its schema:

  ```ts
  @Entity(FQN.of('Bike'), { schema: 2, upgrades: { 2: sysUserUpgrade() } })
  ```

  A tuple's order is told by its time, never by its values (`["billing-service"]` is a client in one
  order and a user in the other): `sysUserUpgrade({ userFirstBefore: '2026-11-08T10:00:00Z' })`
  reads a `createdBy` written before that moment (by its `createdAt`, `updatedBy` by its
  `updatedAt`) as `[user, client?, actor?]`.

- Values come from the call's context, never from parameters. `@leyyo/entity` does not depend on `@leyyo/caller`, which needs the HTTP server; cron jobs and consumers use repositories without it. The application wires the readers once:

  ```ts
  entityContext.use({
    client: () => caller.clientId,
    user: () => caller.userId,
    language: () => caller.language,
    isolation: { tenant: () => ctx.tenantId },
  });
  ```

The audit fields carry no prefix: clients show, filter and sort them. The mechanism fields start with `_`; an exception to the leyyo naming rules for document fields only:

- every `_` field belongs to the repository: removed from input; views send only `_revision` (and
  `_actions` when asked),
- an application field starting with `_` is a `DeveloperError` at startup,
- no `forbiddenSet` list is needed.

System fields are exempt from the ref rule (`createdBy` holds plain ids, named when read; `_trashId` is a plain id).

There is one date format; the legacy `useIsoDate` switch is gone.

### 7.3 Fields of an answer (2026-11-25)

The leyyo rule `pag.2`: `fields` in the query of `GET /x`, `POST /x/filter` and `GET /x/:id` names
the paths to send (`?fields=name,brand.id,tags[].name,createdBy`), `*` the whole record. Without it
a list sends the `@InList` fields with `id` (the whole record when the entity marks none) and a read
by id the whole record. `repo.selectOf(fields, 'list' | 'one')` checks the paths (a field of the
entity or a system field, no index, at most 50; else `FilterFieldError` with `use: 'select'`) and
gives the `select` of `list` (pushed to the store) or of `pick` (a read by id cuts the record it
read). A view of a cut record names only what it has.

### 7.4 Actions (2026-11-25)

The leyyo rule `pag.4`: `actions=true` adds `_actions` to each record of an answer, the actions the
caller may take on it, as full verbs. For a file list like Google Drive's, where one user may edit a
file and only see its neighbour.

- Candidates: `update` (the entity serves `replace` or `patch`), `delete` (it serves `remove`), the
  action of every own route with `@AuthorizeRecord(...)`, and the verbs of
  `@Entity(..., { actions: [...] })`. Never `see` (every record sent is seen), `create` or `clone`
  (the type permission to create, plus seeing the record: the front end reads it once).
- An action stays when the caller holds it on the type (`permissionCheck.has(action, fqn)`), the
  record matches the record rules of that action (`queryFilters.ask({ ..., action })`, asked once
  per action and call and matched in memory with `storeMatcher`) and `actionsOf(doc, allowed)` of
  the repository keeps it. `actionsOf` only narrows (a state rule: an approved invoice is not
  updated); `update`, `replace`, `trash` and `remove` apply it too and refuse with
  `RecordActionDeniedError` (403), so the answer and the writes agree.
- The record ACL is read for it even when `fields` leaves it out; it is never sent.

### 7.5 The record as stored (2026-11-25)

`GET /:id/raw` (`repo.raw(id)`, the route `raw`) sends the record exactly as the store holds it, for
an admin or support view: every field with the repository's own (`_auth`, `_schema`, `_trashId`),
personal and secret values as stored (no PII rule applies), encrypted values as their payloads,
relations as their refs, an older schema not upgraded, a trashed record too; read from the
store, past the cache. A sensitive route (the user, 2026-11-25): it needs the permission
`<entity FQN>:raw` with no fallback (`RawDeniedError`, 403; without a security hook it is refused),
the query filter of the call (`read`) still applies (a hidden record is 404), and every call is
logged (`info`) with the caller and the id, never the values.

## 8. Isolation

```ts
@Entity(FQN.of('Bike'), { isolation: ['tenant'] }) // or ['region'], ['tenant', 'region'], none
```

- Values come from the call's context, never from parameters (`ctx.1.2`).
- Written on insert, never changed afterwards; the field is a ref: `tenant: { id }`.
- Added to every read, query, unique lookup and aggregation, to cache keys and to Couchbase key documents.
- **Fails closed**: a missing context value fails the call; a query never runs without the condition.
- Refs: an isolated entity may embed a global one (bike → country), never the other way round, and never one of another isolation; checked at definition.
- An isolation value is never empty and never holds `::` (2026-11-18, todo [25]): keys join the isolation values and the id with `::` (6.1), so `["a::b", "c"]` and `["a", "b::c"]` would share a key. A call whose context gives such a value fails with `IsolationMissingError` (fails closed, like a missing value), an event or a job that names one reads no record (`readIn`, `stateIn`), and a key is never built from one (`leyyo.entity.invalid-isolation`), as ids are refused (`RecordNotFoundError`).
- Crossing it is explicit (built on 2026-11-18, todo [28]): `repo.across(options?)` is a read-only view over every isolation, or the isolations of `options.isolations` (each a map of isolation names to values, joined with OR; a name left out takes every value; an empty list reads nothing). It has `find`, `get`, `getMany`, `exists`, `list` and `lookups`, and no writes:
  - Every call asks `permissionCheck.has('across', <entity FQN>, { fallback: false })` of `@leyyo/core`: a security hook answers for `<entity FQN>:across`, and without one the call is refused, `AcrossDeniedError` (403). The view is made without a check, each call checks, since permissions belong to the call.
  - Every call is logged at `info` (`records are read across isolations`) with the entity, the read, the caller (`[client, user, actor]`), the names of the isolations of the view and how many ids were asked for (a list: the fields of its filter and sort, never their values). The ids and the isolation values go to a `debug` line only (entity-799, 2026-12-15): a given id can be personal data (an email, a phone number) that the log does not know to mask.
  - The query filter of the call (the record rules of `@leyyo/security`) still applies, and trashed records are not read: only the isolation is crossed.
  - A read by id with the record's isolation reads its key (through the cache); without it the ids are looked up with one query over the view (past the cache), which only ids of the form `uuid` allow: a counter or a given id repeats in each isolation (`leyyo.entity.across-needs-isolation`).
  - `list` takes filters, sorts and `select` like `repo.list`, but no search text (a search answers in one isolation, `FilterFieldError`). A global entity has nothing to cross (`leyyo.entity.across-global`); a name the entity has not or a value with `::` in `isolations` is `leyyo.entity.across-invalid-isolation`.
  - The workers still read across isolations internally, without a permission: they are the system.
- Storage strategy: a field in a shared collection first, behind an interface, so a collection or scope per tenant can come later.

## 9. Soft delete

- **Soft delete stays, the trash left** (the user, 2026-12-23, the rule `prd.11.5`: "completely"). Marking a record deleted and removing such records from their own store is the repository's work. A system that keeps deleted records, lists them and restores them is not: it is built outside, from the events. Removed on 2026-12-23: `repo.recover`, `repo.listTrash`, `repo.findTrashId`, the permission `<entity FQN>:trash` with `TrashDeniedError`, `TrashedRecord`, `TrashItem` of `@leyyo/entity-types`, the routes `GET /trash` and `POST /:id/recover`, the event `record-recovered` with its worker jobs (unmark, cascade back), its derived needs and its handling in the feeder and the mirror, the hooks `beforeRecover` and `afterRecover`, `CascadeAction` `recover`, the collection of trash records (`trashes`, `RepoOptions.trashCollection`) and their texts. Kept: `repo.trash` (its name too), the read filters and their indexes, `purgeTrash` and its loops, `mark` and `cascade`, `record-trashed` and `record-removed`.
- `_trashId` instead of `isDeleted`: it names the delete operation. `repo.trash(id)` returns it; the records cascaded with the record and the marks in their owners carry the same id, and so do `record-trashed` and the hook contexts, so a reader groups what one delete took.
- What a delete does to the owners is declared on the relation or the entity (`onDelete`: `keep`, the default, `mark`, `cascade` or `restrict`; 4.3.3, which says why `detach` is left out). A cascade never leaves its isolation.
- Every read gets `_trashId` missing, next to the isolation. A live document never carries the field, not even `null`:

  | Store              | Not trashed                        |
  | ------------------ | ---------------------------------- |
  | Couchbase          | `` `_trashId` IS MISSING ``        |
  | MongoDB            | `{ _trashId: { $exists: false } }` |
  | PostgreSQL `jsonb` | `NOT (doc ? '_trashId')`           |

- Trashing clears the record's cache keys, links and unique key documents. A marked record is read by nothing but `raw` (7.5), the jobs that work on stored records (upgrades, `encryptStored`) and the purge.
- **The purge** (built on 2026-11-06, changed on 2026-12-23). `repo.purgeTrash()` removes for good the records marked deleted whose mark is older than the wait: `trashRetentionMs` of the entity, else `TrashSettings.retentionMs`. Every `EntityWorker` (and `EntityTrash`) runs it for every repository at the start and every `TrashSettings.intervalMs`; a second pod finds nothing to do. `repo.purgeTrash(before)` removes earlier or later, e.g. from a job. Each removal is a `remove` of the system: its hooks, its `record-removed`, its files released; the owners that cascade follow through that event.
- **The wait is 5 minutes** (the user, 2026-12-23: the purge of soft-deleted records from their own store "need not be long, 1 to 5 minutes"; 5 minutes and the round of a minute by proposal, by the session that worked the todo, not by the user yet). Until then the default was 30 days (`retentionDays`, `trashRetentionDays` of an entity, whole days) and a round every hour: the wait was the window in which `recover` worked. With recovery gone nothing here needs a long one, and the settings count milliseconds now (`retentionMs`, `trashRetentionMs`, `intervalMs` 60000), so a marked record is gone 5 to 6 minutes after its delete. It stays a setting: `0` removes at the next round, a product that wants the records to stay in the store longer sets more. What leaned on the long wait, checked:
  - _The recover window._ Gone with recovery.
  - _The mark and cascade jobs of the worker._ A purge may now remove a record before the worker handled its `record-trashed` (a relay that is behind, a broker that retries). The order of the events keeps that right, not the wait: the purge writes `record-removed` after `record-trashed` under the same key, the worker acts on a trash event whose source is gone (4.3.6, "Stale events": only a source that is live again or in another trash makes it stale), so the owners are marked or go to the trash with the trash id, and the remove event that follows removes the cascaded ones and keeps the marks (entity-t1053, entity-t1054). The other order (a broker that delivers the remove first) ends the same: the remove takes every owner of a cascade, live or marked, and the trash event then finds none.
  - _Cascaded records._ They are purged by their own repository too, each by its own mark, also in a service without a worker; before, only the record of the `trash` call had a trash record and the cascaded ones went only through the remove event.
  - _The search tombstones._ Their age is their own (`SearchTombstoneSettings`, below) and never followed the trash.
  - _Files._ A marked record kept its files so it could come back; it still keeps them until the purge, which releases them minutes later.
  - _Stored records marked long ago_ (before 2026-12-23, or written by hand with an old `updatedAt`) go at the first round after the deploy.
- **No collection of trash records** (2026-12-23; decided by proposal, by the session that worked the todo, not by the user yet). A `trash` wrote a trash record (`trashes`: the entity, the ids, the count, `createdAt`) in the transaction of the delete, and the purge paged by it (`entity, createdAt`). Its `ids` served `recover` and `isCascaded` of the trash list; with both gone only the purge read it. The purge now pages the record collection itself: the records with `_trashId` and `updatedAt` before the cutoff, on a partial index of the marked records (`updatedAt, id`, across isolations, which replaces the index of the trash list and the index on `_trashId` that `recover` looked records up by). `updatedAt` is the time of the mark: the mark writes it, a marked record is refused by every write of a caller, and the jobs that still touch it (a schema upgrade, `encryptStored`, a mark in one of its refs) keep `updatedAt`; a later write could only make a record wait longer, never go earlier. Picked because it is the simpler one that is right, not measured: one document and one collection less per delete, no second place that can disagree with the record (the purge had to check "still in that trash"), and every marked record is purged by its own repository. The batch makes its own condition false (the record is removed), so the purge has no offset (4.3.6). An existing `trashes` collection is not read any more and may be dropped.
- **What was deleted travels in the events, for a reader that keeps a history** (2026-12-23; decided by proposal, by the session that worked the todo, not by the user yet). `record-trashed` and `record-removed` carry `values` like `record-created` does, only for a reader that declared `hasValues` (`entities.hook({ lifecycle: { hasValues: true } })`, `entities.$leyyo.hasHistory`, 4.3.5): the fields the record held when it went, each as `{ before }` (never `after`), a `@Pii` or `@Encrypted` one as a payload of `@leyyo/protect` with the history purposes (`isProtected: true`). It is the same collection of values and the same code as for a create and an update (`_historyValues`), no second one: fields with `@IgnoreHistory`, the system fields and the `_` fields do not travel (until 2026-12-26 only marked fields did), so a product can restore a record from its event, but not who created it and when. Both events carry them (a reader may attach between the mark and the purge; the purge opens the stored record only when the values go). With no such reader nothing is copied or protected, and with such a reader and no data protection a delete of an entity with a protected history field is refused like its create (`leyyo.entity.history-without-protection`; entity-t1052, entity-t1056).

- **Holds** (built 2026-12-30, entity-1255; the choices by proposal, not by the user yet). `recordHolds` keeps the holds of the central application in the memory of every pod: taken whole at the start (`hold.list`), changed by `hold.changed`.
  - _It fails closed._ Once a service takes holds, an unknown list removes nothing: an answer with one hold nobody can read is not taken at all, since that one holds something unknown.
  - _A purge asks for the list again_ (at most every 10 seconds, and only when there is something to purge), as a broadcast missed by a pod that was cut off would otherwise delete a held record. A caller's `remove` trusts the memory: a delete of the application must not wait for the central application.
  - _The list replaces what is held_, and the changes heard in the last two minutes are done again on it, as an answer may be older than they are.
  - _Checked in the transaction of the remove_, after the record was found, so a held record a caller may not see is still "not found". 423, not 409: nothing the caller changes in the request helps.
  - _The bulk jobs page past held records_ (`_page`): `_bulk` reads the same first page again and would stall on more than 1000 of them.
- **The erasure of a person** (built 2026-12-30, protect-149; the choices by proposal, not by the user yet). It is here and not in `@leyyo/protect`: it is about records.
  - _`@DataSubject` on one field_, so the personal fields of a record belong to one person. Two persons in one record would need to say which field is whose.
  - _Checked at the start_, not on the day somebody asks.
  - _The link to the person goes with an anonymized record._ An id that stays is a pseudonym, and the records of one person stay together under it.
  - _Anonymizing is an update_ (`_updateOnce` with `isErasure`): derived fields, unique keys, files, refs, search and hooks follow, the caller's rules do not apply.
  - _`unlinked`_ exists because a report that is silent about an entity reads as "nothing there".
  - _A record marked deleted is removed_, also where live ones are anonymized.

- **The trash component** (decided 2026-11-16, built 2026-12-19, entity-24): `@leyyo/entity-trash`, a workspace of its own. What soft delete is (`trash`, `purgeTrash`) stays in the repository; the component is what runs over time.
  - `EntityTrash` is an `EntityLoop`: at the start and every `TrashSettings.intervalMs` it calls `repo.purgeTrash()` of every repository and `purgeTombstones` of the tombstone keepers it was given. `EntityWorker` keeps its own purge (`purgesTrash`, on by default), so a service with a worker and no `EntityTrash` behaves as before; two loops find nothing to do twice. A service with both turns the worker's off.
  - **Tombstones.** `searchIndexHook` wrote a tombstone in `{index}_tombstone` for every record that left search and never deleted one. Its hook now has `purgeTombstones(before)` (`SearchTombstones`; a hook of the application may have it too): the tombstones whose `at` is before the time, of every entity. The time is `SearchTombstoneSettings.retentionDays` (7) before now, on the tombstone's own age: a tombstone has to outlive the longest redelivery of an event of its record, which has nothing to do with the wait of the purge, and an entity without soft delete leaves tombstones too. Seven days is above the retention of a dead letter topic played again within a week; a longer one is set in the settings.
  - **The order of search writes.** `@leyyo/search` has no conditional write. External versioning (`version_type=external` of OpenSearch and Elasticsearch) exists on two of the eighteen engines only, so the order is kept by a lock per record instead: `SearchIndexHookOptions.writeTurn` runs the read of the stored revision and the write of a record in a turn, and `searchWriteTurn()` of `@leyyo/entity-trash/lock` gives the turn on `locks.withLock` of `@leyyo/lock` (`entity-search:{index}:{document id}`; a turn not given within `waitMs` is `LockHeldError`, so the event is tried again). Opt-in, as it costs two calls to the lock store per write; the base knows only the function, never `@leyyo/lock`. A search engine takes no fence, so a write that outlives its lease is not stopped; the lease (30 s, renewed) is far above a write.

## 10. Schema versions

```ts
@Entity(FQN.of('Bike'), {
  schema: 3,
  upgrades: {
    2: (d) => { d.brand = { id: d.brandId }; delete d.brandId; },
    3: (d) => { d.status = { id: d.status }; },
  },
})
```

- An integer per entity, raised only when the model changes; optional. A document without `_schema` is version 1.
- The project's version is not used: it changes on every commit and covers every entity.
- Reads upgrade old documents step by step (lazy); the next write stores the new version.
- Lazy upgrades do not fix queries and indexes, which read the stored data. Stored documents are upgraded with the same functions, automatically after a deploy (decided and built on 2026-11-06; no command):
  - When `EntityWorker` starts, every repository whose entity has a `schema` counts its records with an older `_schema` (or none, version 1), across every isolation. If there are any, it writes an `entity.schema-outdated` event (`{ entity, schema }`, keyed by the entity's FQN) to the outbox. Every pod does it; the consumer group gives each event to one worker, and a second run finds nothing to do.
  - The worker runs `repo.upgradeStored()`: batches of `_schema < v`, then of no `_schema`. Each record is upgraded in a transaction of its own under its CAS, with its unique keys moved when an upgrade changed a unique value (a trashed record has none), `_revision` raised and the cache cleared; `updatedAt` stays.
  - A record whose upgraded unique value is taken is logged and keeps its old schema; reads still upgrade it lazily.
- The schema version is not part of the cache key (2026-11-15; it was before): during a rolling deploy that raises it, pods of both versions read and clear the same keys, so a write of either is seen by both at once; with the version in the key each pod retired only its own key and the other served the old record for up to 10 minutes. Reading old shapes still works: a cached record of an older version is upgraded when read, one of a newer version (written by a newer pod) is a miss and is read from the store, as without a cache. The deploy that drops the version from the key leaves the keys of the old format to their TTL once.
- Code never writes a document whose version is higher than its own; during a rolling deploy an old pod would turn it back into the old shape. Such a write fails.
- Ready steps: `sysUserUpgrade()` turns `createdBy` / `updatedBy` of the old order (section 7).

## 11. Repository

### 11.1 Shape

```ts
@Injectable()
class BikeRepo extends Repo<Bike> {
  // db: a named connection and its collection; cache: a named cache channel
}
```

- The entity knows nothing about stores; the repository joins entity, db and cache. One entity can later have a Couchbase and a ClickHouse repository.
- Connections are named and set up once; repositories pick them by name. Databases and caches are not providers (`prv.6.1`); this package sets the shape for them.
- Public methods (the main ones): reads `get`, `find`, `getMany`, `exists`, `getBy`, `findBy`, `list` (a page with its filter, sort and count; `{ select }` cuts the records), `report`, `across` (a read-only view over isolations: `find`, `get`, `getMany`, `exists`, `list`, `lookups`); writes `insert`, `replace`, `update` (`unset` is its option: the fields it clears), `upsert`, `setInternal` (the internal fields, never checked against the field rules), `trash`, `remove`; the purge of the marked records `purgeTrash`; the answers `view`, `views`, `viewOf`, `lookup`, `lookups`, `lookupSelect`, `ref`, `refs`, `refsByCode` (2026-11-08), `urn`. There is no `filter`, `count` or `set`: a list counts as it pages, and a write of internal fields is `setInternal`.
- One key type and one options object (`{ cache: false }`, ...) replace the primary/secondary, cached/uncached (`$`) and `ignoreCheck` variants of the legacy code.
- Store details (`field`, `value`, `rows`, raw SQL) stay inside the driver.
- Errors are the error classes of `@leyyo/core`; a driver wraps its library's errors with `from`.

### 11.2 Write pipeline

1. input; `_` fields and unknown fields handled (5.3)
2. derived fields
3. before hooks (`beforeInsert`, `beforeUpdate`: protected methods a repository overrides, then the methods of its entity's `@EntityObserver` classes, entity-23, 2026-12-17; may use the store; `ctx.alongside` adds work to the transaction of step 8; README "Lifecycle hooks"). The hooks of trash and remove (`beforeTrash`, `beforeRemove`) run in their transaction, on the record read there. Since 2026-11-27 (todo entity-610) the validation of step 4 runs first and does not throw at once: its errors and the field errors a hook adds to its collector (`issues.add('$.couponCode', new InvalidCouponError({ code }))`, `FieldIssues` of `@leyyo/core`, shared with the input-stage checks of handlers since common-1429) are thrown together as one `ValidationError` (422) right after the hook, before anything is written; the body is the input pipeline's (one item per error, its `path` in its params). A field the pipeline refused is left out of the record the hook sees (`issues.has(path)`). A hook may still throw to refuse the whole write.
4. validation: the given values of the `@Field`s (relations and enums aside, which step 5 checks) go through the input pipeline of `@leyyo/core` (`parseInput` against the entity made partial), as the HTTP layer does with a body: types, casts, pipes and validators; `null` and `undefined` clear a field and pass; a failure is `ValidationError` (422) with the path of each value. Built on 2026-11-12 (todo [13]), so writes that skip the HTTP layer are checked too. Required fields stay the HTTP layer's (`POST` takes the entity without `id`): a repository insert sets the isolation and system fields itself.
5. refs built
6. unique checks
7. system fields, isolation, `_revision`
8. write (optimistic lock on `_revision`; CAS in Couchbase)
9. cache invalidation
10. after hooks (`afterInsert`, `afterUpdate`; `afterTrash`, `afterRemove` for those writes), after the commit; an error is logged and never fails the write
11. outbox events, in the transaction of step 8 (4.3.5): the lifecycle event when something reads it, the others when they apply; a write that leaves none and has no unique key document is no transaction, only its insert or its replace under the CAS

### 11.3 The schema at start (2026-11-25)

Since 2026-11-26 the entities are one step of the schema of every package that keeps data:
`schemaSteps` of `@leyyo/core` (the step `entity`), so one deploy step, `leyyo run core.schema`,
makes them all, and `SCHEMA_ON_START` turns them all on at start; `ENTITY_SCHEMA_ON_START` still
decides for the entities alone, and `leyyo run entity.schema` still runs this step alone.

The collections, primary keys and indexes of the repositories (`entitySchema.plan()`) are made at
bootstrap by `EntitySchemaHost`, after the stores open and before the servers listen, when
`ENTITY_SCHEMA_ON_START` says so. By default it is on in `development` and `test` and off in
`staging` and `production` (`DEPLOY_ENV`; the user, 2026-11-25): there a deploy step runs
`leyyo run entity.schema` (a Kubernetes Job or an init container), since pods would race to build
the same index, a large index would hold the start, a unique index broken by existing records would
stop it, and the application's database user should not change the schema. Set it to `true` to make
the schema at start anywhere, `false` to never. `DEPLOY_ENV` falls back to `NODE_ENV`, then to
`development` (`CommonConfig` of `@leyyo/core`), but only outside Kubernetes: a pod that sets
neither fails its start (`leyyo.core.environment.unset`, the user, 2026-11-26), so a pod never
makes the schema at start by accident. The hook has its own time limit of 10 minutes,
not the lifecycle's `hookTimeoutMs` (10 s): Couchbase takes 3-4 s per collection with its indexes,
so a schema of 15 collections needs about a minute (impala, 2026-11-25); each collection ensured is
logged. A step the store fails is tried again up to five times (1 s doubled up to 15 s): a server
still settling a scope made a moment before answers wrongly for a while (Couchbase's
`bucket_not_found`, impala, 2026-11-26). A developer error and a definite answer of the store (a
unique index broken by existing records) end the run at once.

**Indexes made at once** (common-2070, decided by proposal (2026-12-24)). On DynamoDB every new
index settles 65 s before it is filled, so one after the other about ten of them reached the 10
minutes of the hook. `apply` groups the plan by store; a store whose
`capabilities.hasConcurrentIndexes` is `true` (`@leyyo/record`; only DynamoDB) gets its collections
in turn and then the indexes of all of them at once, every other store stays one step after the
other. A `@leyyo/record` without the capability means the latter, so no floor depends on it.
The schema of an outbox (`EntityOutboxStore.applySchema`) does the same for its two indexes through
`StoreCollection.ensureIndexes` of `@leyyo/record`.

- Each index keeps its own tries (`_ensure`) and is remembered once it is made (`onlyNew`).
- A failure does not stop the others: `apply` waits for all, then throws a `MultipleError`, also for
  a single one, whose message and `failed` name `<collection>.<index>`; its items are the stores'
  errors, which do not always say the index. The stores that follow in the plan are not reached, as
  before.
- Measured with the default settings on empty tables of DynamoDB Local (2026-12-24), before and
  after: 4 indexes on one table 261 s and 68 s, 10 on two tables 652 s and 69 s.
- Left: DynamoDB builds the indexes of one table one at a time and may need minutes for each, also on
  an empty one; many new indexes on one table may still outlast the hook, and the next run goes on.

**What is attached after the bootstrap hook** (record-39, built 2026-12-23; decided by proposal
(2026-12-23)). Before, the host had one pass: a repository whose record store a later hook
attached stopped the start at bootstrap (`leyyo.record.store.not-found`), and a store or a
repository that came after the pass got no schema and no word. Now the start makes the schema in
passes, when it makes it at all (`ENTITY_SCHEMA_ON_START`, `SCHEMA_ON_START`): at bootstrap for
the repositories whose store is attached (`apply({ attachedOnly: true })`), at `ready` and at
`verify` (`applyLate`, both after `RecordStoreHost`, which opens the late stores there in
`@leyyo/record` of 2026-12-23 and later) for what was attached or made since, and only that (`onlyNew`: `entitySchema` keeps
what an `apply` of the process ensured, by store, collection and index name). The pass at `verify`
is the last and strict: a repository whose store is still not attached stops the start there. A
late pass was possible here, unlike the migrate hosts with one pass, because `apply` is idempotent
and has no order between stores. What comes while the application runs (a store attached then, a
repository first made then) gets no pass: its first use of the store logs the developer warning
`leyyo.entity.schema.late.source`, as the migrate hosts do, whose `fix` is the call that makes it
(`entitySchema.apply({ stores, onlyNew: true })`). It is found at the repository's first use and
not by `createAttachWatch`: the watch of the record stores is internal to `@leyyo/record` (its
host opens the late stores with it; `recordStores` gives no way to observe it), and a watch of
the stores would not see a repository made late on a store of the start. Nothing of this runs
where the start makes no schema (`staging`, `production`, a task). A run of `leyyo run entity.schema` or `core.schema` has no
ready stage: `applyEarly` makes the schema of the stores attached by then and the task that of
what a later bootstrap hook attached (`onlyNew`), strictly, so a store still missing fails the
task there (built 2026-12-24, entity-t1102). entity-t1087, on two SQLite databases in memory.

### 11.4 Several records in one transaction (2026-12-23)

Decided by the user on 2026-12-23 (entity-778): `repositories.transaction(async (tx) => ...)` over
one record store, and `repo.updateMany(filter, patch)` as a bulk job with one event per record.

- The transaction is ambient (`entityTransactions`, an `AsyncLocalStorage`): `Repo._transaction`,
  which every write goes through, joins the store transaction of the call in place of opening its
  own. So every write path joins without a change (insert, update, trash, remove,
  `setInternal`, cascades, `alongside`), and the outbox events are written in that transaction
  as before: they commit or roll back with the records, and the relay sends them after the commit.
- What a write does after its commit is put off to the commit of the whole: the cache work
  (`_invalidate`, the retire of an insert) and the `after*` hooks. Until then only the process
  forgets the record (memo, joined reads, local lookup cache), so no cache learns a revision that
  rolls back. Nothing runs after a rollback. A store that joined a transaction of its database
  (`store.isInTransaction` of `@leyyo/record`) counts the same: the work goes to
  `store.afterCommit`, which waits for the outer commit (2026-12-25).
- The work of a commit is of two kinds, `clear` and `hook` (`CommitWork`): every clear runs before the
  first hook, so a slow or hanging hook leaves no cache stale. A clear begins in the turn of the
  commit: it marks the record (`Repo._clearing`, `lookupCache.beginClear`), and reads of the process
  skip the caches for it until the clear ended, as they do for a lost clear (2026-12-25).
- Reads by id inside the work go through the transaction (`StoreTransaction.get`), past the memo
  of the call, the reads of the tick and the cache, which other calls share: a record written
  in the work is read as written (a second write of it, the target of a relation), and no value
  that may roll back is kept anywhere. `StoreTransaction` has no query, so lists and
  reports see the committed state; `findBy` finds the id by the committed unique value, past every
  cache, and reads the record through the transaction (2026-12-25).
- A write that fails inside the store transaction dooms it (a database may have aborted it):
  the error is kept and thrown at the end of the work when the work swallowed it, and the
  conflict retries of `update`, `change`, `merge`, `patch` and `trash` are off inside a
  transaction. A write refused before the store was touched does not doom it.
- One store only: the stores have no two-phase commit, so a write of another store is refused
  (`leyyo.entity.transaction.other-store`) rather than committed on its own. A store without
  transactions is refused (`leyyo.entity.transaction.no-transactions`); a repository never runs
  on one anyway (`leyyo.entity.no-transactions`).
- No savepoints: `StoreTransaction` has none, so a nested call joins.
- `updateMany` reads the ids of the filter first, then calls `update` per record: the rules of a
  write (field rules, hooks, unique keys, transitions) hold for each, and each leaves its own
  `record-updated`, which the history and the search feed need. One statement of the database
  (`UPDATE ... WHERE`) would skip all of that. It is atomic only inside
  `repositories.transaction`. An empty filter is refused.

### 11.5 The tries of a conflict are those of the settings (2026-12-23)

Seen on real stores on 2026-12-23: 20 concurrent `change` calls of one record ended in
`RevisionConflictError` on SQL Server (1 of 20) and on the Firestore emulator (13 of 20) although
the test had set `conflictRetries` to 50 (entity-t866).

- The cause was not in the repository: the loop of `update`, `change`, `merge`, `patch`, `trash`
  and `remove` (`retryTool.run`) counts per call, shares nothing between callers, and every store
  reports a write that came between as `StoreChangedError`, which `_changeGuarded` turns into the
  `RevisionConflictError` the loop tries again. The calls had the 5 tries of the default: with
  `@leyyo/core` before 2.0.265, `settings.$testSet` on settings not loaded yet (after a
  `settings.$testReset()` of the test before) was dropped by the first `settings.get`, which loads
  the settings and builds every section anew. Five tries settle 20 writers on the memory store,
  not on a server that lets one writer land per round. Only tests were affected (`$testSet` is
  test-only); an application reads `RevisionSettings` from its files and layers.
- The fix (Claude's decision): the workspaces whose tests set settings (`base`, `http`, `trash`,
  `graphql`) need `@leyyo/core` `^2.0.265`, whose `$testSet` loads first (common-2024). No change
  in `src`.
- entity-t1064 to entity-t1066 hold it on every store, with a store that reports a set number of
  conflicts: a call gets every try of `conflictRetries` also when the settings were set before
  their first read (8 conflicts pass with 12 tries, never with the default 5), for `change`,
  `update`, `merge`, `patch` and `replace`, and four callers that give up each had their own tries.
- One writer lands per round, so 20 writers of one record are about 200 reads and writes: 8 to 14 s
  on the Firestore emulator, which lets the writers of one document in one after the other.
  entity-t785 and entity-t866 therefore have a timeout of their own (120 s, Claude's decision);
  what they assert is unchanged.

### 11.6 A store's own abort in the conflict loop (2026-12-23)

common-2070. A database may stop a write for another transaction without any change of the record:
a deadlock or a serialization failure (PostgreSQL 40001 and 40P01, MySQL 1213, SQL Server 1205 and
3960, Oracle ORA-00060 and ORA-08177: `SqlDeadlockError` of `@leyyo/sql`), an aborted transaction
of a document store (Firestore `ABORTED`, a transaction conflict of DynamoDB or Cosmos DB:
`DocumentConflictError` of `@leyyo/document`).

- Found by the tests: such an abort did not reach the loop. The record layer hands both errors on
  as the driver made them (only a CAS mismatch is `StoreChangedError`), the loop tried
  `RevisionConflictError` alone, so the first deadlock of an unconditional `update` came out to the
  caller as a 409 of the driver, untried.
- The fix (decided by proposal (2026-12-23)): one loop for every write of a record
  (`Repo._retried`, in place of five copies): it tries a conflict again unless the caller named
  its revision, and the store's abort always, also with a revision, since the abort says nothing
  about the record and the same write on the same revision is still what the caller asked. The
  tries are those of `RevisionSettings`; after the last one the driver's error comes out as it is,
  never dressed as a `RevisionConflictError` (the record did not change). Inside a transaction of
  the call nothing is tried again, as before (`_conflictRetries`).
- The abort was told by the name of its class under `ConflictError` (`storeAborts`,
  `store-aborts.ts`) until 2026-12-24: `@leyyo/entity` depends on no database package, and the
  record layer had no error of its own for an abort. Now it has one (11.7).
- Not tried again then: `insert` and the bulk jobs of the worker (changed on 2026-12-24, 11.7);
  `repositories.transaction` never is.
- entity-t1082 to entity-t1084 on a store that throws the drivers' errors (the memory store and
  the store of the run): `update`, `change`, `merge`, `patch`, `trash` and `remove` land after two
  aborts, in and outside a transaction of the store, with and without a revision; bounded by
  `conflictRetries`; a transaction of the call runs once. entity-t1085 on real PostgreSQL and
  MySQL: two `update` calls take two row locks in the opposite order (`alongside`), each taking
  its second only once both hold their first, so no wait of the test decides the order; the
  database stops one (PostgreSQL after its `deadlock_timeout`, 1 s; MySQL at once), which runs
  again and lands after the other. Before the fix the stopped one failed with `SqlDeadlockError`.

### 11.7 `StoreAbortedError`, and the abort of an insert and of a bulk job (2026-12-24)

common-2070; decided by proposal (2026-12-24), by the session that works the todo, not by the
user yet.

- **One class instead of two names.** `@leyyo/record` maps its drivers' aborts to
  `StoreAbortedError` (409; `SqlRecordStore.mapError` for `SqlDeadlockError`, `DocumentErrors.map`
  for `DocumentConflictError`; the driver's error is the cause). `@leyyo/entity` depends on
  `@leyyo/record` (a peer), so the loop asks `instanceof StoreAbortedError`; `store-aborts.ts`
  and the check by class name are gone, with no branch for an older record layer. An older
  `@leyyo/record`, `@leyyo/record-sql` or `@leyyo/record-document` hands the driver's error on
  unmapped, which is then not tried again: the floors of the three rise with this change. After
  the last try the `StoreAbortedError` comes out, the driver's error in its causes.
- **A record of the work alongside that changed is tried again too (2026-12-24).** Two real writers
  that read one record alongside and both wrote it both landed on MongoDB and Firestore, whose
  library aborts and runs the work again; on DynamoDB, Couchbase, Cosmos DB and the memory store
  the second one failed with `StoreChangedError`, or on Couchbase with a bare
  `DocumentStoreError` (500), since the SDK names the CAS only in the text of a cause. The driver
  maps it now, `_retried` tries it again, and `_isOwnChange` keeps a change of another collection
  apart from a conflict of the record itself, which a write with a revision answers at once.
- **`insert` is tried again.** An abort kept nothing of the insert: not the record, not its key
  documents of unique fields, not the events of its transaction. So the same insert runs again,
  bounded by `RevisionSettings` like `update`.
  - The id is made once, outside the tries (`_newId` behind a value kept by `insert`): a UUID
    stays the same, and a counter gives one number, never one per try. A try the store stopped
    while the counter itself was read made no id and asks again.
  - Hooks as `update` has them: `_updateOnce` runs `beforeUpdate` on every try, so
    `_insertOnce` runs `beforeInsert`, the observers' and the work `alongside` on every try, on a
    record built again from the input. `afterInsert`, the cache work and the after-commit work
    run once, after the write that landed, outside the tries: an abort raised by an after hook's
    own write never inserts the record a second time.
  - Never inside `repositories.transaction` (`_conflictRetries` is 0 there): the caller owns it.
- **The bulk jobs are tried again per record.** A job writes each record in a write or a
  transaction of its own, so "a batch" of a job is one record: `_handled` runs the handling of a
  record again after an abort, with the same bound and waits, in `_bulk` (`purgeTrash`,
  `cascadeOwners`, `markOwners`, `refreshRefs`, `upgradeStored`, `fillExchange`, `fillRollups`),
  in `_page` (`encryptStored`, `reindex`) and in `refreshRollups`. After the last try the abort
  ends the job: what it did stays done, and the place of a paged job (`BulkOptions.progress`) is
  the record before the stopped one, since it moves only after a record was handled; the next
  run starts at the stopped record. `updateMany` runs `update`, which has the loop already.
- Tests: entity-t1089 (an insert stopped twice lands under one id: outside a transaction, in one
  stopped before and after its work, a counter number made once, `beforeInsert` three times and
  `afterInsert` once), entity-t1090 (the event of each stopped try is rolled back with it: one
  event after the try that landed; bounded; a transaction of the call runs once), entity-t1091
  (`purgeTrash`: stopped records handled again; stopped for good, the job ends with the abort and
  the next run takes the rest), entity-t1092 (`encryptStored` with a progress), and entity-t1085
  on real PostgreSQL and MySQL, now with two inserts in a real deadlock: each wrote its record
  and its event before it asked for its second lock, the database rolled the stopped one back,
  and one event per record is left.
- Left: an abort is not provoked on SQL Server, Oracle, Couchbase, Cosmos DB, Firestore and
  DynamoDB (their mapping is the shared one). MongoDB's server-side write conflict never comes
  out (its driver runs the transaction again); should it, `@leyyo/document-mongodb` would have
  to map it to `DocumentConflictError` first.

## 12. Record stores

What `@leyyo/entity` needs from an adapter (`RecordStore` and `StoreCollection` of the base):

- `get`, `getMany`, `exists`, `insert`, `replace` and `remove` with a CAS, `upsert`, `patch`, `increment`, `find`, `count` and `aggregate` with the query AST, `ensureIndex`, `inspect` (what exists, from the catalog; 12.2), transactions, connection handling; the errors `StoreExistsError`, `StoreChangedError`, `StoreMissingError`, `StoreUnavailableError`, `StoreFailedError` and `StoreRegexLimitError` (a regular expression the store stopped at its own limit, which `list` and `report` answer as `InvalidFilterError`; entity-730). Capabilities an adapter reports: unique indexes, transactions; and `recordCapabilities` for the record layer (12.2).
- **Transactions are required** (decided on 2026-11-07): records are written with their unique keys and outbox events in one transaction, so a repository checks `capabilities.hasTransactions` when it first resolves its store and fails there with the developer error `leyyo.entity.no-transactions`, never on a later write.
- **`@leyyo/cache`**: `get`, `mget`, `set` with TTL in one call, `mset`, `del`, sets for links, a write guarded by a revision (section 13), connection handling.
- **Indexes** are generated from the entity (isolation first, partial on "not trashed", unique keys, filterable fields) as index definitions and applied by a command, never on connect. Built on 2026-11-12 (todo [8]) as `entitySchema` and the task `entity.schema` of `@leyyo/core` (`leyyo run entity.schema [--dry-run] [--store <name>]`; the lifecycle runs the bootstrap stage, the task, then shuts down):
  - `StoreCollection.ensureCollection()` is part of the record store interface: `ensureCollection()` of `@leyyo/document` on the document adapters, `ensureTable()` on the SQL ones, the record map on the memory store.
  - Per repository: its record collection (unique indexes where the store has them; one index per filterable or sortable field after the isolation paths, the isolation alone when no field is listed; one per related id of a `current` path or of an `onDelete` other than `keep`, without isolation, since the workers cross isolations; `updatedAt, id` partial on the marked records with soft delete, for the purge) and the outbox by `createdAt, revision, seq` and by `key, revision, seq` (the two reads of the relay, 4.3.5). A list field (`isMany`) and an `@I18n` field get no index: SQL stores index no array elements, and a text per language has no single value.
  - List indexes (built on 2026-11-13, todo [20]): `StoreIndex.isList` indexes the elements of one list field, for `intersects` and `includes`: a GIN index (`jsonb_path_ops`) on PostgreSQL, whose `intersects` became one `@>` per value joined with OR, and `intersects` and `includes` lost their CASE (containing an element holds only for an array), so the index serves them (checked with `EXPLAIN`); a multi-valued index (`CAST(... AS CHAR(255) ARRAY)`) on MySQL, which `JSON_OVERLAPS` uses (checked with `EXPLAIN`; elements are short texts; an element that is an object or longer than 255 characters fails the write); a multivalue index over the string elements on Oracle (made and passing the suite; whether its planner takes it for the `JSON_EXISTS` filters is not checked); a multikey index on MongoDB (a plain index on the list). SQL Server indexes no elements of a JSON list, Firestore and Cosmos DB index elements by themselves and DynamoDB makes none, so they make nothing. Couchbase makes an array index (`DISTINCT ARRAY v FOR v IN path END`, `DocumentIndex.isList` of `@leyyo/document` 4.1.43), which its `intersects` and `includes` (`ANY v IN path SATISFIES ...`) use. A list index has one field, is never unique and never partial (`leyyo.record.store.invalid-list-index`).
  - `entitySchema.useListPaths(owner, paths)` adds list fields that a package queries on the records of every repository; the plan gives every record collection a list index per path (`ix_<collection>_auth_allow_tokens`). It is meant for the token lists of the record ACL (`_auth.allowTokens`, `denyTokens`, `inheritLineage`, `lineage`, configurable through `RecordAccessConfig` of `@leyyo/security`), which `@leyyo/security-entity` adds when it installs its query filter; `@leyyo/entity` does not know them itself.
  - Names: `ix_` or `ux_`, the collection, the field paths in snake_case (`brand.id` → `brand_id`, `_trashId` → `trash_id`, `createdAt` → `created_at`). Over 63 characters (PostgreSQL's limit, the shortest) the name is cut to 54 and gets `_` and 8 hex characters of the SHA-256 of the whole name, so it is stable. The collection is in the name because PostgreSQL index names are per schema. Two different indexes of one name (`fooBar` and `foo_bar`) are the developer error `leyyo.entity.schema.index-name-clash`.
  - `ensureIndex` leaves an index of the name as it is, so a changed definition needs a new name (a changed field list gets one anyway) or a drop by hand.
  - Couchbase queries need an index whose first key is in the query; the entity indexes start with the isolation or the field, so a query without them (a global entity's list without filters) still needs the collection's primary index, which `entity.schema` does not create.
- Every adapter passes the shared tests of the base (`recordStoreSuite`, `recordStoreUniqueSuite` of `@leyyo/record-testing`), which also run on the memory store. A store without transactions (ClickHouse, 12.1) skips the transaction tests.
- **A store over a connection of another pool** (2026-11-14, `mon.3.11`): the document, SQL and ClickHouse adapters work on a connection of `@leyyo/document`, `@leyyo/sql` or `@leyyo/columnar`, so they share `PooledRecordStore` of the base. It takes the connection given to the setup (its name in the pool, `main` when left out; a DI token; the connection itself), finds it at `connect` through the adapter's `lookup` (the pool of its package; the base depends on none of them), checks that it is an instance of the adapter's connection class, opens it when it is not open and never closes it (it belongs to its own host); `native`, `isConnected`, `close` and the ping are shared too. Its developer errors are the same for every adapter: `leyyo.record.store.not-connected` (reading `native` before `connect`) and `leyyo.record.store.wrong-connection` (a connection of another class); the adapters' `leyyo.entity.document.wrong-store`, `leyyo.record.sql.wrong-database`, `leyyo.entity.clickhouse.wrong-database` and their `not-connected` keys are gone. The type of what a setup takes is `PooledConnectionRef` (`DocumentStoreRef`, `SqlDatabaseRef` and `ClickhouseDatabaseRef` are gone).
- **Connection scope** (entity-77, 2026-11-28). `@leyyo/sql` and `@leyyo/document` connections may run with a client per request (`connectionScope: 'request'`) for runtimes that forbid reusing a socket across requests. An entity adapter that keeps the driver's client (a prepared statement, a transaction's connection) beyond a request would then use a socket of a finished request, so `RecordStore.connectionScope` reports the scope (the base: `process`; `PooledRecordStore`: its connection's, `process` when unsaid) and `PooledRecordStore.connect` refuses a scope missing from the adapter's `connectionScopes` with the developer error `leyyo.record.store.unsupported-scope`, before the connection is opened. Every adapter runs `process` only today; `connectionScopes` is a protected getter that `connect` asks; an adapter overrides it with a getter (TypeScript does not let a subclass field override an accessor of the base). The literal is `RecordConnectionScope` (`process`, `request`), the same values as the scopes of the data sources, kept in the entity package so the base depends on none of them.
- **One operator switch for the SQL stores** (2026-11-14): `SqlBuilder.compare` of `@leyyo/record-sql` is a template method. It holds the meaning of every operator of `FilterOp` once: which type guard it has, that a negated operator is `NOT (...)` of its operator under the same guard (`not-eq` and `not-in` under "there and not null"), and that ordered operators compare numbers as numbers and strings as text. Each dialect gives only the JSON expressions as hooks (`isType`, `isValued`, `isNull`, `isBoolean`, `presence`, `hasElements`, `equals`, `numberOf`, `textOf`, `textValue`, `starts`, `ends`, `contains`, `matches`, `containsAll`, `containsAny`, `hasKeys`) and may change `guard` (a `CASE WHEN` on PostgreSQL and MySQL; an `AND` on SQL Server and Oracle, which have no boolean values), `numberValue`, `oneOf` (PostgreSQL: `= ANY` of one array parameter), `includes` and `intersects` (PostgreSQL: without a guard, for its GIN index).

### 12.1 ClickHouse: a replica fed from the outbox

Built on 2026-11-13 (todo [1] and [2]). ClickHouse is for reports and BI over the records, never where a repository writes them: it has no transactions, no row locks and no compare-and-set, and section 12 requires transactions. So `@leyyo/entity-clickhouse` has two parts.

- **The store.** `ClickhouseRecordStore` (`tech: 'clickhouse'`, `.database(...)` takes a `ColumnarClickhouse` of `@leyyo/columnar-clickhouse` by name, token or itself) is a full record store whose capabilities say no transactions and no unique indexes; a repository pointed at it fails with `leyyo.entity.no-transactions`. A collection is a table `ReplacingMergeTree(cas, is_deleted) ORDER BY key` with `key String`, `value String` (the record as JSON text, the source of truth of reads and conditions), `cas UInt64` (microseconds, growing, also the row's version) and `is_deleted UInt8`. A write adds a row, a removal a row with `is_deleted = 1`; reads use `FINAL`, so the latest row of a key counts. Writes that need the current row (`insert`, `replace`, `patch`, `remove`, `increment`) read, check and write: right for one writer per key, which the mirror is. Conditions, orders and groups run in ClickHouse with the `JSON*` functions over `value` (`JSONHas` tells a missing path from `null`, `JSONType` keeps "a value of another type never matches"), with the semantics of the query AST; `select` is cut after reading; `ensureIndex` adds a `bloom_filter` skipping index over the paths (no partial indexes in ClickHouse, so `where` is left out).
- **`Tuple` / `JSON` columns.** Every table has `doc JSON MATERIALIZED value::JSON`: the record as ClickHouse's JSON type, a typed subcolumn per path (`doc.brand.name`) for BI tools, without fixing the shape in DDL. No `Tuple` columns: a ref's shape is in `doc` already, and a `Tuple` would need a DDL change with every field.
- **Plain columns** (todo [2]). `clickhouseColumns.of(definition, currencies)` lists them and `ClickhouseStoreCollection.ensureColumns(columns)` adds the missing ones as `Nullable(type) MATERIALIZED JSONExtract(value, ...)`, computed when a row is written (older rows compute it when read): each date with parts gives `{date}_{part}` (`sale_date_year UInt16`, `created_at_date_key UInt32`, ... the nine parts of 5.6), each `@Exchange` amount `{field}_amount Float64`, `{field}_currency String`, `{field}_rate_at Date` and `{field}_{currency} Decimal(18, 2)` per currency of `entityContext` (`total_usd`). A new currency adds its column at the next `ensureTables`.
- **CDC, not dual writes** (decided on 2026-11-13). Couchbase's own change stream (DCP) has no Node.js client, and a Kafka connector between Couchbase and ClickHouse would be infrastructure outside the library that knows nothing of live and trashed records. The outbox is already a change log written in the record's transaction (4.3.5), so `ClickhouseEntityMirror` reads it: `start()` follows the entities (`recordFeeds.follow(fqn)` of `@leyyo/entity`, so a write of a followed entity leaves `entity.record-written` in the outbox, and trash, recover and remove their events, as for a searched entity) and needs those topics from the hub in the `shared` mode; without a broker the outbox relay hands the events to it (`EntityOutbox.create().configure({ handlers: [mirror] })`). For each event it reads the stored record by its key (6.1: the isolation values and the id joined by `::`) from the source store and upserts it into the table of the same name, or removes the copy when the record is gone or in the trash (`_trashId`). Only live records are copied, never unique key documents or counters. Events of one record come in order and each copies the current state, so the last event leaves the copy right; a failure rejects and the broker retries.
- **Who runs it.** Every pod of the service that owns the entities starts the mirror (`recordFeeds` is per process: a pod that has not started it writes no `entity.record-written` for an entity without search). `mirror.ensureTables()` is a command step, like `entity.schema`; `mirror.copyAll(entity?)` copies the records written before the mirror existed.
- **What a stop stops** (entity-1021, 2026-12-23; decided by Claude). `mirror.stop()` ends the feed only: it drops the mirror's needs and its `recordFeeds` follow, so a later write leaves no `entity.record-written`. It does not empty the outbox of the entity's writes: since the lifecycle events (entity-23) every write leaves `{entity}.record-created` or `.record-updated` whoever follows it, and the relay still hands them over; the mirror skips both. The mirror's test asserted the older contract, "an insert after a stop leaves nothing for the relay" (`relay.runOnce() === 0`), written before the lifecycle events and never run since without a server; on the first real run (ClickHouse 25.8) it failed with `1 !== 0`, the one event being `record-created`. No driver change and nothing of ClickHouse in it: the test now records the topics the relay hands over and asserts that the only one after a stop is the lifecycle event, and that the copy stays as it was (entity-t432).
- **Bulk writes** (built on 2026-11-13, todo [22]). The bulk writes of the workers (ref refresh, marks, schema upgrades, exchange fills) and `setInternal` of a fed entity (search or `recordFeeds`) leave `entity.record-written` too: each changed live record is written in a transaction of its own with its event (one per record), instead of a patch or a replace under its CAS. Since 2026-11-18 every entity writes so, with its `{entity}.record-updated` (4.3.5). A trashed record gets no `entity.record-written`, its feeds dropped it at the trash.

### 12.2 System records (2026-12-02)

Decided by the user on 2026-12-02 (common-mono todo `entity-681`). Outbox, delayed jobs, webhooks, scheduler runs, chunked uploads, locks and idempotency each wrote their own SQL and document drivers, seven copies, and lease bugs came from them. `@leyyo/record` (`workspaces/records`, experimental) is one thin layer over `RecordStore` for all of them, without the meanings of an entity (no cache, events, outbox, history, trash, isolation, schema versions). Each feature keeps its own small store in its own monorepo on top of it; no feature store lives here.

- **Collections.** `RecordCollection.define({ namespace, name, store?, indexes?, ttl?, claims?, clockRefreshMs? })`; the table is `{prefix}{namespace}_{name}` (`leyyo_delayed_jobs`), the prefix `RECORD_TABLE_PREFIX` of `RecordsConfig` (`leyyo_` by default, an `onDemand` section, read on first use, never at `define`). Indexes are `ix_{table}_{index}`; the TTL field gets `ttl`, the due field `due`. Names are snake_case and at most 63 characters (PostgreSQL), checked at `define` with the default prefix and at the first use with the configured one (`leyyo.record.invalid-name`, `invalid-prefix`). About 22 feature tables lack the prefix today; each is renamed by a one-time migration when its feature moves onto the layer.
- **Calls.** `get`, `insertIfAbsent` (`{ isInserted, record }`), `update` and `remove` by revision (the store's CAS; a stale or missing one is `RecordConflictError`, 409, the layer's own class; `remove` without a revision removes the record as it is), `find` on indexed fields only with a limit of 1 to 1000, an `offset` and a `select`, `count` on indexed fields, `claimDue`, `expire`, `now`. An expired record reads as missing at once everywhere; `expire` only frees space.
- **What the stores reached past the layer for** (common-mono todo `entity-711`, 2026-12-02). Moving webhook, scheduler, flow, file-chunked and delayed onto the layer, each store read the record store's collection itself for a paged list (`find` with an offset and `count`), for the links of chunks without their bytes (`select`), for a claim or a purge at the time its contract passes in (a sender's round, a purge `before`) and for a remove without a revision. The layer has them now: `find({ offset, select })`, `count(where)` (both without the expired records), `claimDue({ now })`, `expire({ field, now })` (an indexed time field that is no TTL, so those records never read as missing before the purge) and `remove(key)`; no feature store uses `.collection` for them any more (entity-t741, t742).
- **Races of the database** (the same item). Two pods running `ensure()` at once fail on PostgreSQL's catalog (`pg_type_typname_nsp_index`, `type ... already exists`), and MySQL ends one of two inserts of one key at once as `SqlDeadlockError` of `@leyyo/sql` (a `ConflictError`). Every moved store copied a retry for both. `ensure()` now runs again by itself, up to 3 times in all, a `DeveloperError` at once (entity-t743); a write that meets a `ConflictError` that is not one of the store's own (`StoreExistsError`, `StoreChangedError`, `StoreMissingError`), so rolled back by the database, runs again up to 3 times: `insertIfAbsent` reads again, `update` and `remove` write again, a stale revision stays a `RecordConflictError` (entity-t744).
- **Store capabilities.** `RecordStore.recordCapabilities` gives `claimDue`, `expire` and `clock`, each `native`, `fallback` or `none` (the literal `StoreCapabilityMode`); the base default is CAS loop, sweep, no clock. `StoreCollection.claimDue(claim)` and `expire(path, now)` hold the generic fallbacks (a CAS loop that re-checks each body and reads again while records were lost; a sweep removing each record under its CAS), `RecordStore.now()` calls the adapter's `readClock`. `RecordStore.need(capability)` throws `leyyo.record.store.no-capability` for `none`; a record collection calls it at `start` for what it needs (the clock with a TTL or claims, `expire` with a TTL, `claimDue` with claims).
- **Per adapter.** The SQL stores claim in one transaction with `SqlDialect.claimable` (PostgreSQL `FOR UPDATE OF d SKIP LOCKED` with `LIMIT`, MySQL `FOR UPDATE SKIP LOCKED`, SQL Server `TOP (n)` with `UPDLOCK, READPAST, ROWLOCK`), then write each row's claim; Oracle refuses `SKIP LOCKED` with a row limit (ORA-02014), so it runs the CAS loop. They expire in one `DELETE` (`deleteWhere`) and read the database clock (`SqlDialect.clock`). The document stores claim and sweep by CAS; their clocks: MongoDB `hello.localTime`, Couchbase `NOW_MILLIS()`, Cosmos DB `GetCurrentTimestamp()`, Firestore the `writeTime` of a write to `leyyo_clock/clock` (fallback), DynamoDB the process clock (fallback: it gives no server time, so pods need NTP and leases a margin over the skew). ClickHouse has `none` of the three (no CAS, a replica). The memory store claims and sweeps by CAS, with the process clock or `.clock(fn)` of its setup.
- **The start checks the schema** (2026-12-02, found by leyyo-site on `@leyyo/delayed-records`). The old SQL stores of delayed and scheduler stopped their start with a "missing table" developer error; on the layer, a service started before `leyyo run core.schema` started and met the database's error at its first write. `RecordCollection.start()` now asks the store what exists (`StoreCollection.inspect()`, `{ hasCollection, indexes }`, or `undefined` when the store cannot tell) and throws `leyyo.record.missing-collection` (the table, `hasCollection`, the missing indexes; the fix names `leyyo run core.schema` and `shouldCreateCollections`). `start({ shouldCheck: false })` skips it for a store that makes its collections right after (`shouldCreateCollections`). The check reads the catalog once per collection at start: `SqlDialect.schemaQuery` (PostgreSQL `pg_class`/`pg_index`, MySQL `information_schema`, SQL Server `sys.tables`/`sys.indexes`, Oracle `all_tables`/`all_indexes`), `MongoStoreCollection` of `@leyyo/record-mongodb` (`listCollections`, `listIndexes`). Not checked: the memory store (collections made on first use; `.strictSchema(true)` checks, for tests), Couchbase, Cosmos DB, DynamoDB and Firestore (`@leyyo/document` has no way to ask; an adapter overrides `readSchema` of its collection once it has), ClickHouse (a replica). A record collection used only on first use, without `start`, is not checked.
- **Schema steps** (2026-12-02). Since the start became strict, a deployed application without `shouldCreateCollections` could not get its record tables: no feature store registered a step with `schemaSteps` of `@leyyo/core` for them (the `delayed`, `lock` and `webhook` steps of their base packages delegate to a store that a run of `leyyo run` may not have configured). Now `RecordCollection.define` adds every collection to a step itself, so no feature store needs code for it. One step per namespace and record store, `records.{namespace}.{store}` with the namespace in kebab-case (`records.delayed.main`), not one per collection: a feature's tables are made, listed and selected (`--step`) together, as its old step did, and `records.` keeps them apart from the packages' own steps (`entity`, `delayed`) and from each other when one feature runs on two record stores (store names are kebab-case, `leyyo.record.invalid-store` otherwise, and hold no dot). A collection of the same namespace, name and store defined again replaces the one in the step (the later definition wins), so two features or two copies of a feature store never throw `leyyo.core.schema.duplicate`; after `schemaSteps.$testReset()` the next `define` adds the step again. `plan()` prints one line per collection (`RecordCollection.plan()`), reading the prefixed table when the plan runs; `apply()` runs `ensure()` of each collection, which retries PostgreSQL's catalog race between pods itself. `start()` runs the same `ensure` first where `schemaSteps.isOnStart()` says so (development and test by default, `SCHEMA_ON_START`), then the check; staging and production stay strict, and `start({ shouldCheck: false })` neither makes nor checks. Tests: entity-t734 (step names, one registration), t735 (`core.schema` on the strict memory store, the prefix read at run), t736 (`--dry-run`), t737 (`isOnStart` on and off), t738 (the retries), t739 (PostgreSQL, when `SQL_POSTGRES_*` is set).
- **The outbox and the saga runs stay entities** (the user, 2026-12-02, on Claude's proposal). They do not move onto `@leyyo/record`. The outbox: its writer inserts inside the entity's transaction; `@leyyo/entity` cannot depend on the layer without a package cycle; and the relay must keep a record's events in order, which `claimDue` does not. The saga runs: each run's last write carries its end event to the outbox in the same transaction, and `sagas.runs` is a public `Repo` that applications use (leyyo/flow-mono design 4.10). Their tables keep their current names (no `leyyo_` prefix) until a later change moves the prefix into `@leyyo/entity` itself.
- **Clock offset.** `RecordCollection.now()` reads the store's clock and keeps its offset to the process clock for `clockRefreshMs` (10 s by default), so a claim or a TTL check costs no extra round trip.
- **Not yet.** Native TTL indexes on MongoDB, Cosmos DB, DynamoDB and Couchbase: each needs its own expiry form (a BSON date, a top-level `ttl` in seconds with the container's `defaultTtl`, a TTL attribute in seconds, a mutation expiry), which `@leyyo/document` does not write; the sweep covers them, and reads never depend on it. No SQLite: `@leyyo/record-sql` has no SQLite dialect.
- **Tests.** `recordStoreSuite` of `@leyyo/record/testing` (entity-t695 to t701) runs on the memory store and the memory document store always, and on PostgreSQL, MySQL, SQL Server, Oracle, MongoDB and Couchbase when their keys are set (all passed 2026-12-02, SQL Server and Oracle first for `entity-712`, with the feature stores of webhook, lock, caller idempotency and sessions, scheduler, delayed, file-chunked and flow on both). That first run found three faults, fixed where they were: SQL Server's `DELETE` of `expire` left out the `OUTER APPLY` joins its condition reads (`The multi-part identifier "j0.v" could not be bound`; `SqlDialect.deleteWhere` takes the builder's `from()` now), a claim of records due at the same time took them in no fixed order (the SQL claim breaks ties by the key now, as delayed-t59 expects), and Oracle bound a JSON document over 32 KiB as a `LONG` (ORA-01461; `@leyyo/sql-oracle` binds such a string as a `CLOB`, sql-t324). Cosmos DB, Firestore and DynamoDB wait for an account (`entity-746`); pages, counts and `select` are entity-t741, the time a caller gives entity-t742; the definitions, the prefix, the capability checks, the clock offset and the dialects are entity-t702 to t709. The start's schema check is entity-t732 in the suite (also on the memory store with `.strictSchema(true)`), the catalog statements entity-t733.

## 13. Cache-aside

Follows `cas`: cache first, negative cache, 10 / 5 minute TTLs, single flight per pod, nothing cached when the store is down, invalidation on every pod.

```
<service>:<entity>:<isolation>:@:{<id>}    → document
<service>:<entity>:<isolation>:#code:<v>   → the full key of the document (link of a unique field)
<service>:<entity>:<isolation>:$:{<id>}    → set of the links of the document
```

No schema version in the key (section 10).

- `@` marks a document, `#` a link and `$` a reference (the user, 2026-11-10). The entity name,
  the isolation, the field and the value are encoded, so these marks and `:` never come from them:
  a unique field named `keys` or `id` no longer meets the reference or the document of a record.
  `@leyyo/cache-aside` of leyyo/cache-mono uses the same marks. The id in braces is a hash tag: on
  a Redis Cluster or behind a proxy with `hash_tag` the document and its reference share a slot
  (todo [16]); links cannot, so there they are followed and cleared in steps by the driver.

- An entry of "not found" is written like a document, with `setIfNewer` under the revision read (0 for a missing record, the trashed record's own revision), and an insert retires the document's key with the new record's revision instead of deleting it (2026-11-14): a read that found nothing just before an insert, on any pod, cannot hide the new record for 5 minutes (`cas.1.4`). A key retired by a remove refuses the entries of "not found" for the TTL of the retire, so such reads go to the store meanwhile.
- A read that joins the store read of another call for one key and fails on its own read still waits for the joined ones, so none of them rejects unheard.
- A write drops the store reads of its record that are running (2026-11-15): a read after the write never joins one that started before it, which would hand it the old record and put the old lookup back into the local lookup cache. A finished read removes only its own entry.
- **Any failure of the cache is a miss** (2026-11-15, `cas.1.3`). A cache call of a repository (`_cacheCall`, the replay of lost clears) and of the shared lookup cache skips every failure but a `DeveloperError`: down (503), timed out (504) and busy (429) silently, since the connection tells its own state; a server error, a conflict or an error of the client library with a warning. A failed read reads the store, a failed clear is kept for the replay below. So the quota, server and conflict classes of newer `@leyyo/cache` need no import here.
- **Clears lost in an outage** (2026-11-15). A retire or purge the unavailable cache refused is kept per repository (the record's revision, its links, and the key of the shared lookup cache), at most `EntityCacheSettings.lostMax` (10,000) records, the oldest dropped and counted. They are done again in three ways: by the next cache call of the repository that succeeds, in the background, at most once per `EntityCacheSettings.replayIntervalMs` (1000); on their own while one waits (`lostClears`, 2026-12-31), as a process that wrote during the outage and is idle after it left its old copy to every other process until the TTL: the first try after the interval, the next ones up to 5 s apart while the cache stays down, spread at random; and once more at the shutdown, before the cache connections close (`LostClearHost`), where what is left is logged. A timer and not the `onRestore` of the connection: that one is told only of an outage the pool of `@leyyo/core` marked, and a cache may refuse a clear without one (a full or read-only server, a stateless driver). A replay stops at the next failure and logs how many it did again (info) or dropped (warning). A dropped record leaves the cache with its TTL. A pod that dies during the outage takes its lost clears with it: those records leave the cache with their TTL too (10 minutes); a reader that drops what was cached before an outage it saw would have to know when each entry was written, and is not built. Clears of other pods are theirs: each pod replays what it lost itself.
- `EntityLookupListener` retires the shared lookup key before it clears the local entry, so a read of the pod between the two cannot bring the old lookup back from the shared cache.
- A read through a link checks the value against the document (`doc.code === v`); a mismatch is a miss and deletes the link.
- The key set of the legacy code stays: clearing a document removes its reference with every link it holds, also links of old values, and the links of the new values, in one atomic command on Redis (`purge` of `@leyyo/cache`; the reference keeps full keys).
- A link has no entry of "not found" (the user, 2026-11-10): a record added a moment ago, on another pod too, is found by its unique value at once. A link holds the full key of the document, so a read follows it to the document in one command on Redis (`follow` of `@leyyo/cache`), which drops a link whose document is gone, from the reference too; a new link is written with its reference in one command (`setLinked`).
- `getMany` reads links with one `MGET`, then documents with one `MGET`.
- Values and TTL are written in one command (`SET ... EX`).
- **Stale writes**: a read that loaded an old document from the store must not overwrite a newer one written meanwhile. Cache writes carry `_revision` and are refused when the cached revision is higher (a small Lua script on Redis).
- Within one call, documents are memoized in the context (`asl.memo`, built on 2026-11-08, 4.5); a write of the record in the call forgets it.
- `getMany` and the reads of one tick are joined: one `MGET` and one store read per part (4.5).
- **Clearing by hand** (todo [30] of leyyo/common-mono, 2026-11-11): `repo.clearCache({ isolation, ids })` removes the records of the ids with their references, links and entries of "not found" (`purge`); without `ids` every key under `<entity>:` (or `<entity>:<isolation>:`) goes with `deleteByPrefix` of `@leyyo/cache`, which only Redis alone or a cluster can (`canScan`): behind Twemproxy and on Memcached it logs that the records leave with their TTL. The hub's `entity.clear-cache` (`{ service?, entity, isolation?, ids?, reason?, by? }`, `docs/hooks.md` 6.10 of leyyo/common-mono) is heard twice on one topic: by one pod of the service (`shared`) for the shared cache of the records and of the lookups, and by every pod (`broadcast`) for its local lookup cache. Off unless `EntityCacheSettings.canClearFromHub`. A service without the entity's repository clears only its lookups of it, of every isolation (it does not know the entity's isolation names).

- **The parents of a caller's record rules** (`recordParents` of `@leyyo/security-entity`, 2026-12-02, finding 05c-18 of the review of 2026-11-30). The kept answer is keyed by the caller's key, the ancestor classes of the record class (each by a number of the process, in the order the read walks them) and the tokens (sorted, without repeats), as one JSON array. The key of before held the caller and the tokens only: a class with other ancestors got the parents read for another, so a deny of its own parents was never added, or another class's deny closed it, by the order of the calls. The caller's `key` names only the caller and the action; `recordParents` adds the rest, so no application can leave it out. The JSON array keeps the parts apart (the token `a,b` is not the tokens `a` and `b`). The other maps of the workspace (`recordTree`) are keyed by the class itself.

## 14. Queries

- The body of a list is the `FilterRequest` of `pag` (`query`, `where`, `orderBy`); paging in the query string.
- Only `filterable` and `sortable` fields are accepted; operators and values are checked against the field type.
- **Operators by the type of the field** (2026-11-24, `pag.2.5`): `filterCheck.typeOf` reads the type of a filter's path from the `@Field` types of the class and of the DTO classes on the way (`parts[].qty`): `text` (dates too, as ISO 8601 text), `number`, `boolean`, `array` or `object`, the `null` and `undefined` of a nullable field left out. A condition takes only the operators of that type (`FIELD_TYPE_OPS`: every type `eq`, `null`, `undefined`; texts and numbers `gt`, `gte`, `lt`, `lte`, `between`, `in`; texts `starts`, `ends`, `matches`, `contains`; booleans `true`, `false`; arrays `includes`, `intersects`, `empty-array`; objects `exists`; each with its `not-`) and values of its JavaScript type for texts, numbers and booleans; anything else is `InvalidFilterError`. A literal or an enum type (`defineLiteral`, `defineEnum`) has the type of its values (2026-11-27), so `kind in ['city', 'cargo']` passes and `kind includes ...` or a number value does not. A relation or an enum field is read as it is stored, its ref: the ref is an `object` (`array` for a list), its `id` has the type of the target's `id` (an enum's is text), and its nested relations and enums follow (`brand.country.id`, `makers[].id`); a list ref needs `[]` on its path. A path outside the ref (`maker.name` where the ref has no `name`), a field of `unknown`, of a union of several types or below an `object` field has no one type: only its values are checked. The table is the one of `httpListFilter` of `@leyyo/common-http` (which knows no `matches`, arrays or objects), so both paths take the same operators on a field. The types are found once per class and path.
- **Filters from callers** (2026-11-14, `pag.2.8`): `list` and `report` take the request of a caller as it is and check it first (`filterCheck`): every part has its shape, an operator is one of `FilterOpItems` with its number of values (none, one, two or a list), values are texts, finite numbers or booleans, names are dotted fields (no `__proto__`, `constructor` or `prototype`), the name of a sort key is such a name too (2026-12-02, entity-714: `title.x-y` reached `storeCheck.path` and came back as a developer error, a 500 with the caller's text in the log; entity-t722), a direction is `asc` or `desc`, a report value has a plain `as`, a known `fn` and a field unless it is `count`, and a condition on a report value compares numbers. At most 50 conditions, 1000 values of one condition, 10 sort keys, 20 `groupBy` fields, columns and report values. Anything else is `InvalidFilterError` (422), never a developer error. The window is corrected, never refused (`pag.2.7`): `limit` 1–100 (20 when missing), `offset` 0–10 000.
- **`matches`** (2026-11-14): a `*` `?` pattern of at most 100 characters, matched over the whole text: in process without a regular expression (`storeCheck.test`, at most text × pattern steps), in SQL as `LIKE` with its own wildcards escaped (`%` and `_` in the pattern match only themselves). A regular expression (`/.../`) runs in the database (PostgreSQL `~`, `REGEXP_LIKE`, ClickHouse `match`), so a caller may send one only on a field of `@Filterable({ isRegex: true })`; on any other it is `InvalidFilterError`. The repository marks such a condition `isRegexAllowed` for the document stores, which refuse a regular expression without it. **A caller's expression stays in a linear subset** (2026-12-02, entity-718; it replaced the check of 2026-11-15, which refused only a repeated group holding a repeat or alternatives and let `/a*a*a*a*a*a*a*b/` and `/(a?){28}a{28}/` through: minutes of a blocked event loop on the in-process stores, and PCRE on MongoDB and Cosmos DB). `linearPattern` (of `@leyyo/document` since document-220, 2026-12-02: one copy with leyyo/document-mono, whose scan path runs it on the state machine too) is a list of what is allowed, not of what is dangerous: literal characters, `.`, `\d` `\w` `\s` and their opposites, punctuation after a backslash, classes (`[a-z0-9_]`, `[^,;]`, no `[` inside), one repeat after an atom (`?`, `*`, `+`, `{n}`, `{n,}`, `{n,m}`, numbers up to 100), `^` only first and `$` only last. No groups, alternatives, backreferences, lookarounds, lazy or possessive repeats, `\b`, `\x`, `\u`, `\p`. Three bounds keep a backtracking engine linear in the text: at most one unbounded repeat and only after a leading `^` (one start, at most text-length ways to share the text; `/a+b/` without `^` starts again at every place, which is quadratic); the repeats of a varying count (`?`, `{n,m}`) vary in at most 16 ways together (the product of their `max - min + 1`; `a?` 28 times is 2^28 ways); a match takes at most 100 characters besides the unbounded repeat. So an engine tries at most 16 × 100 steps per place of the text, whatever the store (V8, PCRE, ICU of MySQL, Oracle; PostgreSQL, ClickHouse and SQL Server do not backtrack on this subset anyway), and the subset means the same on all of them. Anything else is `InvalidFilterError` with the reason; what it refuses that was taken before: alternatives (`/^(al|ga)/`: use `in`, or `/^[ag][la]/`), two unbounded repeats (`/^a+b*$/`), an unbounded repeat without `^` (`/err.*/` is `/err/`; `/foo.*bar/` is the pattern `*foo*bar*`). In the process the expression never reaches the engine of JavaScript: `storeCheck.test` runs an expression of the subset as a state machine, every state at once, in text × 100 steps (entity-t721: 200 000 characters against the worst accepted expressions in well under a second); only an expression outside the subset, which only the service's own store queries can hold, runs on `RegExp`. MongoDB and MySQL end an accepted expression against a very long text with their own limit (`match limit exceeded`, `Timeout exceeded in regular expression match`): MongoDB's is `DocumentRegexLimitError` of `@leyyo/document-mongodb` (2.0.20), which `@leyyo/record-document` maps to `StoreRegexLimitError` and `list` and `report` answer as `InvalidFilterError` (422, entity-t747, entity-t748); MySQL's (`regexp_time_limit`, `regexp_stack_limit`) is mapped by `@leyyo/record-mysql` the same way (entity-730). Run on the servers on 2026-12-18 (entity-730) with the worst accepted expressions over 200 000 characters: SQL Server 2025 (RE2) and Couchbase (RE2) answer in milliseconds and reach no limit; SQL Server refuses a text over 2 MB (error 19311), mapped to `StoreRegexLimitError` by `@leyyo/record-mssql`; Oracle answers in under a second (ORA-12733, an expression over 512 bytes, is mapped too; its store had read the text as `VARCHAR2(4000)`, so a text over 4000 characters never matched, now a CLOB); the Cosmos DB emulator stops an anchored expression over about 100 000 characters with status 400, error 4003 ("the query is too complex"), mapped by `@leyyo/record-cosmos` through `isRegexLimit` of `DocumentRecordStore` (record-t30 to record-t36). Tests: entity-t720 (refused and accepted), entity-t721 (time and the same answers as `RegExp`), entity-t340, entity-t337.
- An id no record can have (empty, or with `::`) is a missing record for reads, updates and deletes (`RecordNotFoundError`, 404), not a developer error.
- Isolation and "not trashed" are always added.
- **Filters on list elements** (2026-11-12, todo [10]): a filter path through a list, `tags[].id` (`lines[].parts[].sku` nests), is a condition on one element of the list (`StoreAny`: `{ any: 'tags', where: [{ path: 'id', ... }] }`), run natively by every store; its root field must be filterable. Only `where` goes through lists: a sort, a group or a path ending in `[]` is `FilterFieldError`.
- **Projected reads** (2026-11-12, todo [11]): `list(request, { select: ['name', 'brand.id'] })` answers records with only those paths and `id` (`StoreQuery.select`; a list on the way is taken whole, a missing path left out). The document stores push it down (`DocumentQuery.select` of `@leyyo/document`); the SQL stores build the cut object in the query (built on 2026-11-13, todo [21]; `SqlBuilder.select`, `canSelectNatively` is `true`): PostgreSQL `jsonb_build_object` joined with `||`, MySQL `JSON_OBJECT` joined with `JSON_MERGE_PRESERVE`, Oracle `JSON_OBJECT ... ABSENT ON NULL RETURNING JSON` over the JSON text of each value, SQL Server the JSON text put together from the `OPENJSON` joins of the paths (it has no function that builds JSON of a value of any type), nested for dotted paths; a missing key is left out, a list or a scalar on the way is taken whole, a shorter path wins over a longer one, as `storeMatcher.project` does; the memory store cuts it after reading. A record of an older schema is read whole, upgraded and then cut, so the paths are always those of the current schema. The lookup search (`GET .../lookups`) reads only `repo.lookupSelect()` (`id` and the lookup fields), every field when a lookup key is computed. Views need whole records and never select.
- A condition or a sort the store cannot run natively (Firestore: `ends`, `contains`, `matches`, `any`, object keys, most sorts; DynamoDB: every sort and every `aggregate`) is answered by the scan path of `@leyyo/document`, which fails past `store.scanLimit` (10 000 by default) with `DocumentScanLimitError` (422). Lists, lookups and reports let it through as it is (decided on 2026-11-07): it is its own class, which front ends recognize by its name; an entity error around it would only rename it.
- **Field rules on filters, sorts and reports** (2026-11-26, common-1364): the field rules of `@leyyo/security` (`fieldGuard.viewerOf` of `@leyyo/core`) used to apply only to response DTOs, so a caller could filter or sort by a field it may not see (and find a hidden value by narrowing the filter), and report rows grouped, summed and filtered by it. The repository now asks `fieldGuard.viewerOf` once per call (once per class reached: the entity and the targets of relations on a path) in `list`, the views across isolations and `report`, and refuses a hidden field in a condition, a sort, a group, a value, a report condition or a column with `FilterFieldError` and the `use` it already carries, the same error as a field that is not listed, so a hidden field is not told from one that is not filterable. The ref of a grouped relation in a report row leaves out the fields of its entity the caller may not see (`id` stays). Only a caller's call is checked, as for writes (`fieldGuard.authorizeWrite`): HTTP, GraphQL, WebSocket, gRPC, MQTT or a call with a token; jobs, tasks and events without a token read as the system, and so does service code that filters by a hidden field inside such a call through another context (`callRunner.run('cron', ...)`). The HTTP layer needs no change: its handlers run in the call's context, where the caller is. Without a security package (`fieldGuard.hasHook` false) nothing changes. **A search text** (`query`; 2026-12-02, entity-719; before, a caller learned the content of a hidden `@Search` field from which records a `query` returned): the repository hands the search the paths of the search document the caller may not see (`EntityIdSearch.hidden`: a hidden field of the entity, `salaryBand`, and the `name` or `code` of a relation's search lookup whose source field is hidden on the target, `brand.name`; a computed name is hidden with any hidden field of the target), and whoever answers finds a record only by a text outside them. `searchIndexHook` keeps the texts by field for it in a third index, `{index}_fields` (one document per field of a record: `paths`, `level`, `text`; written while a security package is installed, `fieldGuard.hasHook`), and searches it with `paths not-intersects hidden` when the request has hidden paths; a request without them is answered from the two indexes as before. What such a caller sees differently: every word of the text must stand in one field (the fields are searched one by one), and a record indexed before the security package was installed, or before this version, is not found until `repo.reindex()` has written its fields (narrower, never wider). A transport gets `hidden` in `entity.search-ids`, and a hook of the application in its `searchIds`: each must narrow the same way or answer no ids, and says it did with `isNarrowed: true` in its answer (2026-12-18, entity-731 part 2): the repository cannot see what an answerer did with `hidden`, so an answer to a request with hidden paths that does not say so is refused (`FilterFieldError` of the `query`, a developer warning). A field of the answer rather than a flag on the hook, as it crosses a transport. Tests: entity-t723, entity-t724, entity-t968.
- **Report columns** (2026-11-14): a column below a grouped relation names only fields the target shows to others: filterable fields, fields of its lookup, relations and enums in its ref, `id`, `createdAt`, `updatedAt`. Its records are read with the query filter of the target (`getMany`); a record the call may not read gives `null`.
- **A record ACL write keeps what it leaves out** (`recordAcls.set` of `@leyyo/security-entity`, 2026-12-02, finding 05c-19 of the review of 2026-11-30). A write took `owner`, `allowTokens`, `denyTokens` and `fields` from the input alone, so a move (`{ parent }` only) stored an ACL without an owner and without tokens: open to everyone the snapshot allows. Now a field left out keeps its stored value; `owner: null`, `[]` and `fields: {}` remove them, and given `fields` replace the old ones as a whole (the only way to drop one of them). A breaking change of meaning: a caller that relied on "left out = cleared" gives `[]` now (entity-t675, entity-t676).
- **The targets of a caller's relation writes are read with the query filter** (2026-12-02, finding 05a-02 of the review of 2026-11-30). `_refs` read the targets of the relations a write sets past the query filter (`_getMany`, `_findBy`), so a caller learned whether a record it may not see exists, and its id, code and name. Now a caller's write (`_isCaller`) reads every target it newly relates with the target's filter (`read`); a hidden one is `RelationNotFoundError`, like a missing one. A target the record already held (in the stored value of the field) is not checked, as `_checkParent` does for the parent: a `replace`, or a `PATCH` sending the record back, never fails on a relation someone else made to a record this caller cannot see. Jobs and events without a token relate as the system. A `@Remote` target is not filtered here; its owner answers `refsOf` with its own rules (entity-t678).
- **Query filter on writes** (2026-11-15): the query filter is asked with `write` by `update`, `replace`, `upsert`, `setInternal`, `trash` and `remove`, which treat a record it hides as missing (`RecordNotFoundError`, before the revision is compared, so a hidden record is not told from a missing one), and by `insert` and `update` for the record as it is stored (`RecordOutOfReachError`, 403): a caller can neither change a record it may not see nor plant or move one outside its boundaries and classifications. `@leyyo/security-entity` answers `write` with the action of `@AuthorizeRecord`. The bulk jobs of the workers (refs, cascades, upgrades, exchange amounts, trash purges) are the system's and never ask; an `upsert` of a hidden record answers `RecordNotFoundError`, since its id is taken.
- **Internal fields of another package** (2026-11-25, for the record ACL of impala/iam-mono): `setInternal(id, name, value, { revision })` writes only on the revision the package read (`RevisionConflictError` otherwise), so a check and its write are one step; `listInternal(where, window)` lists the live records by conditions on paths inside such a field (`_auth.lineage includes [parent]`, `_auth.allowTokens intersects [...]`; `eq`, `in`, `includes`, `intersects`, `not-intersects`, `empty-array`, `null`, `undefined`), with the isolation and the query filter of `list`. It is for the package that keeps the field only: `list` refuses every `_` path, so a caller's filter never reaches it (`pag.2.8`). `queryFilters.without(reason, work)` runs the reads and writes of `work` past the query filter, as the workers' bulk jobs run, the isolation still applied and the use logged: a record ACL must see the parents a caller is denied to pass the deny on, and it runs inside the filter itself (impala/iam-mono, 2026-11-25). `entitySchema.useInternalPaths(owner, [{ path: '_auth.moving', when: true }])` gives every record collection an index on such a value, isolation first, partial on `when` (the rare state looked for), next to the list indexes of `useListPaths`.
- **Reports** (built on 2026-11-06): `repo.report(yamlOrRequest, window)` and `POST .../report`. A `ReportRequest` (`@leyyo/entity-types`) has `groupBy` (filterable fields), `values` (`count`, `sum`, `avg`, `min`, `max` of a filterable field, over numbers), `where`, `having` and `orderBy` (a group field or a value). A condition of `where` that names a value goes to HAVING: told apart by what the name is, never by the text. The rows are `{ items, pagination }`; a relation or an enum is grouped by its id and named like in views (one `getMany` per target).
- YAML is the text form of the same request (`reportYaml`), also in the `yaml` field of the HTTP body:

  ```yaml
  from: velo.shop.OrderLine # optional; must be the repository's entity
  select:
    - bike.supplier # a group
    - total: sum(quantity) # a value
    - lines: count()
  where:
    - bike.status: { eq: active }
    - total: { gt: 100 } # names a value: HAVING
  orderBy: [-total]
  limit: 20
  ```

  `groupBy` defaults to the groups of `select`; an operator without values takes `true` (`{ not-null: true }`). Mistakes are `ReportSyntaxError` (422) with the problem.

- **Columns** (built on 2026-11-06): fields of the records of a grouped relation that its ref does not hold, read from them like the names of groups (one `getMany` per column and step): `bike.title` when `bike` is grouped, through single relations too (`bike.supplier.name`); a relation at the end gives its lookup, an I18n field its text. In `groupBy` (and in YAML's `select` without an explicit `groupBy`) such a field is a column by itself; `columns` of the request asks for one explicitly, also for a field the ref holds (the current value instead of the stored one). With an explicit `groupBy`, the other fields of YAML's `select` are columns.
- The store groups with `aggregate` of `@leyyo/document` (SQL++ `GROUP BY ... HAVING` on Couchbase), which also counts the groups for the paging.

## 15. HTTP layer

- No generic service layer. Business logic is the application's own service; a controller with nothing to add uses the repository directly.
- `@leyyo/entity-http` gives an entity the standard routes of an `@HttpApi` contract (`@leyyo/common-http`), so the server (leyyo/server-mono) serves them and remotes (`@Remote` of leyyo/http-mono) call them without writing them again. A TC39 class decorator cannot add decorated methods to a class, so the routes come through `extends`:

  ```ts
  @HttpApi('/bikes')
  export class BikeApi extends EntityApi(Bike) {}

  @Controller()
  export class BikeController extends EntityController(BikeApi, Bike) {}

  @Remote({ baseUrl: () => config.get(ShopConfig).url })
  export class BikeRemote extends BikeApi {}
  ```

| Route                             | Method       | Does                                                                                     |
| --------------------------------- | ------------ | ---------------------------------------------------------------------------------------- |
| `GET /bikes/lookups?limit&offset` | `lookups`    | a page of lookups                                                                        |
| `POST /bikes/lookups`             | `lookupsOf`  | the lookups of the ids in the body; `pagination: {}` (`pag.3.3`)                         |
| `GET /bikes/lookups/:id`          | `lookup`     | one lookup                                                                               |
| `GET /bikes/refs/:id`             | `ref`        | one ref; services only (a service token, never public)                                   |
| `POST /bikes/refs`                | `refsOf`     | the refs of the ids in the body; services only                                           |
| `POST /bikes/refs/find`           | `refsByCode` | the refs of the codes in the body (`{ codes }`), each with its code; services only (4.4) |
| `POST /bikes/filter?limit&offset` | `filter`     | body `FilterRequest`; only `filterable` / `sortable` fields                              |
| `GET /bikes?limit&offset`         | `list`       | `{ items, pagination }` of views                                                         |
| `POST /bikes`                     | `create`     | insert; 201                                                                              |
| `GET /bikes/:id`                  | `one`        | one view                                                                                 |
| `PUT /bikes/:id?revision`         | `replace`    | replaces the declared fields                                                             |
| `PATCH /bikes/:id?revision`       | `patch`      | changes the given fields                                                                 |
| `DELETE /bikes/:id`               | `remove`     | marked deleted, or for good without soft delete; 204                                     |
| `POST /bikes/:id/clone`           | `clone`      | the clonable fields plus the body; 201                                                   |

- Route subsets (2026-11-12): `EntityApi(entity, { routes })` serves only the routes named by their methods (the literal `EntityRoute`), `{ except }` all but those; both together or an unknown name is `leyyo.entity.http.invalid-routes`. A route left out keeps its method on the class without the route decorators (a wrapper applies `@Get`, `@Input`, `@Status` only for the routes served), so `routesOf` does not list it, the server answers 404 and the API document leaves it out; the controller's override stays harmless. A service other services embed keeps `lookupsOf`, `refsOf` and `refsByCode`.

- Static paths come before `/:id`, so the router matches them first.
- The input DTOs are made from the entity class (`OmitType`, `PartialType`): its `@Field`s are the body, so plain values are checked against their types before the repository sees them. Relations and enums of a served entity therefore carry `@Field` too (`'object'`, `'object[]'`); `EntityApi` refuses one without it (`leyyo.entity.http.missing-field-type`).
- Request and response shapes are in `@leyyo/entity-types`, so front ends (`ng.14`) and their lookup pools rely on one contract for every entity.
- Own routes are added to the subclass; a standard route is changed by overriding its method. A subset of the standard routes is chosen with `routes` or `except` of `EntityApi`, named by their
  methods (`EntityRoute`).
- No route lists deleted records or brings one back (2026-12-23, `prd.11.5`): `POST /:id/recover` (2026-11-27) and `GET /trash` left with `repo.recover` and `repo.listTrash`; `recover` and `trash` are no values of `EntityRoute` any more, so naming one in `routes` is `leyyo.entity.http.invalid-routes`.
- A controller whose entity has no repository fails the start (2026-11-27): `EntityControllerHost` checks every `EntityController`'s entity in a verify hook (`@OnVerify`, after every ready hook; 2026-11-28) (`leyyo.entity.no-repository`), instead of a 500 on the first call; the usual cause is a repository module nothing imports.
- The ref routes take a machine token only (2026-11-13): `EntityController` puts `@Authenticate()`, `@RequireM2m()` and `@AllowM2m()` of `@leyyo/security` (a peer dependency of `@leyyo/entity-http`) on `ref`, `refsOf` and `refsByCode`. No call is answered without a token (401); a user's token is refused (`UserTokenDeniedError`, 403) whatever it is granted, since a permission alone would also let a user who holds it through; a machine token passes the permission rules the service puts on its controller class. So every service serving an entity installs an authentication scheme, and every service reading refs sends its machine token (`tokenProvider` of its `@Remote`, the client-credentials grant).
- The other routes take the security the service gives its controller; field visibility comes from the field metadata.
- Field writes (2026-11-14): `insert` and `update` (so `replace` and `upsert`) ask `fieldGuard.authorizeWrite(cls, previous, input)` of `@leyyo/core` before they write, with the record as it is (`undefined` for an insert) and the fields written, a field left out by `unset` or `replace` as cleared. `@leyyo/security` answers with the field rules (`@CanSet`, `@CanUpdate`, `@CanClear` and their denials; `FieldAccessDeniedError`, 403). Only a caller's call is checked (HTTP, GraphQL, WebSocket, gRPC, or an authenticated event); jobs, tasks and events of other services write as the system, and `setInternal` is never checked.

## 16. Lessons from the legacy code

The legacy packages (`be-db-common`, `be-couchbase-common`, `be-cache-common`, `be-redis-common`) are reference only; nothing is copied. Each item gets a test here.

1. `updatedBy` was never written; every update overwrote `createdBy`.
2. `updateBySecondary` called itself instead of `updateByPrimary`.
3. `existsBySecondary` had an inverted condition; both `exists` queries returned `true` for missing documents.
4. `_revision` was reset to 1 on update and never raised.
5. `filter` emitted `SELECT`/`FROM`/`WHERE` twice, never passed its parameters, swapped the `LIKE` patterns of `starts` and `ends`, and put raw fields straight into the statement.
6. The filter helper was a global that the last repository overwrote.
7. Reads with soft delete went to N1QL instead of a KV get.
8. Cache key templates had a stray `}`; primary keys had no prefix.
9. Values were written without TTL, the TTL set later, fire and forget.
10. `getDocMore` lost the order of its results.
11. No negative cache, no single flight, stale writes possible.
12. Trash left links and unique values behind; no recovery.
13. Indexes were created on connect.

## 17. Open questions

None at the moment.

**Built on 2026-11-08** (sections 4.4 to 4.7, 6.2, 6.3, 7, 13): a record's identity, related values in and out, one read per target with the request memo and the local lookup cache, `SysUser` as `[client, user?, actor?]`, and models of another service as lookup sources. Breaking changes (pre-1.0 behaviour of the 4.1.x line):

- `SysUser` is `[client, user?, actor?]`; it was `[user, client?, actor?]`. Stored `createdBy` / `updatedBy` keep their old order until an entity's schema upgrade turns them (`sysUserUpgrade()`, section 7).
- A view (`repo.view`, `views`, `viewOf`, the HTTP answers) has no `urn` any more.
- Entity events (`EntityEventData`) have no `urn` in their data; their key is still the URN. `isolation` is there only for an isolated entity (it was `{}` for a global one); the same for `EntityDocumentKey` / `EntitySearchDocument` of the search hooks.
- Going out, a missing source is named `?{id}` (with `isDeleted: true` until 2026-11-19, 5.1.1), and a ref of an entity without a repository or remote is named `?{id}` (it was left as it was).
- Going in, a single related value that is an array, or a list that is not one, is `InvalidRefError`; `null` removes a single value (it was stored as `null`) and makes a list `[]`; repeated ids of a list are dropped.
- A relation to an entity without a repository or a remote is the developer error `leyyo.entity.no-lookup-source` (it was `leyyo.entity.no-repository`).
- A field may carry only one of `@Relation`, `@Enum`, `@Polymorphic` (the message of `leyyo.entity.invalid-relation` changed).
- `EntityField.unique` is `{ with, isCode }`, `EntityDefinition` has `code`, `EntityField` may have `polymorphic`.
- `Repo.getMany` reads the cache with one `getMany` and the store with `getMany` in parts; reads of one tick are joined, so a `find` resolves after the tick's batch.

**Built later on 2026-11-08** (4.4, 4.5, 4.7, 7, 15): the shared lookup cache and the lookup events, codes of a remote target, search documents read once per target, `sysUserUpgrade()`. Behaviour changes, all opt-in or additive:

- With `RelationSettings.sharedLookupCache` set, every write of a record retires its shared lookup key (one cache command per write).
- With `RelationSettings.lookupEvents` on, an update that changes the lookup, a trash, a remove and an insert of a given id (entity-26) write `entity.lookup-changed` to the outbox, so such an update takes the transaction path. `ENTITY_TOPICS` has `lookupChanged`; the outbox relay creates its topic, `EntityWorker` does not consume it.
- Going in, a value a remote did not find as an id is asked for as a code (`POST .../refs/find`), when the target class has a code field; a value with `::` is never sent as an id. `EntityApi` has the route `refsByCode` (`POST /refs/find`), `RemoteLookupSource` the optional `refsByCode`, `LookupSource` `code` and the optional `refsByCode`, `Repo` `refsByCode`.
- `repo.searchDocument` reads the related records through the reads of the target (cache, store) instead of `searchLookup` per value; the document is the same.

**Changed later on 2026-11-08** (4.3.5, 4.5, 4.7): a record's lookup change goes on a topic of its entity, consumed by every service that holds its lookups. Breaking changes (pre-1.0 behaviour of the 4.1.x line):

- The lookup event's topic is `{entity}.lookup-changed` (`velo.catalog.brand.lookup-changed`, the leyyo rule `nam.3`); the shared `entity.lookup-changed` is gone, and so is `ENTITY_TOPICS.lookupChanged`. `entityNames` (`key(fqn)`, `lookupTopic(fqn)`) and `LOOKUP_CHANGED_SUFFIX` are exported; the shared lookup cache keys use `entityNames.key`.
- `EntityLookupListener` subscribes to the lookup topics of every lookup source (local and remote) instead of one topic, only with `RelationSettings.lookupEvents` on, and follows lookup sources added after `start`; besides the local lookup cache it retires the record's key in this service's own shared lookup cache. Services no longer share a cache prefix for lookups. It has `topics`; its `handle` returns after the shared retire.
- `lookupSources` has `entities()` and `onAdded(callback)`, `repositories` `onAdded(callback)`.
- The relay creates an entity's lookup topic before its first event (it created `ENTITY_TOPICS` only); `EntityWorker` subscribes to every topic of `ENTITY_TOPICS`.
- `RelationSettings.lookupEvents` stays off by default.

Answered on 2026-11-01: events carry the URN; dates and their breakdowns are always UTC; views carry the URN, lookups do not; the user comes from `jwt.sub` in the context and every actor is an IAM principal; IAM owns `readonly`, `writable` and `hidden`; the drivers use Couchbase SDK 4.7 and node-redis 6.

Answered on 2026-11-08:

- **Identity is the FQN.** An entity, a literal and an enum are named by their FQN everywhere: texts,
  relation maps, events, the build manifest. No second identifier (no URN of a model).
- **Related values in and out.** A single related value never takes an array and a list always is
  one (a validation error otherwise); an empty single value is `undefined`, an empty list `[]`; a
  list keeps its order and drops repeated ids. Only the first level's id is read going in; a name
  sent with it is dropped.
- **One read per target entity.** The relation fields of an entity form its relation map (from the
  `@Relation` definitions); the write path and the read path collect the first-level ids per
  target from every record and field, read each target once (`getMany`, in parts of 500), all
  targets at the same time, and put the results back. Single calls of the same tick are joined.
  The repository's request memo keeps what was read for the rest of the request.
- **`SysUser` becomes `[client, user?, actor?]`**: `jwt.azp`, `jwt.sub`, and `jwt.act` when someone
  acts for the user. A service writing with its own token has no user; an actor equal to the user
  is left out. Replaces the order of section 7 (built on 2026-11-08).
- **The model list goes into the build manifest.** `@leyyo/build` writes the entities, literals and
  enums of a package (kind, FQN, path, lookup, ref, crud, search fields) into
  `dist/leyyo.manifest.json`, from their definitions; never a hand-written manifest.
- **A record's identity** is `{ entity, id }`, `entity` its FQN, plus `isolation` only for an
  isolated entity; multi-tenancy stays optional. The one-string URN of section 6.2 is a derived key
  for event keys and logs, never stored. A polymorphic relation (a notification about any record)
  is stored as `{ entity, id }`: its isolation is the owner's, since a record relates only to
  records of its own isolation or to global ones. It is filtered by `entity` and `id`.
- **Models of another service** are lookup sources by entity FQN: the local repository, or the
  entity's `@Remote` (section 15), whose `lookupsOf` and `refsOf` routes answer the same shapes,
  so a relation map works alike for a local and a remote target. The address comes from the
  `@Remote`'s config. Their cache (memory, then Redis through leyyo/cache-mono) and the
  invalidation events were built the same day (4.5).

- 2026-11-10: `EntityLookupListener` needs its lookup topics from the hub of `@leyyo/core`
  (`hub.need('entity', topic, listener)`, every pod) instead of subscribing a broker itself: the
  application gives the hub where topics are heard (`hub.useTopics(brokerHubTopics(broker))`), and
  a topic that another part of the service needs too is still one subscription. It takes no
  broker any more; without a broker it is still a handler of the outbox relay.
- 2026-11-10: the events that records of other entities act on get a topic per entity, like the
  lookup event: `{entity}.ref-changed`, `{entity}.record-trashed`, `{entity}.record-recovered`,
  `{entity}.record-removed` (`entityNames.eventTopic(fqn, event)`, `entityNames.eventOf(topic)`,
  the literal `EntityEvent` / `EntityEventItems`). `ENTITY_TOPICS` keeps only the shared
  `entity.record-written`, `entity.schema-outdated` and `entity.exchange-outdated`. A service
  hears only the entities it acts on, not every entity event of every service.
- 2026-12-24, decided by proposal (2026-12-24): the tests resolve packages with Node's own
  conditions on every store (no `module`, with `module-sync`). The key of DynamoDB used to switch
  `module` off, and Vite then gave the tests the CommonJS file of `graphql` while Node gave
  `@leyyo/graphql` the ES module (entity-t1093). Only the test runner was affected: under Node
  `import` and `require` load the one ES module.
- 2026-12-24, decided by proposal (2026-12-24): a run of the repository tests on a server is
  recorded in `docs/real-runs.json` through `useStoreRun()` of `test/stores.ts`, as a run of
  `@leyyo/entity` against the chosen store (entity-t1094). SQLite records nothing, as in
  record-mono: it lives in the test process and is no server.
- 2026-12-23 (`prd.11.5`, section 9), breaking: recovery and the trash list left. Removed:
  `repo.recover`, `repo.listTrash`, `repo.findTrashId`, `TrashedRecord`, `TrashDeniedError` and
  the permission `<entity FQN>:trash`, `RepoOptions.trashCollection` / `RepoStorage.trashCollection`
  (no `trashes` collection), `beforeRecover` / `afterRecover` of `RecordHooks`, the value
  `record-recovered` of `EntityEvent` and `recover` of `CascadeAction`, the parameter `isMarked` of
  `repo.markOwners`; `TrashItem` of `@leyyo/entity-types`; the routes `trash` (`GET /trash`) and
  `recover` (`POST /:id/recover`) of `@leyyo/entity-http` with `TrashInput` and their values of
  `EntityRoute`. Changed: `TrashSettings.retentionDays` (30) is `retentionMs` (300000),
  `intervalMs` is 60000 (was 3600000), `@Entity({ trashRetentionDays })` is `trashRetentionMs`;
  `repo.purgeTrash` returns the records it removed (it counted trash records); `record-trashed`
  and `record-removed` carry `values` for a reader with `hasValues`; the index plan of a record
  collection has `ix_<collection>_updated_at_id` (partial on the marked records) in place of
  `ix_<collection>_trash_id` and the isolation-first trash list index.
- 2026-12-24: `@InEvent()`: the values of the marked fields go in every lifecycle event
  (`EntityEventData.current`, the changed ones as they were in `previous`; 4.3.5); the error key
  `leyyo.entity.in-event-field`, `FieldFlags.isInEvent`, `EntityModelInfo.inEvent`.
- 2026-12-23: a lifecycle event is written only when something reads it, and the history
  values only for a reader that keeps a history (`entities.hook({ lifecycle })`, 4.3.5): the
  decision of 2026-11-18 below is changed by the rule `prd.11`. A write without a reader is no
  transaction and leaves no outbox document; `entitySchema` plans no outbox for an application
  that sends no events. An application that read the lifecycle events of every entity from the
  broker declares it: `entities.hook({ lifecycle: {} })`, with `hasValues: true` for a history.
- 2026-11-18: every write of every entity leaves its lifecycle event (`{entity}.record-created`,
  `.record-updated`, and the delete events, which were written only for marked, cascaded or fed
  entities before), for a history kept outside (4.3.5; changed on 2026-12-23); `repo.across()` reads across isolations
  (section 8); isolation values with `::` are refused.
- 2026-11-10: `EntityWorker` and `EntitySearchFeeder` need their topics from the hub
  (`hub.need('entity', topic, listener, { mode: 'shared' })`: one pod of the service takes each
  event, and a job that fails fails the event, so the broker tries it again and moves it to its
  dead letters at last) instead of subscribing a broker themselves; they take no broker and no
  purpose any more (the worker keeps `batchSize`, `pauseMs` and `purgesTrash`). The worker needs
  the shared topics, the `ref-changed` topic of every entity that is the source of a `current`
  ref path (a source reached only through a `historical` hop has none), and the three delete
  topics of every entity a relation with `onDelete` `mark` or `cascade` points to. The feeder
  needs `entity.record-written` and the three delete topics of every entity of the service with
  search fields (whether a hook takes its documents is asked at every event). Both follow the
  repositories made after `start` (the worker reads its graph again), have `topics`, and route
  `handle(topic, data)` by the event of the topic, so the outbox relay without a broker calls them
  as before. The trash purge of the worker runs while it is started.
