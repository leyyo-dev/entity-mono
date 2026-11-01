# Later phases

Postponed on 2026-11-01 while designing (see `design.md`).

- **ClickHouse driver**: `Tuple` / `JSON` columns, data fed by CDC from Couchbase instead of dual writes.
- **YAML query language**: grouping, aggregations, HAVING; a superset of the `FilterRequest` AST.
- **Search**: `inSearch` fields feeding a search index (Couchbase FTS or a search service).
- **Trash purge**: when and how trashed records are removed for good.
- **Propagation transport**: events of `current` portions through leyyo/broker-mono; phase 1 has the interface only.
- **Schema batch upgrade**: a leyyo/cli-mono command that upgrades stored documents with the entity's `upgrades`.
- **Index command**: apply the indexes generated from entities.
- **More drivers**: MongoDB, PostgreSQL `jsonb`.
- **Storage per tenant**: a collection or scope per isolation value.
