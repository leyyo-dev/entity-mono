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
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/entity-firestore

The entity store of `@leyyo/entity` on Firestore: the repositories keep their records in a store of
`@leyyo/document-firestore`.

```bash
npm install @leyyo/core @leyyo/document @leyyo/document-firestore @leyyo/entity @leyyo/entity-document @leyyo/entity-firestore
```

```ts
DocumentFirestore.create('main') /* .configure(...) */
  .attach();
FirestoreEntityStore.create().store('main').attach(); // the entity store `main`
```

- `.store(...)` takes the document store by its name, a DI token or itself; `main` when left out.
- Collections (and their indexes) are created by a command, never on connect (entity-t753).
- Its tests run the shared tests of `@leyyo/entity-testing` on a real server; see the workspace's
  `test/firestore.test.ts` for the variables.
