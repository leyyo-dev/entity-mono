# Contributing

Leyyo monorepo of entities (the leyyo `mon` rules). Every sub-project lives in
`workspaces/{role}`; the root `workspaces` field lists them in build order. The design and its
decisions are in `docs/design.md`, the later phases in `docs/todo.md` of leyyo/common-mono. The developer tools
(version, commit, publish, banner) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`);
nothing a CI runs needs it.

| Folder                  | Package                    | Role                                                         |
| ----------------------- | -------------------------- | ------------------------------------------------------------ |
| `workspaces/types`      | `@leyyo/entity-types`      | types and literal lists shared with front ends               |
| `workspaces/base`       | `@leyyo/entity`            | entity definitions, repositories, cache-aside, entity stores |
| `workspaces/testing`    | `@leyyo/entity-testing`    | the shared store suites, on Vitest (a dev dependency)        |
| `workspaces/http`       | `@leyyo/entity-http`       | the standard endpoints of an entity as a contract            |
| `workspaces/security`   | `@leyyo/security-entity`   | the record rules of `@leyyo/security` on the repositories    |
| `workspaces/graphql`    | `@leyyo/entity-graphql`    | the standard GraphQL fields of an entity                     |
| `workspaces/document`   | `@leyyo/entity-document`   | entity stores on the document stores of `@leyyo/document`    |
| `workspaces/couchbase`  | `@leyyo/entity-couchbase`  | the entity store on Couchbase                                |
| `workspaces/mongodb`    | `@leyyo/entity-mongodb`    | the entity store on MongoDB                                  |
| `workspaces/firestore`  | `@leyyo/entity-firestore`  | the entity store on Firestore                                |
| `workspaces/dynamodb`   | `@leyyo/entity-dynamodb`   | the entity store on DynamoDB                                 |
| `workspaces/cosmos`     | `@leyyo/entity-cosmos`     | the entity store on Azure Cosmos DB                          |
| `workspaces/sql`        | `@leyyo/entity-sql`        | entity stores on the SQL databases of `@leyyo/sql`           |
| `workspaces/postgres`   | `@leyyo/entity-postgres`   | the entity store on PostgreSQL                               |
| `workspaces/mysql`      | `@leyyo/entity-mysql`      | the entity store on MySQL                                    |
| `workspaces/mssql`      | `@leyyo/entity-mssql`      | the entity store on SQL Server 2025 and Azure SQL            |
| `workspaces/oracle`     | `@leyyo/entity-oracle`     | the entity store on Oracle Database 21c and later            |
| `workspaces/clickhouse` | `@leyyo/entity-clickhouse` | a replica on ClickHouse, fed from the outbox (design 12.1)   |
| `workspaces/records`    | `@leyyo/entity-records`    | system records on any entity store (design 12.2)             |

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it). It is a peer dependency
  of every package except `@leyyo/entity-types`, and a dev dependency for its own tests.
- `@leyyo/entity` depends on no database: it has its own entity store interface. Each database has
  an adapter workspace, `@leyyo/entity-<database>`, that depends on its driver (`@leyyo/document-*`
  of leyyo/document-mono, `@leyyo/sql-*` of leyyo/sql-mono) and on the shared adapter of its kind
  (`@leyyo/entity-document`, `@leyyo/entity-sql`). The cache is `@leyyo/cache` of leyyo/cache-mono.
- `@leyyo/entity-http` builds on `@leyyo/common-http` and `@leyyo/security` (from the registry;
  the ref routes take a machine token only) and `@leyyo/entity` (linked with `"*"`), all peer
  dependencies.
- `@leyyo/security-entity` (moved from leyyo/security-mono on 2026-11-16, same name) builds on
  `@leyyo/security` (from the registry) and `@leyyo/entity` (linked with `"*"`), both peer
  dependencies, so leyyo/security-mono does not depend on this repository.
- `@leyyo/entity-graphql` builds on `@leyyo/graphql` and `@leyyo/common-http` (from the registry)
  and `@leyyo/entity` (linked with `"*"`), all peer dependencies.
- `@leyyo/common-i18n` (from the registry) is a peer dependency of `@leyyo/entity`: enum labels
  come from its texts.
- `@leyyo/util-retry` (from the registry) is a peer dependency of `@leyyo/entity`: the outbox relay
  computes the wait of a failed event with it; no own retry ladder (`prd.5.4`).
- `@leyyo/document` (leyyo/document-mono, from the registry) is a peer dependency of
  `@leyyo/entity` since document-220 (2026-12-02): `filterCheck` and `storeCheck.test` take the
  linear subset of regular expressions (`linearPattern`) from it, one copy for both repositories.
  It is the base package only, no driver; an adapter of another database does not use it.
- `@leyyo/util-uuid` (from the registry) is a peer dependency of `@leyyo/entity`: `ids: 'uuid'`
  makes UUID version 7 ids with it (2026-11-27).
- `@leyyo/protect` (leyyo/protect-mono, from the registry) is an optional peer dependency of
  `@leyyo/entity` for `@Encrypted` fields (2026-11-18): imported only as types; the repository finds
  `dataProtection` on `globalThis` (`Symbol.for('@leyyo/protect/protection')`), so an application
  without it loads nothing.
- `@leyyo/file` (leyyo/file-mono) is no dependency of `@leyyo/entity`, not even an optional peer
  (2026-11-27): the repository finds `fileHooks` on `globalThis`
  (`Symbol.for('@leyyo/file/hooks')`) and calls a hook by its shape (`EntityFileHook`), so the key
  and the shape of `lookups`, `claim` and `release` change together in both repositories. It is a
  dev dependency of `workspaces/base` for the tests of `@FileRelation` (`FileHookMemory`).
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
  Its types have FQNs under `leyyo.entity` (`"leyyo": { "fqn": "leyyo.entity" }` in its
  package.json), recorded in `src/assets/leyyo/types.json` by `leyyo gen -w types`; run it again
  after changing a type, so `leyyo gen` of an application finds them (`SysUser` of an entity).
- Every other package registers itself with `packageGuard` of `@leyyo/core` in `src/guard.ts`,
  the first import of its `index.ts`.
- Document fields written by the repository start with `_` (`_revision`, `_trashId`,
  `_schema`); an exception to the naming rules for document fields only.
- Relations read their targets through `lookupSources` of `@leyyo/entity`: the local repository or
  a `@Remote`. `@leyyo/entity` never imports `@leyyo/entity-http`; it takes a remote by its shape
  (`RemoteLookupSource`: `lookupsOf`, `refsOf` and the optional `refsByCode`, answering
  `{ items }`), so the routes of `EntityApi` and `RemoteLookupSource` change together.
- A record's lookup change goes on a topic of its entity, `{entity}.lookup-changed` (the leyyo rule
  `nam.3`; `entityNames.lookupTopic(fqn)`), only with `RelationSettings.lookupEvents` on (off by
  default). `EntityLookupListener` needs the topics of every lookup source, local and remote, from the
  hub of `@leyyo/core` (`hub.need('entity', ...)`, every pod; the application gives the hub its
  broker with `hub.useTopics(brokerHubTopics(broker))`), and clears the local lookup cache and the
  service's own shared lookup cache; services never share a cache prefix for lookups.
- The events of an entity go on topics of their entity too: `{entity}.ref-changed` and the
  lifecycle of every record, `{entity}.record-created`, `.record-updated`, `.record-trashed`,
  `.record-recovered`, `.record-removed` (`entityNames.eventTopic(fqn, event)`, the literal
  `EntityEvent`; since 2026-11-18 every write leaves its lifecycle event, design 4.3.5);
  `ENTITY_TOPICS` keeps only the shared `entity.record-written`, `entity.schema-outdated`,
  `entity.exchange-outdated` and `entity.files-changed`. `EntityWorker` and `EntitySearchFeeder` take no broker: they need
  their topics from the hub (`hub.need('entity', ..., { mode: 'shared' })`, one pod of the
  service per event, a failure retried by the broker), the worker only the ref topics of
  sources of a `current` path and the delete topics of sources with an `onDelete` other than
  `keep`, the feeder the delete topics of the entities with search fields. Both follow the
  repositories made after `start`, and their `handle(topic, data)` routes by the event of the
  topic, so the outbox relay without a broker calls them as they are. Every handler checks the
  shape of an event's data first (`entityEventCheck`) and skips `record-created` and
  `record-updated`, which no job of this repository acts on.
- What the adapters share lives once: `storePatcher` of `@leyyo/entity` applies a patch in memory
  (SQL, ClickHouse, the memory store); `sqlText` of `@leyyo/entity-sql` writes JSON paths and
  escapes `LIKE` values; a SQL driver's `inTransaction` gives its connection's steps to
  `SqlEntityStore.stepTransaction`, which runs begin, work, commit, rollback and release in the
  same order on every database (a connection whose rollback failed is released as broken).
- Repositories join the reads of a tick and keep the call's memo (`asl.memo`): a test that counts
  store or cache reads awaits each call, or runs them in one tick on purpose.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[entity-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- Test runs are quiet: console output shows only for failing tests.
- `@leyyo/entity/testing` has `repoOf(cls, options)` for a repository without methods of its own
  and `drainOutbox(relay, between?)`; the setup suite of the SQL stores, which only the
  tests of this repository share, is in the root's `test/` folder.
- The shared test helpers come from the registry: `testTool` of `@leyyo/core/testing` (config
  sources, `codeOf` / `rejectionOf`, `settle`, `lifecycle`, `envOf` for the server keys),
  `guardSuite` of `@leyyo/test/vitest` for every `guard.test.ts` and `testKit.tempFolder` of
  `@leyyo/test`.
- Every workspace is a Vitest project of its own (the root config runs them all), so each has its
  own resolve conditions: the DynamoDB workspace runs without `module`, which the AWS SDK cannot
  load under Node.
- The entity stores pass the shared tests of `@leyyo/entity-testing` (`entityStoreSuite`): the
  memory store always, each adapter on a real server when its keys are set, in a place of its own
  that is removed at the end. The keys are those of the root drivers' configs (the leyyo `dsr.7.1`
  rule); a SQL server is `SQL_{DRIVER}_HOST` with `_PORT`, `_DATABASE`, `_USER` and `_PASSWORD`.
  The repository tests of `workspaces/base` run on the memory store, or on the first server whose
  keys are set (see `workspaces/base/test/stores.ts`):

  | Keys                                                                | Store                  | Place of a run                                        |
  | ------------------------------------------------------------------- | ---------------------- | ----------------------------------------------------- |
  | `DOCUMENT_COUCHBASE_URL`, `_USERNAME`, `_PASSWORD`                  | Couchbase              | a scope in `DOCUMENT_COUCHBASE_BUCKET` (`leyyo_test`) |
  | `DOCUMENT_MONGODB_URL` (a replica set), `DOCUMENT_MONGODB_DATABASE` | MongoDB                | a database `leyyo_test_…`                             |
  | `SQL_POSTGRES_HOST`, ...                                            | PostgreSQL             | a schema                                              |
  | `SQL_MYSQL_HOST`, ... (a user that may create databases)            | MySQL                  | a database                                            |
  | `SQL_MSSQL_HOST`, ...                                               | SQL Server 2025        | a schema                                              |
  | `SQL_ORACLE_HOST`, ... (a user that may create users, e.g. SYSTEM)  | Oracle 21c and later   | a schema (a user without a password)                  |
  | `FIRESTORE_EMULATOR_HOST`                                           | the Firestore emulator | a project id                                          |
  | `DOCUMENT_DYNAMODB_ENDPOINT`                                        | DynamoDB Local         | a table prefix                                        |
  | `DOCUMENT_COSMOS_ENDPOINT`, `_KEY`, `_DATABASE`                     | Cosmos DB              | a container in `leyyo_test`                           |

| `COLUMNAR_CLICKHOUSE_URL`, `_USER`, `_PASSWORD`, `_DATABASE` | ClickHouse (only its own tests) | tables of their own |

With `CACHE_REDIS_URL` the cache is Redis, with a key prefix of its own. The local servers are the

containers of the leyyo catalog (`test-containers/README.md` of leyyo/docker-compose; start one with
`docker compose -f ~/projects/leyyo/docker-compose/test-containers/compose.yaml --profile <name> up -d`),
whose Env blocks give the variables:
`ly-couchbase`, `ly-mongo`, `ly-postgres`, `ly-mysql` (as root: it creates databases),
`ly-mssql` (SQL Server 2025, limited to 2 GB of memory, or Docker kills it),
`ly-oracle` (as SYSTEM: it creates a user per run), `ly-firestore-emulator`, `ly-dynamodb`,
`ly-cosmos` (it does not check the key), `ly-clickhouse` and `ly-redis`. SQL Server runs emulated on Apple
silicon, so the repository tests of `workspaces/base` need `--no-file-parallelism` on it.

- The local Couchbase is shared with other projects: only `leyyo_test`, never `infra` or
  `infra_test`. In `workspaces/base` the drivers and adapters are dev dependencies of the tests
  only; its `src` never imports them.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each package it changes and leaves the others as they are. Stage the files (`git add`), then `leyyo commit "<message>"` raises the build number of the changed packages when needed (`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the version of a package that did not change.
