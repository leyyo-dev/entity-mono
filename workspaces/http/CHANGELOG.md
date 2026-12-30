# Changelog

## 2.0.84 (2026-12-30)

entity: records held back from deletion (entity-1255), the erasure of a person with @DataSubject (protect-149)

## 2.0.83 (2026-12-29)

entity: onDelete 'restrict' and RecordInUseError (entity-1229, entity-1230); jobs find refs of numeric ids

## 2.0.82 (2026-12-28)

the reads that wait to be written tell their health: a hook, a query and metrics; a store that is down is no longer asked per read (entity-1223)

## 2.0.81 (2026-12-28)

texts of the reserved id and the JSON Patch limit, two literals defined; leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.80 (2026-12-28)

RefFieldNode names the ref of a field, i18n of common-i18n names the texts (common-2286); leyyo extract in the hints (cli-1087)

## 2.0.79 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.78 (2026-12-26)

Typed fields another package adds to an entity: @EntityPart

## 2.0.77 (2026-12-25)

the reason of the value form of literals (lit.2.3)

## 2.0.76 (2026-12-25)

entity: inherited access, outbox events and bulk reads hold on failures; uncertain notifications are parked

## 2.0.75 (2026-12-24)

entity: a JSON patch whose copies grow too large is refused, and a report value reads long spaces in no time (entity-t1110, entity-t1111, entity-t1120)

## 2.0.74 (2026-12-23)

tests: the conflict retries really set in the concurrent-writer tests (core floor with the $testSet fix)

## 2.0.73 (2026-12-23)

recovery and the trash list leave the entity layer; soft-deleted records are purged after 5 minutes (prd.11.5)

## 2.0.72 (2026-12-19)

entity-http: JSON Patch through @InputFor, JsonPatchCall removed (common-1987); @Entity carries ENTITY_TAG (server-24)

## 2.0.71 (2026-12-18)

Page tokens in GraphQL, count=false on reports, @Units (entity-943, entity-654)

## 2.0.70 (2026-12-18)

Page lists by Google AIP-158 page tokens (entity-36)

## 2.0.69 (2026-12-17)

Raise the floor of entity in entity-http

## 2.0.68 (2026-12-17)

JSON Patch on PATCH routes and Repo.patch (entity-37)

## 2.0.67 (2026-12-17)

Merge-patch input of PATCH (entity-37)

## 2.0.66 (2026-12-17)

Raise the @leyyo/entity floor for mergePatch.keepNulls

## 2.0.65 (2026-12-17)

GraphQL patch as a JSON Merge Patch (entity-37)

## 2.0.64 (2026-12-17)

bodyMediaTypes of RouteDoc (entity-37)

## 2.0.63 (2026-12-16)

Raise the peer floors to the versions that export what the packages import

## 2.0.62 (2026-12-16)

Take JSON Merge Patch on PATCH routes and allow seed ids inside a seed scope

## 2.0.61 (2026-12-16)

The _revision of a PUT or PATCH body is a condition like ?revision (entity-775)

## 2.0.60 (2026-12-16)

Name the revision a write lost to in a 409 and a 412, with an ETag (entity-776)

## 2.0.59 (2026-12-14)

Lookups hold only stored fields of the record and are read with them alone (entity-604)

## 2.0.58 (2026-12-13)

Raise the floor of @leyyo/entity in entity-http to the rollup types

## 2.0.57 (2026-12-13)

Add repo.change, rollups of an entity of another service (POST .../rollups) and the check of @Derived from fields

## 2.0.56 (2026-12-11)

entity: the outbox relay on @leyyo/outbox, applyEarly, makeDeclared

## 2.0.55 (2026-12-11)

entity: traits of an entity, and the immutable trait (no changes, deletes or trash; no write routes or mutations)

## 2.0.54 (2026-12-11)

base, http: @Rollup fields computed on answer, one report per field and page (entity-829)

## 2.0.53 (2026-12-11)

http: an unclear tree is a developer error (entity-826)

## 2.0.52 (2026-12-11)

entity-http: entity-types ^2.0.30 for LookupNode

## 2.0.51 (2026-12-11)

Lookup options per entity and the lookup-nodes route of trees (entity-815)

## 2.0.50 (2026-12-10)

entity-http: an OR group needs two conditions (minItems: 2, a 422 as other shape errors)

## 2.0.49 (2026-12-10)

entity: OR groups in the where of a list filter

## 2.0.48 (2026-12-07)

Move the record stores and their drivers to leyyo/record-mono; repositories run on @leyyo/record, EntityRepoHost checks them before RecordStoreHost

## 2.0.47 (2026-12-07)

Gate entity loops and the store host on a completed startup

## 2.0.46 (2026-12-04)

entity-http, entity-graphql: raise the peer floors

## 2.0.45 (2026-12-04)

entity: list the trash, retry unconditional writes on a revision conflict, requireRevision

## 2.0.44 (2026-12-03)

DELETE compares ?revision; ref routes secured only when served; no-op update writes nothing; eager hint

## 2.0.43 (2026-12-03)

Raise peer floors to the versions the packages import from

## 2.0.42 (2026-12-03)

List views: @EntityView, settings and hub layers, Prefer: view= on list and filter
