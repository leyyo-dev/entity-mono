# Later phases

Postponed on 2026-11-01 while designing (see `design.md`).

## Later

- [3][low] Check the portion routes: they are for services only; the check (a service token)
  comes with the IAM phase (2026-11-08).
  - Checked again 2026-11-13 against `@leyyo/security` 0.1.17: `this:<action>` now resolves to the
    project group of the service (`systemInfo.project` of `@leyyo/core` 4.1.215), so
    `@HasPermission('this:<action>')` would ask the caller for `<group>:<action>`. Still missing:
    a token check that lets only a machine (service) token through and refuses a user token, the
    opposite of `@DenyM2m` (`@AllowM2m` only lets a machine token skip the permission rules); a
    permission alone also passes a user who holds it, so it is not "services only". Also to decide:
    the action's name (e.g. `this:read-portions`), and that the routes then need `@Authenticate`
    and `@LoadPermissions` in every service using `@leyyo/entity-http` (without them every call
    of these routes is 403). `@leyyo/entity-http` then puts it on `portion`, `portionsOf` and
    `portionsByCode` and takes `@leyyo/security` as a peer dependency.
- [6][low] Run **Cosmos DB partitions per isolation** on an account (built offline on 2026-11-13:
  `.isolationKeys(true)` and `cosmosEntityPartitions.partitioner`, design 6.1): the repository
  tests of `workspaces/base` on `DOCUMENT_COSMOS_ENDPOINT` with both on, and a way to move the
  documents of an existing store to the keys that start with the isolation.
- [12][nth] Add **storage per tenant**: a collection or scope per isolation value.
