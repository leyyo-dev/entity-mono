# Later phases

Postponed on 2026-11-01 while designing (see `design.md`).

## Phase 2

Decided on 2026-11-06 (the db-manager phase of leyyo/common-mono's roadmap).

- ~~**Entity stores on every database**~~ (2026-11-07): `@leyyo/entity` depends on no database;
  adapters per database (`design.md` section 2). Done: `@leyyo/entity-document` with Couchbase,
  MongoDB, Firestore, DynamoDB and Cosmos DB (one logical partition, decided 2026-11-07);
  `@leyyo/entity-sql` with PostgreSQL, MySQL, MSSQL (native
  `json`, SQL Server 2025 only) and Oracle (native `JSON`, 21c and later; tested on 23ai Free);
  all tested on the local servers (Cosmos DB on the Linux emulator only, not on an account).
- **ClickHouse driver**: `Tuple` / `JSON` columns, data fed by CDC from Couchbase instead of dual writes.
- **ClickHouse columns**: the date parts (`@DateParts`) and exchange values (`@Exchange`), built on 2026-11-06, as plain columns of the ClickHouse tables.

## Later

- **Relations read once per entity** (2026-11-08): the write path builds portions with one
  `target.find(id)` per item and field (`Repo._portion`); `_fill` of `views` runs the targets one
  after the other, and report `_columns` reads the same target again per column. Build the relation
  map, collect the first-level ids per target, read each target once (`getMany`, parts of 500, all
  targets at once), join single calls of the same tick, keep reads in the request memo
  (`asl.memo`, section 13) and add a local pair cache of 5 to 10 minutes (design section 17,
  2026-11-08).
- **Related values in and out** (2026-11-08, design 5.2, 6.3 and 17): `?{id}` names for missing
  sources going out; ids or codes going in (the code never in the id's form); single and list
  values told apart strictly.
- **Portion routes** of `@leyyo/entity-http` (`GET .../portions/:id`, `POST .../portions`), for
  services only.
- **`SysUser` as `[client, user?, actor?]`** (design 17): change the tuple, fill `client` from
  `jwt.azp` through `entityContext`, `actor` once the caller context carries `jwt.act`.
- **Models in the build manifest** (design 17): `@leyyo/build` (leyyo/cli-mono) writes the entities,
  literals and enums with their kind, FQN, path, pair/portion/crud and search fields.
- **A record's identity** (decided 2026-11-08, design 6.2 and 17). A record is named by `{ entity, id }`,
  `entity` its FQN, plus `isolation` only for an isolated entity; the one-string URN of section 6.2
  stays a derived key for event keys and logs, never stored. A polymorphic relation (a notification
  about any record) is stored as `{ entity, id }`: the isolation is the owner's, since a record
  relates only to records of its own isolation or to global ones.
- **Models of another service** (decided 2026-11-08, design 17). A pair source per entity FQN:
  the local repository, or the entity's `@Remote` (`ProductRemote extends ProductApi`, section 15)
  whose `pairsOf` and `portionsOf` routes answer the same shapes, so a relation map works the same
  for a local and a remote target. Its cache (memory, then Redis through leyyo/cache-mono) and the
  invalidation events come with the applications.

- **Cosmos DB partitions per isolation**: `@leyyo/entity-cosmos` keeps every document of a store
  in one logical partition (20 GB, about 10 000 RU/s), decided on 2026-11-07. One partition per
  isolation needs every key a repository writes to start with the isolation (the record, its
  unique keys, the counter, the trash record, the outbox event, which is a bare UUID today), so a
  partitioner of `@leyyo/document-cosmos` can read it; a change of the key layout on every store,
  with a data move.

- **Native unique indexes** (built in leyyo/document-mono 4.1.21 on 2026-11-07, at entity-mono's
  request): `DocumentIndex.unique`, enforced by MongoDB and the memory store
  (`hasUniqueIndexes: true`; `ensureIndex` refuses it elsewhere); the entity store interface has it too
  (`StoreIndex.unique`, `StoreExistsError` `{ key, collection, index }`; inside a transaction `key`
  may be missing). Left for entity-mono:
  generate the unique indexes (partial: `where: [{ path: '_trashId', op: 'undefined' }]`; on MongoDB
  a trashed record needs a non-null `_trashId`), skip the key documents where the store has them,
  and map the error to `UniqueConflictError` by its `index`. Depends on the **Index command** below,
  since indexes are applied by a command, never on connect; `entityStoreUniqueSuite` of
  `@leyyo/entity/testing` covers the adapters.
- **Search** (postponed on 2026-11-06 for three days; design proposed; details added 2026-11-08 below): `@leyyo/search` in leyyo/search-mono (named indexes: `ensureIndex`, `upsert`, `remove`, `search` with the `pag` filter shape; a memory index and `searchSuite`), the first driver Meilisearch or OpenSearch. `@InSearch`, `@Filterable` and `@Sortable` fields, the id, the isolation and the revision make the search document; an `entity.record-written` event through the outbox feeds it, a consumer reads the current record (revision-guarded), trash and remove delete it. `FilterRequest.query` and `GET .../pairs?query=` go through the index, then the store by id in its order; `repo.reindex()` fills it.
  Added 2026-11-08: an entity's search fields come in two levels, `high` and `middle`; every other
  text is low. The pair search (autosuggest) looks at `high` and `middle` only, a list search at
  all. The index answers ids only (at most 1000, `more` beyond), the store reads the records by
  those ids with the filters, sort and paging of the request; without `orderBy` a list with a
  `query` keeps the index's order (relevance), otherwise `updatedAt` descending. A search document
  carries the record's revision, and an older one is ignored. Its relations go in with their names
  in every language (a search pair: `name` as an I18n text), only in search documents. Literals and
  enums are searched in memory over their values and texts, never through the index.
- **Collection and index command** (from leyyo/document-mono 4.1.26, 2026-11-07): entity-mono
  decides which collections and indexes an entity needs (its own, `trashes`, `outbox`, the unique
  and filterable indexes) and runs `collection.ensureCollection()` and `ensureIndex` for them, with
  leyyo/cli-mono; document-mono only offers the calls. `ensureCollection()` exists on every
  document store (Couchbase waits until the collection is ready; MongoDB, DynamoDB tables, Cosmos DB
  containers; a no-op on Firestore and memory).
- **`ensureCollection()` in the adapter tests**: DynamoDB's `ensureTable()` is deprecated since
  document-mono 4.1.26; `workspaces/dynamodb/test/dynamodb.test.ts` and `workspaces/base/test/stores.ts`
  switch to `ensureCollection()` (Couchbase's create-and-probe loop and MongoDB's `createCollection`
  can go the same way).
- **List filters on array elements**: a `tags[].id` filter of a list endpoint becomes the document
  query's `{ any: 'tags', where: [{ path: 'id', op: 'eq', values: [...] }] }`, which document-mono
  already runs (portions held in arrays).
- **Projected reads**: `find({ select: ['a', 'b.c'] })` of `@leyyo/document` 4.1.26 returns only
  those paths (never through lists), pushed down by every driver; for pairs and lists that need a
  few fields.
- **Storage per tenant**: a collection or scope per isolation value.
- **Per-call memo**: `asl.memo` for records read more than once in one call.
- **Search text**: the `query` of a filter request; refused with `FilterFieldError` until search exists.
- **Value validation in the repository**: the HTTP layer checks `@Field` types already; calls that
  write through the repository directly are not checked yet.
- **Composite `findBy`**: reading by a unique field that is unique together with other fields.
- **Route subsets**: serving only some of the standard routes of an entity.
- **Pair search**: `GET .../pairs?query=` searching the pair name; refused until search exists.
