# Later phases

Postponed on 2026-11-01 while designing (see `design.md`).

## Later

- [6][low] Run **Cosmos DB partitions per isolation** on an account (built offline on 2026-11-13:
  `.isolationKeys(true)` and `cosmosEntityPartitions.partitioner`, design 6.1): the repository
  tests of `workspaces/base` on `DOCUMENT_COSMOS_ENDPOINT` with both on, and a way to move the
  documents of an existing store to the keys that start with the isolation.
- [12][nth] Add **storage per tenant**: a collection or scope per isolation value.
