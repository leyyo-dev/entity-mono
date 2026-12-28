# Changelog

## 2.0.21 (2026-12-28)

the reads that wait to be written tell their health: a hook, a query and metrics; a store that is down is no longer asked per read (entity-1223)

## 2.0.20 (2026-12-28)

texts of the reserved id and the JSON Patch limit, two literals defined; leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.19 (2026-12-28)

RefFieldNode names the ref of a field, i18n of common-i18n names the texts (common-2286); leyyo extract in the hints (cli-1087)

## 2.0.18 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.17 (2026-12-23)

recovery and the trash list leave the entity layer; soft-deleted records are purged after 5 minutes (prd.11.5)

## 2.0.16 (2026-12-17)

Raise the floor of entity in entity-testing

## 2.0.15 (2026-12-17)

Record lifecycle hooks and @EntityObserver (entity-23); encryptStored (protect-6)

## 2.0.14 (2026-12-17)

Merge-patch input of PATCH (entity-37)

## 2.0.13 (2026-12-14)

Take FieldIssues from @leyyo/core, shared with the input-stage checks (common-1429)

## 2.0.12 (2026-12-14)

Mark the Node.js-only packages: the node-only keyword and the runtime line of the README (key.1.8)

## 2.0.11 (2026-12-07)

Move the record stores and their drivers to leyyo/record-mono; repositories run on @leyyo/record, EntityRepoHost checks them before RecordStoreHost

## 2.0.10 (2026-12-07)

Gate entity loops and the store host on a completed startup
