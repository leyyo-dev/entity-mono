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

                                           ░██
                                           ░██
░█████████████  ░███████░███████  ░████████░██
░██   ░██   ░██░██     ░██       ░██    ░██░██
░██   ░██   ░██ ░███████░███████ ░██    ░██░██
░██   ░██   ░██       ░██     ░██░██   ░███░██
░██   ░██   ░██ ░███████░███████  ░█████░██░██
                                        ░██
                                        ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 mssql
🟩 sqlserver
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental — 0.x, no stability promise yet.

# @leyyo/entity-mssql

The entity store of `@leyyo/entity` on Microsoft SQL Server 2025 and Azure SQL, over a database of
`@leyyo/sql-mssql`: one table per collection, `(key nvarchar(250) PRIMARY KEY, value json, cas)`, on
the native `json` type. Older versions of SQL Server have no such type and are not supported.

```bash
npm install @leyyo/core @leyyo/sql @leyyo/sql-mssql @leyyo/entity @leyyo/entity-sql @leyyo/entity-mssql
```

```ts
SqlMssql.create('main').configure({ host, database, user, password }).attach();
MssqlEntityStore.create().database('main').attach(); // the entity store `main`
```

- SQL Server has no function that gives the type of a JSON value: each path of a query is joined
  once with `OUTER APPLY OPENJSON(...)`, whose `type` guards the conditions. `any` runs over
  `OPENJSON` of the list, `matches` with a `*` `?` pattern over `LIKE` (its `%`, `_`, `[` and `\`
  escaped) and with a regular expression over `REGEXP_LIKE`, and strings
  compare by code point (`Latin1_General_100_BIN2_UTF8`).
- Unique indexes are not enforced by the database (`hasUniqueIndexes: false`): an index on a
  computed column counts every NULL, and a filtered index cannot name one. `@leyyo/entity` keeps
  uniqueness with its key records instead. Other indexes are computed columns (`JSON_VALUE`) with
  an index on them.
- `.schema(...)` names a schema of the database for the tables.
- Its tests run the shared tests of `@leyyo/entity-testing` when `SQL_MSSQL_HOST` is set,
  with the other `SQL_MSSQL_*` keys of `@leyyo/sql-mssql`'s config.
