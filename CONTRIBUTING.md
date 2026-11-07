# Contributing

Leyyo monorepo of entities (the leyyo `mon` rules). Every sub-project lives in
`workspaces/{role}`; the root `workspaces` field lists them in build order. The design and its
decisions are in `docs/design.md`, the later phases in `docs/todo.md`. The developer tools
(version, commit, publish, banner) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`);
nothing a CI runs needs it.

| Folder               | Package                 | Role                                              |
| -------------------- | ----------------------- | ------------------------------------------------- |
| `workspaces/types`   | `@leyyo/entity-types`   | types shared with front ends; no runtime code     |
| `workspaces/base`    | `@leyyo/entity`         | entity definitions, repositories, cache-aside     |
| `workspaces/http`    | `@leyyo/entity-http`    | the standard endpoints of an entity as a contract |
| `workspaces/graphql` | `@leyyo/entity-graphql` | the standard GraphQL fields of an entity          |

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it). It is a peer dependency
  of every package except `@leyyo/entity-types`, and a dev dependency for its own tests.
- Store and cache drivers live in leyyo/document-mono and leyyo/cache-mono; `@leyyo/entity`
  depends only on their base packages (`@leyyo/document`, `@leyyo/cache`) and never imports a
  driver.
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
- The repository tests run on the memory store and cache by default. The store is a real server
  when its variable is set (the first of these, see `workspaces/base/test/stores.ts`), each run in a
  place of its own that is removed at the end:

  | Variable                                                    | Store                  | Place of a run                               |
  | ----------------------------------------------------------- | ---------------------- | -------------------------------------------- |
  | `COUCHBASE_URL`, `COUCHBASE_USERNAME`, `COUCHBASE_PASSWORD` | Couchbase              | a scope in `COUCHBASE_BUCKET` (`leyyo_test`) |
  | `MONGODB_URL` (a replica set), `MONGODB_DATABASE`           | MongoDB                | a database `leyyo_test_run_…`                |
  | `POSTGRES_URL`                                              | PostgreSQL (`jsonb`)   | a schema                                     |
  | `FIRESTORE_EMULATOR_HOST`                                   | the Firestore emulator | a project id                                 |
  | `DYNAMODB_ENDPOINT`                                         | DynamoDB Local         | a table prefix                               |

  Run the DynamoDB tests in `workspaces/base`: with `DYNAMODB_ENDPOINT` set the Vitest config drops
  the `module` condition for the AWS SDK, which breaks the graphql tests. With `REDIS_URL` the cache
  is Redis, with a key prefix of its own. The local servers of
  leyyo/document-mono serve: `mongodb://127.0.0.1:57027/?directConnection=true`,
  `postgres://postgres:leyyo@127.0.0.1:55442/leyyo_test`, `127.0.0.1:58180`,
  `http://127.0.0.1:58000`.

- The local Couchbase is shared with other projects: only `leyyo_test`, never `infra` or
  `infra_test`. The drivers are dev dependencies of the tests only; `src` never imports them.

## Before committing

`npm run check` must pass. Every commit raises the version, the same in every workspace:
`leyyo commit "<message>"` raises the build number when needed (`leyyo bump minor` and the like for
a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit whose version is not greater
than the one in `HEAD`.
