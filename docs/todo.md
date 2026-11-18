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

- [33][mid] Make UUID v7 the default id of `ids: 'uuid'` (`_newId` in `base/src/repo.ts`, today
  `randomUUID()`, a v4) with the UUID v7 of leyyo/util-mono: time-ordered ids go into a B-tree
  index in order (a clustered primary key of MySQL InnoDB above all) instead of splitting pages,
  and sort roughly by creation (user, 2026-11-18). Records keep the ids they have.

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

## From the NestJS comparison (user, 2026-11-17)

- [27][hot] **Record the history of `@InHistory` fields**: the decorator exists
  (`base/src/decorators.ts` near 296) and sets `isInHistory` in the meta (`base/src/meta.ts` near
  140), but nothing reads it, so no change is recorded, while `docs/design.md` (the field flags,
  near 327) says "changes are recorded in the history". Decide where the history lives (a
  collection of its own, the outbox, the event stream) and what a change holds (field, old and
  new value, who, when; `@Pii` values masked), then record it on every write path (update, patch,
  workers, cascades marked as system changes, design section 7).
- [28][hot] **Build `repo.across(...)`**: `docs/design.md` section 8 (isolation, near 597) says
  that crossing the isolation is explicit through `repo.across(...)`, logged and
  permission-checked, but `base/src/repo.ts` has no such method. Today only the workers read
  across isolations, internally. Give the method its permission, its log line and its tests, or
  take the line out of the design.

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [29][mid] `docs/design.md` section 9 reads trashed records through `repo.trashed(trashId)`, which
  `base/src/repo.ts` does not have; it also still lists the `restrict` and `detach` cascades, left
  out by section 4.3.3 (`OnDeleteItems` is `keep`, `mark`, `cascade`).
- [30][mid] `docs/design.md` section 11.1 lists `filter`, `count`, `set` and `unset` as `Repo`
  methods; the code has `list`, `setInternal`, and `unset` as an option of `update`.
- [31][mid] `docs/design.md` section 15 calls route subsets a later phase; they were built on
  2026-11-12 (`{ routes }`, `{ except }`). Its examples still write `@Field('text')`.
- [32][mid] The README lists 5 workspaces; there are 17 (the store adapters, `document`, `sql` and
  `clickhouse` are missing).

## GraphQL pairs (user, 2026-11-18)

- [34][hot] Cover pairs in `@leyyo/entity-graphql` as `@leyyo/entity-http` does; portions stay out
  of GraphQL (front ends never see a portion, only the pairs the views fill them with).
  - Add `productPairsOf(ids)` (`pairsOf`, at most 1000 ids, in the order of the ids, deleted ones
    reported as `entity-http` reports them) and `productPair(id)` (`pair`).
  - Type a relation field as the pair it carries instead of `JSON`: `brand: BrandPair`, nested
    relations with their own pair types (`country: CountryPair`), so a front end selects their
    fields and its codegen gets the types; `brandRecord` stays for the full view.
  - Update `docs/design.md` of leyyo/graphql-mono ("Entity resolvers"), the README, the use case
    and the samples row (prd.7); keep it in line with graphql-mono [7] (subgraph), where a relation
    to another service's entity becomes an entity reference.
