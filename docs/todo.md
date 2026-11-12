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
- [6][low] Split **Cosmos DB partitions per isolation**: `@leyyo/entity-cosmos` keeps every
  document of a store in one logical partition (20 GB, about 10 000 RU/s), decided on 2026-11-07.
  One partition per isolation needs every key a repository writes to start with the isolation
  (the record, its unique keys, the counter, the trash record, the outbox event, which is a bare
  UUID today), so a partitioner of `@leyyo/document-cosmos` can read it; a change of the key
  layout on every store, with a data move.
- [9][low] Use **`ensureCollection()` in the adapter tests**: DynamoDB's `ensureTable()` is
  deprecated since document-mono 4.1.26; `workspaces/dynamodb/test/dynamodb.test.ts` and
  `workspaces/base/test/stores.ts` switch to `ensureCollection()` (Couchbase's create-and-probe
  loop and MongoDB's `createCollection` can go the same way).
- [12][nth] Add **storage per tenant**: a collection or scope per isolation value.
- [14][low] Add a **composite `findBy`**: reading by a unique field that is unique together with
  other fields.
- [20][low] **Index the token lists of the record ACL (`_auth`)** (the user, 2026-11-12; writing
  it done 2026-11-13 with `Repo.setInternal`): the overlap queries of `recordAccess`
  (`_auth.allowTokens`, `denyTokens`, `inheritLineage`, `lineage`) scan without an index. A
  `StoreIndex` has no list fields yet; add them per store (Couchbase `DISTINCT ARRAY`, PostgreSQL
  GIN on `jsonb`, MongoDB multikey, ...) and let `entitySchema` plan them for the ACL paths.
- [21][low] Push **`select` down in the SQL stores** (2026-11-12): `StoreQuery.select` is cut
  after reading there (`selectsNatively` is `false`), so the whole JSON value still crosses the
  network; build the selected object in the query per dialect (`jsonb_build_object`,
  `JSON_OBJECT`, MSSQL's `JSON_MODIFY` or `FOR JSON`, Oracle's `JSON_OBJECT`), nested for dotted
  paths, and run the shared suite's [x.2.13] on every dialect.
