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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/entity-sql

The shared part of the entity stores on SQL databases: `SqlEntityStore` keeps the records of
`@leyyo/entity`'s repositories in a database of `@leyyo/sql`, one table per collection,
`(key, value <json>, cas)`, with no typed columns per field. Applications use the adapter of their
database, not this package:

| Database   | Adapter                  | Database package      | JSON column          |
| ---------- | ------------------------ | --------------------- | -------------------- |
| PostgreSQL | `@leyyo/entity-postgres` | `@leyyo/sql-postgres` | `jsonb`              |
| MySQL      | `@leyyo/entity-mysql`    | `@leyyo/sql-mysql`    | `JSON` (later)       |
| MSSQL      | `@leyyo/entity-mssql`    | `@leyyo/sql-mssql`    | `json`, 2025 (later) |
| Oracle     | `@leyyo/entity-oracle`   | `@leyyo/sql-oracle`   | `JSON`, 21c+ (later) |

- Every condition, order and group runs in SQL on the database's JSON functions; nothing is parsed or
  filtered in the process. A dialect (`SqlDialect`, `SqlBuilder`) writes what differs.
- Writes are guarded by the `cas` column; upserts, patches and counters read the row locked in a
  transaction. Each adapter runs transactions on one connection of its driver.
- `.database(...)` takes the database by its name, a DI token or itself; `.schema(...)` the schema of
  the tables. Tables (`ensureTable`) and indexes (`ensureIndex`) are created by a command, never on
  connect.
