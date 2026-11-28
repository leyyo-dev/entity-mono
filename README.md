<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                      ░██   ░██   ░██
                      ░██         ░██
 ░███████ ░████████░████████░██░████████░██    ░██
░██    ░██░██    ░██  ░██   ░██   ░██   ░██    ░██
░█████████░██    ░██  ░██   ░██   ░██   ░██    ░██
░██       ░██    ░██  ░██   ░██   ░██   ░██   ░███
 ░███████ ░██    ░██   ░████░██    ░████ ░█████░██
                                               ░██
                                         ░███████

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/entity-mono

Entities of the Leyyo platform for Node.js. One entity definition, with metadata per field,
drives the shapes that leave a service (view, pair, portion), reads without joins, cache-aside,
isolation (crossed only through `repo.across()`, permission-checked and logged), soft delete,
system fields, schema versions and the lifecycle events of every record in a transactional outbox
(`{entity}.record-created`, `.record-updated`, ...; a history service listens). The stores sit on the drivers of
leyyo/document-mono, leyyo/sql-mono and leyyo/columnar-mono, the cache on leyyo/cache-mono. Each workspace versions on its own.

The design is in [`docs/design.md`](docs/design.md), the later phases in
`docs/todo.md` of leyyo/common-mono.

| Workspace  | Folder                  | Package                    | What it is                                                                |
| ---------- | ----------------------- | -------------------------- | ------------------------------------------------------------------------- |
| types      | `workspaces/types`      | `@leyyo/entity-types`      | types and literal lists shared with front ends                            |
| base       | `workspaces/base`       | `@leyyo/entity`            | entity definitions, repositories and cache-aside                          |
| testing    | `workspaces/testing`    | `@leyyo/entity-testing`    | the shared store tests, on Vitest; a dev dependency of tests only         |
| http       | `workspaces/http`       | `@leyyo/entity-http`       | the standard endpoints of an entity as a contract                         |
| security   | `workspaces/security`   | `@leyyo/security-entity`   | the record rules of `@leyyo/security` on repositories                     |
| graphql    | `workspaces/graphql`    | `@leyyo/entity-graphql`    | the standard GraphQL fields of an entity                                  |
| document   | `workspaces/document`   | `@leyyo/entity-document`   | the shared part of the stores on the document stores of `@leyyo/document` |
| couchbase  | `workspaces/couchbase`  | `@leyyo/entity-couchbase`  | entity stores on Couchbase                                                |
| mongodb    | `workspaces/mongodb`    | `@leyyo/entity-mongodb`    | entity stores on MongoDB                                                  |
| firestore  | `workspaces/firestore`  | `@leyyo/entity-firestore`  | entity stores on Firestore                                                |
| dynamodb   | `workspaces/dynamodb`   | `@leyyo/entity-dynamodb`   | entity stores on DynamoDB                                                 |
| cosmos     | `workspaces/cosmos`     | `@leyyo/entity-cosmos`     | entity stores on Azure Cosmos DB (NoSQL API)                              |
| sql        | `workspaces/sql`        | `@leyyo/entity-sql`        | the shared part of the stores on the SQL databases of `@leyyo/sql`        |
| postgres   | `workspaces/postgres`   | `@leyyo/entity-postgres`   | entity stores on PostgreSQL                                               |
| mysql      | `workspaces/mysql`      | `@leyyo/entity-mysql`      | entity stores on MySQL                                                    |
| mssql      | `workspaces/mssql`      | `@leyyo/entity-mssql`      | entity stores on Microsoft SQL Server 2025 and Azure SQL                  |
| oracle     | `workspaces/oracle`     | `@leyyo/entity-oracle`     | entity stores on Oracle Database 21c and later                            |
| clickhouse | `workspaces/clickhouse` | `@leyyo/entity-clickhouse` | a replica of the records on ClickHouse, fed from the outbox (CDC)         |

## Commands

| Command                    | What it does                                                           |
| -------------------------- | ---------------------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests                      |
| `npm run build`            | builds every workspace into its `dist/`                                |
| `npm test`                 | runs the tests of every workspace                                      |
| `npm run test:dist`        | runs the tests against the built `dist/` output                        |
| `npm run fix`              | formats and fixes lint problems                                        |
| `leyyo commit "<message>"` | commits everything, raising the version of every workspace when needed |
| `leyyo publish`            | pushes, tests, builds and publishes every workspace the registry lacks |
