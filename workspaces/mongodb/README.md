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

                                                              ░██░██
                                                              ░██░██
░█████████████  ░███████ ░████████  ░████████ ░███████  ░████████░████████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██   ░███░██    ░██░██   ░███░███   ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░█████░██ ░███████  ░█████░██░██░█████
                                          ░██
                                    ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 mongodb
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/entity-mongodb

The entity store of `@leyyo/entity` on MongoDB: the repositories keep their records in a store of
`@leyyo/document-mongodb`.

```bash
npm install @leyyo/core @leyyo/document @leyyo/document-mongodb @leyyo/entity @leyyo/entity-document @leyyo/entity-mongodb
```

```ts
DocumentMongodb.create('main') /* .configure(...) */
  .attach();
MongoEntityStore.create().store('main').attach(); // the entity store `main`
```

- `.store(...)` takes the document store by its name, a DI token or itself; `main` when left out.
- Collections (and their indexes) are created by a command, never on connect (entity-t753).
- Its tests run the shared tests of `@leyyo/entity-testing` on a real server; see the workspace's
  `test/mongodb.test.ts` for the variables.
