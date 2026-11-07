# Later phases

Postponed on 2026-11-01 while designing (see `design.md`).

## Phase 2

Decided on 2026-11-06 (the db-manager phase of leyyo/common-mono's roadmap).

- ~~**Entity stores on every database**~~ (2026-11-07): `@leyyo/entity` depends on no database;
  adapters per database (`design.md` section 2). Done: `@leyyo/entity-document` with Couchbase,
  MongoDB, Firestore and DynamoDB, tested on the local servers. Next: `@leyyo/entity-sql` with
  PostgreSQL, MySQL, MSSQL (native `json`, SQL Server 2025 only) and Oracle (21c and later); then
  `@leyyo/entity-cosmos` once leyyo/document-mono has its Cosmos DB driver (it needs transactions
  across collections, see section 12).
- **ClickHouse driver**: `Tuple` / `JSON` columns, data fed by CDC from Couchbase instead of dual writes.
- **ClickHouse columns**: the date parts (`@DateParts`) and exchange values (`@Exchange`), built on 2026-11-06, as plain columns of the ClickHouse tables.

## Later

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
- **Search** (postponed on 2026-11-06 for three days; design proposed): `@leyyo/search` in leyyo/search-mono (named indexes: `ensureIndex`, `upsert`, `remove`, `search` with the `pag` filter shape; a memory index and `searchSuite`), the first driver Meilisearch or OpenSearch. `@InSearch`, `@Filterable` and `@Sortable` fields, the id, the isolation and the revision make the search document; an `entity.record-written` event through the outbox feeds it, a consumer reads the current record (revision-guarded), trash and remove delete it. `FilterRequest.query` and `GET .../pairs?query=` go through the index, then the store by id in its order; `repo.reindex()` fills it.
- **Index command**: apply the indexes generated from entities.
- **Storage per tenant**: a collection or scope per isolation value.
- **Per-call memo**: `asl.memo` for records read more than once in one call.
- **Search text**: the `query` of a filter request; refused with `FilterFieldError` until search exists.
- **Value validation in the repository**: the HTTP layer checks `@Field` types already; calls that
  write through the repository directly are not checked yet.
- **Composite `findBy`**: reading by a unique field that is unique together with other fields.
- **Route subsets**: serving only some of the standard routes of an entity.
- **Pair search**: `GET .../pairs?query=` searching the pair name; refused until search exists.
