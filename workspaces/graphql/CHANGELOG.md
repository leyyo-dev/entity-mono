# Changelog

## 2.0.56 (2026-12-28)

the reads that wait to be written tell their health: a hook, a query and metrics; a store that is down is no longer asked per read (entity-1223)

## 2.0.55 (2026-12-28)

texts of the reserved id and the JSON Patch limit, two literals defined; leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.54 (2026-12-28)

raise the floors of the leyyo ranges to the versions the code needs

## 2.0.53 (2026-12-28)

RefFieldNode names the ref of a field, i18n of common-i18n names the texts (common-2286); leyyo extract in the hints (cli-1087)

## 2.0.52 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.51 (2026-12-27)

@Relation takes the FQN of an entity of another service as plain text: @Relation('velo.tax.TaxCode') (entity-t1209 to entity-t1214)

## 2.0.50 (2026-12-26)

graphql: record fields only for the relations named in records; trash: a round ends at its deadline inside one repository (entity-t1142, entity-t1206, entity-t1207)

## 2.0.49 (2026-12-26)

Typed fields another package adds to an entity: @EntityPart

## 2.0.48 (2026-12-25)

entity: inherited access, outbox events and bulk reads hold on failures; uncertain notifications are parked

## 2.0.47 (2026-12-24)

lookups are read by their keys, so a store whose queries are behind its writes never caches a new record as missing (entity-t1100); a schema task makes the schema of a store attached late (entity-t1102)

## 2.0.46 (2026-12-24)

test runs on real stores are recorded; one copy of graphql in the tests on DynamoDB (common-2070, site-33)

## 2.0.45 (2026-12-23)

tests: the conflict retries really set in the concurrent-writer tests (core floor with the $testSet fix)

## 2.0.44 (2026-12-23)

recovery and the trash list leave the entity layer; soft-deleted records are purged after 5 minutes (prd.11.5)

## 2.0.43 (2026-12-18)

Page tokens in GraphQL, count=false on reports, @Units (entity-943, entity-654)

## 2.0.42 (2026-12-18)

Page lists by Google AIP-158 page tokens (entity-36)

## 2.0.41 (2026-12-17)

Merge-patch input of PATCH (entity-37)

## 2.0.40 (2026-12-17)

Raise the @leyyo/entity floor for mergePatch.keepNulls

## 2.0.39 (2026-12-17)

GraphQL patch as a JSON Merge Patch (entity-37)

## 2.0.38 (2026-12-17)

bodyMediaTypes of RouteDoc (entity-37)

## 2.0.37 (2026-12-14)

Lookups hold only stored fields of the record and are read with them alone (entity-604)

## 2.0.36 (2026-12-11)

entity: traits of an entity, and the immutable trait (no changes, deletes or trash; no write routes or mutations)

## 2.0.35 (2026-12-07)

Move the record stores and their drivers to leyyo/record-mono; repositories run on @leyyo/record, EntityRepoHost checks them before RecordStoreHost

## 2.0.34 (2026-12-07)

Gate entity loops and the store host on a completed startup

## 2.0.33 (2026-12-04)

entity-http, entity-graphql: raise the peer floors

## 2.0.32 (2026-12-04)

entity: list the trash, retry unconditional writes on a revision conflict, requireRevision

## 2.0.31 (2026-12-03)

List views: @EntityView, settings and hub layers, Prefer: view= on list and filter
