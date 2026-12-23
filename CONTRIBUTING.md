# Contributing

Leyyo monorepo of entities (the leyyo `mon` rules). Every sub-project lives in
`workspaces/{role}`; the root `workspaces` field lists them in build order. The design and its
decisions are in `docs/design.md`, the later phases in `docs/todo.md` of leyyo/common-mono. The developer tools
(version, commit, publish, banner) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`);
nothing a CI runs needs it.

| Folder                  | Package                    | Role                                                                             |
| ----------------------- | -------------------------- | -------------------------------------------------------------------------------- |
| `workspaces/types`      | `@leyyo/entity-types`      | types and literal lists shared with front ends                                   |
| `workspaces/base`       | `@leyyo/entity`            | entity definitions, repositories, cache-aside                                    |
| `workspaces/testing`    | `@leyyo/entity-testing`    | the shared repository suite, on Vitest (a dev dependency)                        |
| `workspaces/http`       | `@leyyo/entity-http`       | the standard endpoints of an entity as a contract                                |
| `workspaces/security`   | `@leyyo/security-entity`   | the record rules of `@leyyo/security` on the repositories                        |
| `workspaces/graphql`    | `@leyyo/entity-graphql`    | the standard GraphQL fields of an entity                                         |
| `workspaces/clickhouse` | `@leyyo/entity-clickhouse` | a replica on ClickHouse, fed from the outbox (design 12.1)                       |
| `workspaces/trash`      | `@leyyo/entity-trash`      | the purge loop, the search tombstones and the turn of a search write (entity-24) |

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it). It is a peer dependency
  of every package except `@leyyo/entity-types`, and a dev dependency for its own tests.
- `@leyyo/entity` depends on no database: its repositories run on the record stores of
  `@leyyo/record` (leyyo/record-mono), a peer dependency: the store contract (`RecordStore`,
  `StoreCollection`, `recordStores`), the store lifecycle (`RecordStoreHost`) and one driver per
  database, `@leyyo/record-<database>`. The store layer and its drivers lived here until
  2026-12-07 (`docs/stores.md` of leyyo/common-mono, section 3.4). The repositories tell a
  store's own abort by `StoreAbortedError` of `@leyyo/record` (design 11.7, 2026-12-24): the
  record layer that maps it (`@leyyo/record`, `@leyyo/record-sql`, `@leyyo/record-document`) is
  the floor of the peer and of the drivers the tests run on. `EntityRepoHost` checks the
  repositories before `RecordStoreHost` opens the stores. The cache is `@leyyo/cache` of
  leyyo/cache-mono.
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
- `@leyyo/util-retry` (from the registry) is a peer dependency of `@leyyo/entity`: the schema
  step and the updates retry with it; no own retry ladder (`prd.5.4`).
- `@leyyo/outbox` (leyyo/outbox-mono, from the registry) is an optional peer dependency of
  `@leyyo/entity` since entity-800 (2026-12-11): the outbox relay is its engine, set up through
  `EntityOutbox` and `EntityOutboxStore` of the subpath `@leyyo/entity/outbox`. Only that subpath
  imports it (`outboxes`, `outboxTargets` at run time), so an application that sends no events
  loads nothing of it; a peer, not a dependency, so the application and `@leyyo/entity` share one
  copy of `outboxes` and its relays. `@leyyo/outbox-testing` runs `outboxStoreSuite` on the store
  (a dev dependency).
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
- `@leyyo/entity-trash` (entity-24, 2026-12-19) builds on `@leyyo/entity` (linked with `"*"`, a
  peer dependency): `EntityTrash` calls `repo.purgeTrash` and `purgeTombstones` of the hooks of
  `searchIndexHook` (`SearchTombstones`), so the tombstone index and its spec stay in the base and
  both change together. `@leyyo/lock` (leyyo/lock-mono, from the registry) is an optional peer of
  it: only the subpath `@leyyo/entity-trash/lock` imports it (`searchWriteTurn`), so an
  application without the turn loads nothing of it.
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
  (`RemoteLookupSource`: `lookupsOf`, `refsOf` and the optional `refsByCode` and `rollupsOf`,
  answering `{ items }`), so the routes of `EntityApi` and `RemoteLookupSource` change together.
  A `@Rollup` reads its counted entity from the same pool (entity-830), so the two entities need
  not be in one service.
- A record's lookup change goes on a topic of its entity, `{entity}.lookup-changed` (the leyyo rule
  `nam.3`; `entityNames.lookupTopic(fqn)`), only with `RelationSettings.lookupEvents` on (off by
  default). `EntityLookupListener` needs the topics of every lookup source, local and remote, from the
  hub of `@leyyo/core` (`hub.need('entity', ...)`, every pod; the application gives the hub its
  broker with `hub.useTopics(brokerHubTopics(broker))`), and clears the local lookup cache and the
  service's own shared lookup cache; services never share a cache prefix for lookups.
- The events of an entity go on topics of their entity too: `{entity}.ref-changed` and the
  lifecycle of every record, `{entity}.record-created`, `.record-updated`, `.record-trashed`,
  `.record-removed` (`entityNames.eventTopic(fqn, event)`, the literal
  `EntityEvent`; since 2026-12-23 a write leaves its lifecycle event only when something reads
  it: a relation that marks or cascades, a feed, a stored rollup, or a declared reader,
  `entities.hook({ lifecycle })`; design 4.3.5);
  `ENTITY_TOPICS` keeps only the shared `entity.record-written`, `entity.schema-outdated`,
  `entity.exchange-outdated`, `entity.rollup-outdated` and `entity.files-changed`. `EntityWorker`
  and `EntitySearchFeeder` take no broker: they need their topics from the hub
  (`hub.need('entity', ..., { mode: 'shared' })`, one pod of the service per event, a failure
  retried by the broker), the worker only the ref topics of sources of a `current` path, the
  delete topics of sources with an `onDelete` other than `keep` and every lifecycle topic of an
  entity a stored rollup counts (entity-830), the feeder the delete topics of the entities with
  search fields. Both follow the repositories made after `start`, and their
  `handle(topic, data)` routes by the event of the topic, so the outbox relay without a broker
  calls them as they are. Every handler checks the shape of an event's data first
  (`entityEventCheck`); the worker acts on `record-created` and `record-updated` only for stored
  rollups, the feeder skips them.
- The ClickHouse replica applies a patch in memory with `storePatcher` of `@leyyo/record`, like the
  SQL drivers and the memory store there.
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
  and `drainOutbox(outbox, between?)` (an outbox of `EntityOutbox`, round by round until it is
  empty); the memory record store is `MemoryRecordStore` of `@leyyo/record/testing`.
- The shared test helpers come from the registry: `testTool` of `@leyyo/core/testing` (config
  sources, `codeOf` / `rejectionOf`, `settle`, `lifecycle`, `envOf` for the server keys),
  `guardSuite` of `@leyyo/test/vitest` for every `guard.test.ts` and `testKit.tempFolder` of
  `@leyyo/test`.
- A suite gated on a real server says what it runs against, first in its `describe`:
  `vitestKit.useRealRun({ package, target, kind })` of `@leyyo/test/vitest`. A full run with the
  server keys set and `LEYYO_REAL_RUNS=1` (`LEYYO_REAL_RUNS=1 npm test`) records it in
  `docs/real-runs.json`; never with a filter (`-t`, one file), which would be recorded as the run
  of the package.
- The repository tests of `workspaces/base` say it through one helper: a test file that calls
  `openStores` of `test/stores.ts` calls `useStoreRun()` once at its top, which takes the target of
  the store the run chose (entity-t1094 checks the pair). The memory store and SQLite, which lives
  in the test process, are no server and record nothing.
- Every workspace is a Vitest project of its own (the root config runs them all). Packages resolve
  with the conditions Node itself has, whatever server keys are set: without `module` (a bundler's
  condition; Node cannot load the files the AWS SDK points it at) and with `module-sync` (else the
  tests and `@leyyo/graphql` load two copies of `graphql`, entity-t1093).
- On DynamoDB Local the tests set `indexRefreshMs: 20`: by default a new index waits 65 s before it
  is filled, one after the other, and `upgrade.test.ts` makes four.
- The record stores run their own shared tests in leyyo/record-mono. The repository tests of
  `workspaces/base` (with `entityRepoSuite` of `@leyyo/entity-testing` in `test/repo-suite.test.ts`)
  run on the memory store, or on the first server whose keys are set (see
  `workspaces/base/test/stores.ts`); the keys are those of the root drivers' configs (the leyyo
  `dsr.7.1` rule), a SQL server is `SQL_{DRIVER}_HOST` with `_PORT`, `_DATABASE`, `_USER` and
  `_PASSWORD`:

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
  | `SQL_SQLITE_FILE` (`:memory:`, or the path of a file)               | SQLite                 | a database in memory, or a file `<path>.<run>`        |

  SQLite needs no server and no container (`@leyyo/record-sqlite` on the built-in `node:sqlite`,
  entity-954): `SQL_SQLITE_FILE=:memory: npm test -w workspaces/base` runs the repository tests on
  it, each test file on a database of its own.
  ClickHouse (`COLUMNAR_CLICKHOUSE_URL`, `_USER`, `_PASSWORD`, `_DATABASE`) runs only the tests of
  `workspaces/clickhouse`. With `CACHE_REDIS_URL` the cache is Redis, with a key prefix of its own.
  The local servers are the containers of the leyyo catalog (`test-containers/README.md` of
  leyyo/docker-compose; start one with
  `docker compose -f ~/projects/leyyo/docker-compose/test-containers/compose.yaml --profile <name> up -d`),
  whose Env blocks give the variables: `ly-couchbase`, `ly-mongo`, `ly-postgres`, `ly-mysql` (as
  root: it creates databases), `ly-mssql` (SQL Server 2025, limited to 2 GB of memory, or Docker
  kills it), `ly-oracle` (as SYSTEM: it creates a user per run), `ly-firestore-emulator`,
  `ly-dynamodb`, `ly-cosmos` (it does not check the key), `ly-clickhouse` and `ly-redis`. SQL
  Server runs emulated on Apple silicon, so the repository tests of `workspaces/base` need
  `--no-file-parallelism` on it.

- The local Couchbase is shared with other projects: only `leyyo_test`, never `infra` or
  `infra_test`. In `workspaces/base` the record drivers are dev dependencies of the tests only;
  its `src` never imports them.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each package it changes and leaves the others as they are. Stage the files (`git add`), then `leyyo commit "<message>"` raises the build number of the changed packages when needed (`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the version of a package that did not change.
