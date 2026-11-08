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

- Portion routes are for services only; the check (a service token) comes with the IAM phase (2026-11-08)
- **Models in the build manifest** (design 17): `@leyyo/build` (leyyo/cli-mono) writes the entities,
  literals and enums with their kind, FQN, path, pair/portion/crud and search fields.
- **Relations, left from 2026-11-08** (built that day: design 4.4 to 4.7, 6.3, 7, 13):
  - the actor of `SysUser`: `entityContext.use({ actor })` exists, but `@leyyo/caller` has no
    `jwt.act` yet; wire it once the caller context carries it;
  - the pairs of another service: its cache through leyyo/cache-mono (memory, then Redis) and the
    invalidation events, also for the local pair cache across pods (today a write clears only its
    own process, the others wait for the 5 minute time to live);
  - codes for a remote target: a remote takes ids only (no route reads by code);
  - the search document (`repo.searchDocument`) still reads one search pair per related value;
  - stored `createdBy` / `updatedBy` written before 2026-11-08 keep the old order
    `[user, client?, actor?]`; a schema upgrade per entity turns them if any data must stay.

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
- **Search**: decided on 2026-11-08, written down in `docs/search.md` (the `EntityHook`, search
  documents through the outbox, `@Search('high' | 'middle')`, `announced`, Meilisearch for tests).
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
- **Search text**: the `query` of a filter request; refused with `FilterFieldError` until search exists.
- **Value validation in the repository**: the HTTP layer checks `@Field` types already; calls that
  write through the repository directly are not checked yet.
- **Composite `findBy`**: reading by a unique field that is unique together with other fields.
- **Route subsets**: serving only some of the standard routes of an entity.
- **Pair search**: `GET .../pairs?query=` searching the pair name; refused until search exists.
