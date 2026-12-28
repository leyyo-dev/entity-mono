# Changelog

## 2.0.51 (2026-12-28)

the reads that wait to be written tell their health: a hook, a query and metrics; a store that is down is no longer asked per read (entity-1223)

## 2.0.50 (2026-12-28)

texts of the reserved id and the JSON Patch limit, two literals defined; leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.49 (2026-12-28)

RefFieldNode names the ref of a field, i18n of common-i18n names the texts (common-2286); leyyo extract in the hints (cli-1087)

## 2.0.48 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.47 (2026-12-25)

entity: inherited access, outbox events and bulk reads hold on failures; uncertain notifications are parked

## 2.0.46 (2026-12-24)

entity-clickhouse: pages by after, the key ends every order, group keys end the order of groups; encryptStored resumes on every store (entity-t1103)

## 2.0.45 (2026-12-23)

recovery and the trash list leave the entity layer; soft-deleted records are purged after 5 minutes (prd.11.5)

## 2.0.44 (2026-12-23)

lifecycle events only for a reader: no outbox row, diff, transaction or history values without one (prd.11)

## 2.0.43 (2026-12-23)

loops over a set that changes page by keyset: reindex, updateMany, ACL moves, the mirror copy, the key list; page tokens are total across isolations (record-60)

## 2.0.42 (2026-12-23)

tests: config tests take only their own keys; the Exceptionless suite reads its key from the server; a stopped mirror still lets lifecycle events out (llm-363, error-68, entity-1021)

## 2.0.41 (2026-12-23)

tests: real-run records in the remaining suites, a describe per server, targets that name the sandbox (site-33)

## 2.0.40 (2026-12-23)

entity: on an isolate host started loops run only through tick, which every EntityLoop now has (entity-648)

## 2.0.39 (2026-12-17)

Merge-patch input of PATCH (entity-37)

## 2.0.38 (2026-12-16)

Area errors built here carry connection and driver (dsr.10.4)

## 2.0.37 (2026-12-11)

entity: the outbox relay on @leyyo/outbox, applyEarly, makeDeclared

## 2.0.36 (2026-12-07)

Move the record stores and their drivers to leyyo/record-mono; repositories run on @leyyo/record, EntityRepoHost checks them before RecordStoreHost

## 2.0.35 (2026-12-07)

Gate entity loops and the store host on a completed startup

## 2.0.34 (2026-12-03)

Raise peer floors to the versions the packages import from
