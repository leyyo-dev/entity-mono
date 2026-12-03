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

       ░██                                                              ░██░██
       ░██                                                              ░██░██
 ░████████░██    ░██░████████  ░██████  ░█████████████  ░███████  ░████████░████████
░██    ░██░██    ░██░██    ░██      ░██ ░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██    ░██░██    ░██░██    ░██ ░███████ ░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░███░██   ░███░██    ░██░██   ░██ ░██   ░██   ░██░██    ░██░██   ░███░███   ░██
 ░█████░██ ░█████░██░██    ░██ ░█████░██░██   ░██   ░██ ░███████  ░█████░██░██░█████
                 ░██
           ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 dynamodb
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/entity-dynamodb

The entity store of `@leyyo/entity` on DynamoDB: the repositories keep their records in a store of
`@leyyo/document-dynamodb`.

```bash
npm install @leyyo/core @leyyo/document @leyyo/document-dynamodb @leyyo/entity @leyyo/entity-document @leyyo/entity-dynamodb
```

```ts
DocumentDynamodb.create('main') /* .configure(...) */
  .attach();
DynamoEntityStore.create().store('main').attach(); // the entity store `main`
```

- `.store(...)` takes the document store by its name, a DI token or itself; `main` when left out.
- Collections (and their indexes) are created by a command, never on connect (entity-t753).
- Its tests run the shared tests of `@leyyo/entity-testing` on a real server; see the workspace's
  `test/dynamodb.test.ts` for the variables.
