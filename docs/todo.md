# Later phases

Postponed on 2026-11-01 while designing (see `design.md`).

## Phase 2

Decided on 2026-11-06 (the db-manager phase of leyyo/common-mono's roadmap).

- [1][low] Write the **ClickHouse driver**: `Tuple` / `JSON` columns, data fed by CDC from
  Couchbase instead of dual writes.
- [2][low] Store the **ClickHouse columns**: the date parts (`@DateParts`) and exchange values
  (`@Exchange`), built on 2026-11-06, as plain columns of the ClickHouse tables.

## Later

- [3][low] Check the portion routes: they are for services only; the check (a service token)
  comes with the IAM phase (2026-11-08).
- [4][mid] Handle **pair topics of entities with odd FQNs** (2026-11-08): `{entity}.pair-changed`
  needs an FQN whose parts give a valid broker topic (no `_`) and that does not start with
  `leyyo.` (the broker's own topics); such an entity's pair event stops the relay's round. Refuse
  such an FQN when its repository is made with `pairEvents` on, or skip its event with a log, once
  one exists.
- [6][low] Split **Cosmos DB partitions per isolation**: `@leyyo/entity-cosmos` keeps every
  document of a store in one logical partition (20 GB, about 10 000 RU/s), decided on 2026-11-07.
  One partition per isolation needs every key a repository writes to start with the isolation
  (the record, its unique keys, the counter, the trash record, the outbox event, which is a bare
  UUID today), so a partitioner of `@leyyo/document-cosmos` can read it; a change of the key
  layout on every store, with a data move.
- [7][mid] Use **native unique indexes**: generate the unique indexes (partial:
  `where: [{ path: '_trashId', op: 'undefined' }]`; on MongoDB a trashed record needs a non-null
  `_trashId`), skip the key documents where the store has them, and map the error to
  `UniqueConflictError` by its `index`. Depends on the collection and index command ([8]), since
  indexes are applied by a command, never on connect; `entityStoreUniqueSuite` of
  `@leyyo/entity/testing` covers the adapters.
  - Built in leyyo/document-mono 4.1.21 on 2026-11-07, at entity-mono's request:
    `DocumentIndex.unique`, enforced by MongoDB and the memory store (`hasUniqueIndexes: true`;
    `ensureIndex` refuses it elsewhere); the entity store interface has it too
    (`StoreIndex.unique`, `StoreExistsError` `{ key, collection, index }`; inside a transaction
    `key` may be missing).
- [8][mid] Add the **collection and index command** (from leyyo/document-mono 4.1.26,
  2026-11-07): entity-mono decides which collections and indexes an entity needs (its own,
  `trashes`, `outbox`, the unique and filterable indexes) and runs `collection.ensureCollection()`
  and `ensureIndex` for them, with leyyo/cli-mono; document-mono only offers the calls.
  `ensureCollection()` exists on every document store (Couchbase waits until the collection is
  ready; MongoDB, DynamoDB tables, Cosmos DB containers; a no-op on Firestore and memory).
- [9][low] Use **`ensureCollection()` in the adapter tests**: DynamoDB's `ensureTable()` is
  deprecated since document-mono 4.1.26; `workspaces/dynamodb/test/dynamodb.test.ts` and
  `workspaces/base/test/stores.ts` switch to `ensureCollection()` (Couchbase's create-and-probe
  loop and MongoDB's `createCollection` can go the same way).
- [10][mid] Support **list filters on array elements**: a `tags[].id` filter of a list endpoint
  becomes the document query's `{ any: 'tags', where: [{ path: 'id', op: 'eq', values: [...] }] }`,
  which document-mono already runs (portions held in arrays).
- [11][mid] Use **projected reads**: `find({ select: ['a', 'b.c'] })` of `@leyyo/document` 4.1.26
  returns only those paths (never through lists), pushed down by every driver; for pairs and lists
  that need a few fields.
- [12][nth] Add **storage per tenant**: a collection or scope per isolation value.
- [13][mid] Add **value validation in the repository**: the HTTP layer checks `@Field` types
  already; calls that write through the repository directly are not checked yet.
- [14][low] Add a **composite `findBy`**: reading by a unique field that is unique together with
  other fields.
- [15][mid] Add **route subsets**: serving only some of the standard routes of an entity.
- [18][mid] Add a **query filter provider** (the user, 2026-11-11): a registered provider adds
  the caller's authorization conditions (overlap of token lists, owner, classification,
  boundaries, inherited parents) to list and read queries of a repository, compiled natively by
  each adapter like the isolation conditions (`intersects`). Lists stay correctly paged; used by
  `@AuthorizeQuery` (leyyo/common-mono todo [41]).
- [19][mid] Take the permission names out of `@Immutable` (the user, 2026-11-11; a mistake of
  2026-11-08, commit d560090): the repository builds `glo:set-immutable` and
  `<entity>:set-immutable` and compares them with `includes` on `entityContext.permissions()`.
  Ask `permissionCheck.has('set-immutable', fqn, { fallback: false })` of leyyo/core instead
  (common-mono todo [35]), so the naming lives in the core's evaluator and an application
  without security keeps immutable fields closed; drop the `permissions` reader of
  `entityContext.use`. The warning log of a change stays.
