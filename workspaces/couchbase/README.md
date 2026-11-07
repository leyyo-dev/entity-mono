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

                                        ░██       ░██
                                        ░██       ░██
 ░███████  ░███████ ░██    ░██ ░███████ ░████████ ░████████  ░██████  ░███████  ░███████
░██    ░██░██    ░██░██    ░██░██    ░██░██    ░██░██    ░██      ░██░██       ░██    ░██
░██       ░██    ░██░██    ░██░██       ░██    ░██░██    ░██ ░███████ ░███████ ░█████████
░██    ░██░██    ░██░██   ░███░██    ░██░██    ░██░███   ░██░██   ░██       ░██░██
 ░███████  ░███████  ░█████░██ ░███████ ░██    ░██░██░█████  ░█████░██░███████  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 couchbase

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/entity-couchbase

The entity store of `@leyyo/entity` on Couchbase: the repositories keep their records in a store of
`@leyyo/document-couchbase`.

```bash
npm install @leyyo/core @leyyo/document @leyyo/document-couchbase @leyyo/entity @leyyo/entity-document @leyyo/entity-couchbase
```

```ts
CouchbaseStore.create('main') /* .couchbase(...) */
  .attach();
CouchbaseEntityStore.create().store('main').attach(); // the entity store `default`
```

- `.store(...)` takes the document store by its name, a DI token or itself; `default` when left out.
- Collections (and their indexes) are created by a command, never on connect.
- Its tests run the shared tests of `@leyyo/entity/testing` on a real server; see the workspace's
  `test/couchbase.test.ts` for the variables.
