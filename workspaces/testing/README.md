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

   ░██                        ░██   ░██
   ░██                        ░██
░████████░███████  ░███████░████████░██░████████  ░████████
   ░██  ░██    ░██░██         ░██   ░██░██    ░██░██    ░██
   ░██  ░█████████ ░███████   ░██   ░██░██    ░██░██    ░██
   ░██  ░██              ░██  ░██   ░██░██    ░██░██   ░███
    ░████░███████  ░███████    ░████░██░██    ░██ ░█████░██
                                                        ░██
                                                  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 testing
🟩 stable
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js only (test tooling).

# @leyyo/entity-testing

The shared tests of the entity repositories, on Vitest: the hooks of a repository (field issues)
and its file relations, run against a collection of any record store, so a repository behaves the
same on every database. The shared tests of the record stores themselves are in
`@leyyo/record-testing` (leyyo/record-mono).

```bash
npm install --save-dev vitest @leyyo/entity-testing
```

```ts
import { recordStores } from '@leyyo/record';
import { entityRepoSuite } from '@leyyo/entity-testing';

entityRepoSuite(async (name) => ({ collection: recordStores.get().collection(name), dispose }));
```

It is a test package: a dev dependency of tests only, never a dependency of production code, so
an application installed with `npm ci --omit=dev` carries neither it nor Vitest. The fakes that
need no Vitest stay in `@leyyo/entity/testing`; the memory record store is in
`@leyyo/record/testing`.

## Exports

- `entityRepoSuite`: repository hooks that report field issues, and file relations (claims and
  releases through `fileHooks`), on an empty collection of the store.

Types:

- `EntityRepoSuiteFactory`: opens the store and gives an empty collection whose name is unique per call.
- `EntityRepoSuiteTarget`: an empty collection, with how to remove it afterwards.
