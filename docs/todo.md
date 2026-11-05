# Later phases

Postponed on 2026-11-01 while designing (see `design.md`).

- **ClickHouse driver**: `Tuple` / `JSON` columns, data fed by CDC from Couchbase instead of dual writes.
- **YAML query language**: grouping, aggregations, HAVING; a superset of the `FilterRequest` AST.
- **Search**: `inSearch` fields feeding a search index (Couchbase FTS or a search service).
- **Trash purge**: when and how trashed records are removed for good.
- **Propagation through many relations**: the workers (design 4.3.6) skip paths through a `many` relation and a portion's list fields have no closing condition; a `many` relation with `mark` or `cascade` is refused for now.
- **Schema batch upgrade**: a leyyo/cli-mono command that upgrades stored documents with the entity's `upgrades`.
- **Index command**: apply the indexes generated from entities.
- **More drivers**: MongoDB, PostgreSQL `jsonb`.
- **Storage per tenant**: a collection or scope per isolation value.
- **Per-call memo**: `asl.memo` for records read more than once in one call.
- **Search text**: the `query` of a filter request; refused with `FilterFieldError` until search exists.
- **Value validation in the repository**: the HTTP layer checks `@Field` types already; calls that
  write through the repository directly are not checked yet.
- **Composite `findBy`**: reading by a unique field that is unique together with other fields.
- **Route subsets**: serving only some of the standard routes of an entity.
- **Pair search**: `GET .../pairs?query=` searching the pair name; refused until search exists.
- **Literals of this package with an FQN**: `OnDelete`, `PortionMode` and the others are not registered with `defineLiteral`, so they have no FQN (and no `literal` stereotype) at runtime; their texts are found by the FQN written in the files.
- **Entity texts**: the `meta`, `property` and `actions` texts of an entity FQN are in the files but nothing reads them yet (field labels for documents and front ends).
