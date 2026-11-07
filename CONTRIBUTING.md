# Contributing

Leyyo monorepo of entities (the leyyo `mon` rules). Every sub-project lives in
`workspaces/{role}`; the root `workspaces` field lists them in build order. The design and its
decisions are in `docs/design.md`, the later phases in `docs/todo.md`. The developer tools
(version, commit, publish, banner) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`);
nothing a CI runs needs it.

| Folder                 | Package                   | Role                                                         |
| ---------------------- | ------------------------- | ------------------------------------------------------------ |
| `workspaces/types`     | `@leyyo/entity-types`     | types shared with front ends; no runtime code                |
| `workspaces/base`      | `@leyyo/entity`           | entity definitions, repositories, cache-aside, entity stores |
| `workspaces/http`      | `@leyyo/entity-http`      | the standard endpoints of an entity as a contract            |
| `workspaces/graphql`   | `@leyyo/entity-graphql`   | the standard GraphQL fields of an entity                     |
| `workspaces/document`  | `@leyyo/entity-document`  | entity stores on the document stores of `@leyyo/document`    |
| `workspaces/couchbase` | `@leyyo/entity-couchbase` | the entity store on Couchbase                                |
| `workspaces/mongodb`   | `@leyyo/entity-mongodb`   | the entity store on MongoDB                                  |
| `workspaces/firestore` | `@leyyo/entity-firestore` | the entity store on Firestore                                |
| `workspaces/dynamodb`  | `@leyyo/entity-dynamodb`  | the entity store on DynamoDB                                 |
| `workspaces/cosmos`    | `@leyyo/entity-cosmos`    | the entity store on Azure Cosmos DB                          |

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it). It is a peer dependency
  of every package except `@leyyo/entity-types`, and a dev dependency for its own tests.
- `@leyyo/entity` depends on no database: it has its own entity store interface. Each database has
  an adapter workspace, `@leyyo/entity-<database>`, that depends on its driver (`@leyyo/document-*`
  of leyyo/document-mono, `@leyyo/sql-*` of leyyo/sql-mono) and on the shared adapter of its kind
  (`@leyyo/entity-document`, `@leyyo/entity-sql`). The cache is `@leyyo/cache` of leyyo/cache-mono.
- `@leyyo/entity-http` builds on `@leyyo/common-http` (from the registry) and `@leyyo/entity`
  (linked with `"*"`), both peer dependencies.
- `@leyyo/entity-graphql` builds on `@leyyo/graphql` and `@leyyo/common-http` (from the registry)
  and `@leyyo/entity` (linked with `"*"`), all peer dependencies.
- `@leyyo/common-i18n` (from the registry) is a peer dependency of `@leyyo/entity`: enum labels
  come from its texts.
- There is no `entity-contracts`.
- Inside this repository packages resolve to their source through the `@leyyo/entity-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
  Every Leyyo monorepo has its own condition, so packages of another one resolve to their `dist/`.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first.

- `@leyyo/entity-types` holds types and literal lists only, for Node.js and front ends alike: no other runtime code, no
  dependencies, no `packageGuard`, and its tsconfig loads neither Node.js nor DOM types.
- Every other package registers itself with `packageGuard` of `@leyyo/core` in its `index.ts`.
- Document fields written by the repository start with `_` (`_revision`, `_trashId`,
  `_schema`); an exception to the naming rules for document fields only.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, with hierarchical ids
  (`[1.1.2] ...`).
- Test runs are quiet: console output shows only for failing tests.
- Every workspace is a Vitest project of its own (the root config runs them all), so each has its
  own resolve conditions: the DynamoDB workspace runs without `module`, which the AWS SDK cannot
  load under Node.
- The entity stores pass the shared tests of `@leyyo/entity/testing` (`entityStoreSuite`): the
  memory store always, each adapter on a real server when its variable is set, in a place of its
  own that is removed at the end. The repository tests of `workspaces/base` run on the memory store,
  or on the first server whose variable is set (see `workspaces/base/test/stores.ts`):

  | Variable                                                    | Store                  | Place of a run                               |
  | ----------------------------------------------------------- | ---------------------- | -------------------------------------------- |
  | `COUCHBASE_URL`, `COUCHBASE_USERNAME`, `COUCHBASE_PASSWORD` | Couchbase              | a scope in `COUCHBASE_BUCKET` (`leyyo_test`) |
  | `MONGODB_URL` (a replica set), `MONGODB_DATABASE`           | MongoDB                | a database `leyyo_test_…`                    |
  | `POSTGRES_URL`                                              | PostgreSQL             | a schema                                     |
  | `MYSQL_URL`                                                 | MySQL                  | a database                                   |
  | `MSSQL_URL`                                                 | SQL Server 2025        | a schema                                     |
  | `ORACLE_URL`                                                | Oracle 21c and later   | a schema (a user without a password)         |
  | `FIRESTORE_EMULATOR_HOST`                                   | the Firestore emulator | a project id                                 |
  | `DYNAMODB_ENDPOINT`                                         | DynamoDB Local         | a table prefix                               |
  | `COSMOS_ENDPOINT`, `COSMOS_KEY`, `COSMOS_DATABASE`          | Cosmos DB              | a container in `leyyo_test`                  |

  With `REDIS_URL` the cache is Redis, with a key prefix of its own. The local servers of
  leyyo/document-mono serve: `mongodb://127.0.0.1:57027/?directConnection=true`,
  `127.0.0.1:58180`, `http://127.0.0.1:58000`; leyyo/sql-mono's PostgreSQL container `sqlmono-pg`
  serves `postgres://postgres:<password>@127.0.0.1:55432/postgres`; `entitymono-mysql` (`mysql:8.4`)
  serves `mysql://root:leyyo@127.0.0.1:53306/leyyo_test`; `entitymono-mssql`
  (`mcr.microsoft.com/mssql/server:2025-latest`, limited to 2 GB of memory, or Docker kills it)
  serves `mssql://sa:<password>@127.0.0.1:51433/leyyo_test`; it runs emulated on Apple silicon, so
  the repository tests of `workspaces/base` need `--no-file-parallelism` on it;
  `entitymono-oracle` (`gvenzl/oracle-free:23-slim`, `ORACLE_PASSWORD=leyyo`, 3 GB of memory)
  serves `oracle://system:leyyo@127.0.0.1:51521/FREEPDB1`; leyyo/document-mono's Cosmos DB
  emulator `my-cosmos` (`azure-cosmos-emulator:vnext-preview`) serves `http://127.0.0.1:8081` with
  the emulator's well-known key (it does not check the key).

- The local Couchbase is shared with other projects: only `leyyo_test`, never `infra` or
  `infra_test`. In `workspaces/base` the drivers and adapters are dev dependencies of the tests
  only; its `src` never imports them.

## Before committing

`npm run check` must pass. Every commit raises the version, the same in every workspace:
`leyyo commit "<message>"` raises the build number when needed (`leyyo bump minor` and the like for
a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit whose version is not greater
than the one in `HEAD`.
