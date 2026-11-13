# Later phases

Postponed on 2026-11-01 while designing (see `design.md`).

## Later

- [3][low] Check the portion routes: they are for services only; the check (a service token)
  comes with the IAM phase (2026-11-08).
  - Missing in `@leyyo/security` (security-mono 0.1.15, checked 2026-11-13): a token check that
    lets only a machine (service) token through and refuses a user token, the opposite of
    `@DenyM2m` (`@AllowM2m` only lets a machine token skip the permission rules; it refuses no user).
    Or a `this:<action>` permission held by the calling service, whose project group is still open
    (security-mono todo [2]). `@leyyo/entity-http` then puts it on `portion`, `portionsOf` and
    `portionsByCode` and takes `@leyyo/security` as a peer dependency.
- [6][low] Run **Cosmos DB partitions per isolation** on an account (built offline on 2026-11-13:
  `.isolationKeys(true)` and `cosmosEntityPartitions.partitioner`, design 6.1): the repository
  tests of `workspaces/base` on `DOCUMENT_COSMOS_ENDPOINT` with both on, and a way to move the
  documents of an existing store to the keys that start with the isolation.
- [12][nth] Add **storage per tenant**: a collection or scope per isolation value.
- [22][low] Emit **`entity.record-written` from the bulk writes of the workers** (2026-11-13): the
  portion refresh, marks, schema upgrades, exchange fills and `Repo.setInternal` write records
  without the event, so search and the ClickHouse mirror (`design.md` 12.1) catch up only at the
  record's next write or a `copyAll`.
