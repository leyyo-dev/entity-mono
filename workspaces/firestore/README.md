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

    ░████░██                             ░██
   ░██                                   ░██
░████████░██░██░████░███████  ░███████░████████░███████ ░██░████░███████
   ░██   ░██░███   ░██    ░██░██         ░██  ░██    ░██░███   ░██    ░██
   ░██   ░██░██    ░█████████ ░███████   ░██  ░██    ░██░██    ░█████████
   ░██   ░██░██    ░██              ░██  ░██  ░██    ░██░██    ░██
   ░██   ░██░██     ░███████  ░███████    ░████░███████ ░██     ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 firestore

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/entity-firestore

The entity store of `@leyyo/entity` on Firestore: the repositories keep their records in a store of
`@leyyo/document-firestore`.

```bash
npm install @leyyo/core @leyyo/document @leyyo/document-firestore @leyyo/entity @leyyo/entity-document @leyyo/entity-firestore
```

```ts
FirestoreStore.create('main') /* .firestore(...) */
  .attach();
FirestoreEntityStore.create().store('main').attach(); // the entity store `default`
```

- `.store(...)` takes the document store by its name, a DI token or itself; `default` when left out.
- Collections (and their indexes) are created by a command, never on connect.
- Its tests run the shared tests of `@leyyo/entity/testing` on a real server; see the workspace's
  `test/firestore.test.ts` for the variables.
