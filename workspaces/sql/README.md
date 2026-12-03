<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                      ░██   ░██   ░██                                        ░██
                      ░██         ░██                                        ░██
 ░███████ ░████████░████████░██░████████░██    ░██        ░███████  ░████████░██
░██    ░██░██    ░██  ░██   ░██   ░██   ░██    ░██░██████░██       ░██    ░██░██
░█████████░██    ░██  ░██   ░██   ░██   ░██    ░██        ░███████ ░██    ░██░██
░██       ░██    ░██  ░██   ░██   ░██   ░██   ░███              ░██░██   ░███░██
 ░███████ ░██    ░██   ░████░██    ░████ ░█████░██        ░███████  ░█████░██░██
                                               ░██                        ░██
                                         ░███████                         ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 sql
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/entity-sql

The shared part of the entity stores on SQL databases: `SqlEntityStore` keeps the records of
`@leyyo/entity`'s repositories in a database of `@leyyo/sql`, one table per collection,
`(key, value <json>, cas)`, with no typed columns per field. Applications use the adapter of their
database, not this package:

| Database   | Adapter                  | Database package      | JSON column  |
| ---------- | ------------------------ | --------------------- | ------------ |
| PostgreSQL | `@leyyo/entity-postgres` | `@leyyo/sql-postgres` | `jsonb`      |
| MySQL      | `@leyyo/entity-mysql`    | `@leyyo/sql-mysql`    | `JSON`       |
| MSSQL      | `@leyyo/entity-mssql`    | `@leyyo/sql-mssql`    | `json`, 2025 |
| Oracle     | `@leyyo/entity-oracle`   | `@leyyo/sql-oracle`   | `JSON`, 21c+ |

- Every condition, order and group runs in SQL on the database's JSON functions; nothing is parsed or
  filtered in the process. A dialect (`SqlDialect`, `SqlBuilder`) writes what differs: the
  meaning of each operator (its type guard, its negation) is one switch of `SqlBuilder.compare`;
  a dialect gives the JSON expressions it is built of.
- A query with `select` builds the cut record in SQL (`SqlBuilder.select`), so only the selected
  paths cross the network: `jsonb_build_object` on PostgreSQL, `JSON_OBJECT` on MySQL and Oracle,
  JSON text from the `OPENJSON` joins on SQL Server.
- Writes are guarded by the `cas` column; upserts, patches and counters read the row locked in a
  transaction. Each adapter runs transactions on one connection of its driver. The errors of the
  database (its statements, BEGIN, COMMIT) come out as errors of `@leyyo/entity`; an error of the
  work's own comes out as it was thrown (`SqlEntityStore.transact`). PostgreSQL answers a COMMIT
  of a failed transaction with ROLLBACK: that is a `SqlDatabaseError`, never a success (entity-t495).
- `matches` runs a `*` `?` pattern as `LIKE`, the wildcards of `LIKE` in it escaped per dialect;
  only a regular expression (`/.../`) goes to the database's regular expressions.
- `.database(...)` takes the database by its name, a DI token or itself (`PooledEntityStore` of
  `@leyyo/entity`; a database of another driver is `leyyo.entity.store.wrong-connection`, and a
  database with `connectionScope: 'request'` is `leyyo.entity.store.unsupported-scope`: the
  adapters run on a client for the process only);
  `.schema(...)` the schema of the tables. Tables (`ensureTable`) and indexes (`ensureIndex`) are created by a command, never on
  connect (entity-t754).
