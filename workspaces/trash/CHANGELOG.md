# Changelog

## 0.1.9 (2027-01-01)

The inbox and the search index of a package start with leyyo_: leyyo_notification_inbox, leyyo_entity_search

## 0.1.8 (2026-12-28)

the reads that wait to be written tell their health: a hook, a query and metrics; a store that is down is no longer asked per read (entity-1223)

## 0.1.7 (2026-12-28)

texts of the reserved id and the JSON Patch limit, two literals defined; leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 0.1.6 (2026-12-28)

RefFieldNode names the ref of a field, i18n of common-i18n names the texts (common-2286); leyyo extract in the hints (cli-1087)

## 0.1.5 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 0.1.4 (2026-12-26)

graphql: record fields only for the relations named in records; trash: a round ends at its deadline inside one repository (entity-t1142, entity-t1206, entity-t1207)

## 0.1.3 (2026-12-23)

tests: the conflict retries really set in the concurrent-writer tests (core floor with the $testSet fix)

## 0.1.2 (2026-12-23)

recovery and the trash list leave the entity layer; soft-deleted records are purged after 5 minutes (prd.11.5)

## 0.1.1 (2026-12-23)

entity: on an isolate host started loops run only through tick, which every EntityLoop now has (entity-648)

## 0.1.0 (2026-12-19)

entity: entity-trash (loop, tombstone purge, write turn), SQLite test store, entities in entity.declared, history purpose chain, multi-word search under hidden fields (entity-24, entity-954, entity-962, entity-715, entity-731)
