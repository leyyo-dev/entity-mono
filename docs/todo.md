# Later phases

Postponed on 2026-11-01 while designing (see `design.md`).

## Phase 2

Decided on 2026-11-06 (the db-manager phase of leyyo/common-mono's roadmap).

- **PostgreSQL driver**: `jsonb` columns, a `@leyyo/document` driver.
- **MongoDB driver**: a `@leyyo/document` driver (a replica set, for transactions).
- **ClickHouse driver**: `Tuple` / `JSON` columns, data fed by CDC from Couchbase instead of dual writes.
- **Trash purge**: when and how trashed records are removed for good.
- **Date portions**: dates stored with their parts (`dateKey`, `year`, `quarter`, `month`, `week`, `day`, `dayOfWeek`, `hour`) for reports, with ClickHouse.

## Later

- **Report columns that are not stored**: `select` of fields of related records that are not in a portion (`product.name`), filled per target like the names of groups.

- **Search** (postponed on 2026-11-06 for three days; design proposed): `@leyyo/search` in leyyo/search-mono (named indexes: `ensureIndex`, `upsert`, `remove`, `search` with the `pag` filter shape; a memory index and `searchSuite`), the first driver Meilisearch or OpenSearch. `@InSearch`, `@Filterable` and `@Sortable` fields, the id, the isolation and the revision make the search document; an `entity.record-written` event through the outbox feeds it, a consumer reads the current record (revision-guarded), trash and remove delete it. `FilterRequest.query` and `GET .../pairs?query=` go through the index, then the store by id in its order; `repo.reindex()` fills it.
- **Schema batch upgrade**: a leyyo/cli-mono command that upgrades stored documents with the entity's `upgrades`.
- **Index command**: apply the indexes generated from entities.
- **Storage per tenant**: a collection or scope per isolation value.
- **Per-call memo**: `asl.memo` for records read more than once in one call.
- **Search text**: the `query` of a filter request; refused with `FilterFieldError` until search exists.
- **Value validation in the repository**: the HTTP layer checks `@Field` types already; calls that
  write through the repository directly are not checked yet.
- **Composite `findBy`**: reading by a unique field that is unique together with other fields.
- **Route subsets**: serving only some of the standard routes of an entity.
- **Pair search**: `GET .../pairs?query=` searching the pair name; refused until search exists.
