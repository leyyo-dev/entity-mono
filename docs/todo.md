# Later phases

Postponed on 2026-11-01 while designing (see `design.md`).

## Phase 2

Decided on 2026-11-06 (the db-manager phase of leyyo/common-mono's roadmap).

- ~~**PostgreSQL driver**~~: done in leyyo/document-mono as `@leyyo/document-postgres` (JSONB tables
  on `@leyyo/sql-postgres`), published from 4.1.17.
- ~~**MongoDB driver**~~: done in leyyo/document-mono as `@leyyo/document-mongodb` (a replica set, for
  transactions), published from 4.1.17. `@leyyo/document-firestore` and `@leyyo/document-dynamodb`
  exist too; the repository tests run on all four (`test/stores.ts`). On 2026-11-07 they passed on
  MongoDB, PostgreSQL, DynamoDB Local and the Firestore emulator (`@leyyo/document-firestore`
  4.1.20, which fixed its load in Node.js).
- **ClickHouse driver**: `Tuple` / `JSON` columns, data fed by CDC from Couchbase instead of dual writes.
- **ClickHouse columns**: the date parts (`@DateParts`) and exchange values (`@Exchange`), built on 2026-11-06, as plain columns of the ClickHouse tables.

## Later

- **Native unique indexes** (built in leyyo/document-mono 4.1.21 on 2026-11-07, at entity-mono's
  request): `DocumentIndex.unique`, enforced by MongoDB, PostgreSQL and the memory store
  (`hasUniqueIndexes: true`; `ensureIndex` refuses it elsewhere with
  `leyyo.document.no-unique-indexes`). A duplicate fails with `DocumentExistsError`
  `{ key, collection, index }` (inside a transaction `key` may be missing). Left for entity-mono:
  generate the unique indexes (partial: `where: [{ path: '_trashId', op: 'undefined' }]`; on MongoDB
  a trashed record needs a non-null `_trashId`), skip the key documents where the store has them,
  and map the error to `UniqueConflictError` by its `index`. Depends on the **Index command** below,
  since indexes are applied by a command, never on connect; `documentUniqueSuite` of
  `@leyyo/document/testing` covers the drivers.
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
