# Later phases

Postponed on 2026-11-01 while designing (see `design.md`).

## Later

- [6][low] Run **Cosmos DB partitions per isolation** on an account (built offline on 2026-11-13:
  `.isolationKeys(true)` and `cosmosEntityPartitions.partitioner`, design 6.1): the repository
  tests of `workspaces/base` on `DOCUMENT_COSMOS_ENDPOINT` with both on, and a way to move the
  documents of an existing store to the keys that start with the isolation.
- [12][nth] Add **storage per tenant**: a collection or scope per isolation value.
- [24][low] Build a **trash component** under entity (a workspace of its own; decided
  2026-11-16) and give it the search tombstones and the order of search writes:
  - Tombstones: `searchIndexHook` writes `{index}_tombstone` on every removal and never cleans
    it; purge those older than the longest redelivery window, on their own age (not the trash
    retention), also for entities without a trash.
  - Order of writes: two processes writing the same record at once can still land out of order
    in search (`docs/search.md` section 4); `@leyyo/search` has no conditional write, so this
    needs external versioning per engine (OpenSearch/Elasticsearch `version_type=external`) or a
    lock per record.

## Lifecycle hooks and notifications (user, 2026-11-15)

- [23][mid] Add **lifecycle hooks** of a record, like Laravel's model events and observers:
  `beforeInsert`, `afterInsert`, `beforeUpdate`, `afterUpdate`, `beforeTrash`, `afterTrash`,
  `beforeRecover`, `afterRecover`, `beforeRemove`, `afterRemove`, on the entity class or in an
  observer class.
  - A `before*` hook runs inside the write (in its transaction where the store has one): it may
    change the record or refuse the write with an error.
  - An `after*` hook runs after the write is committed, so it never sees a record that was rolled
    back; one that must not be lost goes through the outbox, like the record events.
  - **Notifications** are built on the `after*` hooks: a notification class (`OrderShipped`) sent
    to its recipients on the channels each one chooses (mail of leyyo/email-mono, SMS of
    leyyo/sms-mono, websocket, a database inbox), as Laravel's `notify()`.

## From the notes (user, 2026-11-17)

- [25][hot] **Check isolation values for `::`**: keys join them with `::` (`base/src/repo.ts` near
  3066, 3095, 4198), so `["a::b","c"]` and `["a","b::c"]` collide; ids are checked (near 3039),
  isolation values are not (deep audit 9.18, P2). Also check the shape of `entity.*` topic data
  before the cast in `base/src/worker.ts` near 160 (`null` gives a native TypeError; audit 3, X4).
- [26][low] Cache "not found" in the **pair cache** (`base/src/relations.ts` near 204 and 295;
  g:cas.1.1, the user, 2026-11-17); it skips it on purpose today.
