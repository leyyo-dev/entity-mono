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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/entity-testing

The shared tests of the entity packages, on Vitest: every package built on `@leyyo/entity` runs
them from its own test file against its own connection, so all of them keep the same behaviour.

```bash
npm install --save-dev vitest @leyyo/entity-testing
```

```ts
import { entityStoreSuite, entityStoreUniqueSuite } from '@leyyo/entity-testing';

entityStoreSuite(2, async (name) => ({ collection, dispose }));
entityStoreUniqueSuite(2, 5, create);
```

It is a test package: a dev dependency of tests only, never a dependency of production code, so
an application installed with `npm ci --omit=dev` carries neither it nor Vitest. The fakes that
need no Vitest (memory drivers and helpers) stay in `@leyyo/entity/testing`.

## Exports

- `entityStoreSuite`: the behaviour every record driver must have, on a queryable collection; it closes the store at the end, after `dispose`.
- `entityStoreUniqueSuite`: unique indexes, after `entityStoreSuite` on a collection of its own: a store with `hasUniqueIndexes` enforces them, one without refuses them.

Types:

- `EntityStoreSuiteFactory`: opens the store and gives an empty collection whose name is unique per call.
- `EntityStoreSuiteTarget`: an empty, queryable collection, with how to remove it afterwards.
