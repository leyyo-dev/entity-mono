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
░█████████████ ░██    ░██ ░███████  ░████████░██
░██   ░██   ░██░██    ░██░██       ░██    ░██░██
░██   ░██   ░██░██    ░██ ░███████ ░██    ░██░██
░██   ░██   ░██░██   ░███       ░██░██   ░███░██
░██   ░██   ░██ ░█████░██ ░███████  ░█████░██░██
                      ░██                 ░██
                ░███████                  ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 mysql
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental — 0.x, no stability promise yet.

# @leyyo/entity-mysql

The entity store of `@leyyo/entity` on MySQL (8.0.17 and later), over a database of
`@leyyo/sql-mysql`: one table per collection, `(key VARCHAR(250) PRIMARY KEY, value JSON, cas)`.

```bash
npm install @leyyo/core @leyyo/sql @leyyo/sql-mysql @leyyo/entity @leyyo/entity-sql @leyyo/entity-mysql
```

```ts
SqlMysql.create('main').configure({ host, database, user, password }).attach();
MysqlEntityStore.create().database('main').attach(); // the entity store `main`
```

- Conditions use `JSON_EXTRACT` paths, `JSON_TYPE` guards, `JSON_TABLE` for `any`, `JSON_CONTAINS` /
  `JSON_OVERLAPS` for arrays and `utf8mb4_bin` for strings.
- MySQL has no partial indexes: a unique index is a functional index whose fields are NULL outside
  its conditions, and a field is indexed by its type and its first 255 characters.
- `.schema(...)` names another database of the server for the tables.
- Its tests run the shared tests of `@leyyo/entity/testing` when `SQL_MYSQL_HOST` is set, with
  the other `SQL_MYSQL_*` keys of `@leyyo/sql-mysql`'s config (a user that may create databases).
