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

       ░██                                                                   ░██
       ░██                                                                   ░██
 ░████████ ░███████  ░███████ ░██    ░██░█████████████  ░███████ ░████████░████████
░██    ░██░██    ░██░██    ░██░██    ░██░██   ░██   ░██░██    ░██░██    ░██  ░██
░██    ░██░██    ░██░██       ░██    ░██░██   ░██   ░██░█████████░██    ░██  ░██
░██   ░███░██    ░██░██    ░██░██   ░███░██   ░██   ░██░██       ░██    ░██  ░██
 ░█████░██ ░███████  ░███████  ░█████░██░██   ░██   ░██ ░███████ ░██    ░██   ░████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 document
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/entity-document

The shared part of the entity stores on document databases: `DocumentEntityStore` keeps the
records of `@leyyo/entity`'s repositories in a document store of `@leyyo/document`. Applications use
the adapter of their database, not this package:

| Database  | Adapter                   | Document store              |
| --------- | ------------------------- | --------------------------- |
| Couchbase | `@leyyo/entity-couchbase` | `@leyyo/document-couchbase` |
| MongoDB   | `@leyyo/entity-mongodb`   | `@leyyo/document-mongodb`   |
| Firestore | `@leyyo/entity-firestore` | `@leyyo/document-firestore` |
| DynamoDB  | `@leyyo/entity-dynamodb`  | `@leyyo/document-dynamodb`  |

- Every call goes to the document store, whose queries, transactions and indexes mean the same; its
  errors come out as the errors of `@leyyo/entity` (`StoreExistsError`, `StoreChangedError`, ...).
- `.store(...)` takes the document store by its name, a DI token or itself; `main` when left out.
  A store of another kind stops the start (`leyyo.entity.store.wrong-connection`).
- The adapter connects the document store when it is not connected and never closes it (entity-t436).
- The adapter runs on a store whose client lives for the process only: a document store with
  `connectionScope: 'request'` stops the start with `leyyo.entity.store.unsupported-scope` (see
  "Connection scope" in `@leyyo/entity`).
