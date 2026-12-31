# Changelog

## 2.0.172 (2027-01-01)

The inbox and the search index of a package start with leyyo_: leyyo_notification_inbox, leyyo_entity_search

## 2.0.171 (2026-12-31)

The outbox collection of the repositories is leyyo_broker_outbox

## 2.0.170 (2026-12-31)

Cache clears an outage lost are done again on their own once the cache is back, and at the shutdown

## 2.0.169 (2026-12-31)

A write that lost to another one forgets the record in the call, so read again and try again succeeds

## 2.0.168 (2026-12-30)

entity: records held back from deletion (entity-1255), the erasure of a person with @DataSubject (protect-149)

## 2.0.167 (2026-12-30)

test: the hub tests run against MemoryHub of @leyyo/common-testing

## 2.0.166 (2026-12-30)

entity: @IgnoreAudit leaves the ordinary reads of an entity or the reads of a method out of the kept reads (security-396)

## 2.0.165 (2026-12-29)

entity: onDelete 'restrict' and RecordInUseError (entity-1229, entity-1230); jobs find refs of numeric ids

## 2.0.164 (2026-12-29)

docs: the opening line of the README says what the package is today

## 2.0.163 (2026-12-28)

the reads that wait to be written tell their health: a hook, a query and metrics; a store that is down is no longer asked per read (entity-1223)

## 2.0.162 (2026-12-28)

texts of the reserved id and the JSON Patch limit, two literals defined; leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.161 (2026-12-28)

RefFieldNode names the ref of a field, i18n of common-i18n names the texts (common-2286); leyyo extract in the hints (cli-1087)

## 2.0.160 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.159 (2026-12-27)

@Relation by FQN copies the nested refs that the interface {fqn}Ref says, read from the type records; no class needed (entity-t1215 to entity-t1218)

## 2.0.158 (2026-12-27)

@Relation takes the FQN of an entity of another service as plain text: @Relation('velo.tax.TaxCode') (entity-t1209 to entity-t1214)

## 2.0.157 (2026-12-26)

graphql: record fields only for the relations named in records; trash: a round ends at its deadline inside one repository (entity-t1142, entity-t1206, entity-t1207)

## 2.0.156 (2026-12-26)

Typed fields another package adds to an entity: @EntityPart

## 2.0.155 (2026-12-26)

Keep a @Secret value out of the history unless its field says so: @MaskHistory, @KeepHistory with a reason

## 2.0.154 (2026-12-26)

Keep who read which records, for a reader that asks: entities.hook({ reads })

## 2.0.153 (2026-12-26)

Every field goes in the history; @IgnoreHistory keeps one out, @InHistory is gone

## 2.0.152 (2026-12-25)

entity: an object, a map or a list field gets no index of its whole value; @I18n names its widget (entity-t1170, entity-t1171)

## 2.0.151 (2026-12-25)

entity: @InHistory protects @Secret values and DTOs with a private field inside; @InEvent refuses such DTOs (entity-t1169)

## 2.0.150 (2026-12-25)

entity: the tests of an internal module run on the sources only

## 2.0.149 (2026-12-25)

entity: inherited access, outbox events and bulk reads hold on failures; uncertain notifications are parked

## 2.0.148 (2026-12-24)

entity: a JSON patch whose copies grow too large is refused, and a report value reads long spaces in no time (entity-t1110, entity-t1111, entity-t1120)

## 2.0.147 (2026-12-24)

@InEvent: the values of the marked fields go in every lifecycle event

## 2.0.144 (2026-12-24)

docs: the known limits of common-2070 where the developer reads them

## 2.0.143 (2026-12-24)

entity: warn when an event a call brings has no relay on a store that cannot tell its collections (common-2070)

## 2.0.142 (2026-12-24)

Try a write again when only a record of the work alongside changed meanwhile

## 2.0.141 (2026-12-24)

outbox and entity schemas: a new table is made with its indexes (common-2070)

## 2.0.140 (2026-12-24)

lookups are read by their keys, so a store whose queries are behind its writes never caches a new record as missing (entity-t1100); a schema task makes the schema of a store attached late (entity-t1102)

## 2.0.139 (2026-12-24)

the two indexes of an entity outbox are made at once where the store takes that

## 2.0.138 (2026-12-24)

the indexes of a store that allows it are made at once, 10 on DynamoDB in 69 s instead of 652; the warning of a late source is logged instead of failing the first write (common-2070)

## 2.0.137 (2026-12-24)

test runs on real stores are recorded; one copy of graphql in the tests on DynamoDB (common-2070, site-33)

## 2.0.136 (2026-12-24)

an insert and each record of a bulk job are tried again after a store's abort; StoreAbortedError of @leyyo/record replaces the check by name (common-2070)

## 2.0.135 (2026-12-23)

a store's own abort is tried again by the conflict loop; a call event without its outbox collection is a clear developer error; the schema host makes a late pass (common-2070, record-39)

## 2.0.134 (2026-12-23)

the stored-encryption job runs at ticks on an edge host and resumes by keyset; the ACL broadcast of forget is deferred work (entity-648)

## 2.0.133 (2026-12-23)

tests: the conflict retries really set in the concurrent-writer tests (core floor with the $testSet fix)

## 2.0.132 (2026-12-23)

test: a wide time bound for the regex run under coverage

## 2.0.131 (2026-12-23)

docs: four lifecycle events; no recover hook in the write steps

## 2.0.130 (2026-12-23)

recovery and the trash list leave the entity layer; soft-deleted records are purged after 5 minutes (prd.11.5)

## 2.0.129 (2026-12-23)

lifecycle events only for a reader: no outbox row, diff, transaction or history values without one (prd.11)

## 2.0.128 (2026-12-23)

loops over a set that changes page by keyset: reindex, updateMany, ACL moves, the mirror copy, the key list; page tokens are total across isolations (record-60)

## 2.0.127 (2026-12-23)

tests: real-run records in the remaining suites, a describe per server, targets that name the sandbox (site-33)

## 2.0.126 (2026-12-23)

entity: the outbox relay hands an in-process handler the event id (entity-1014)

## 2.0.125 (2026-12-23)

entity: on an isolate host started loops run only through tick, which every EntityLoop now has (entity-648)

## 2.0.124 (2026-12-23)

entity: repositories.transaction writes several records all or none, repo.updateMany changes the records of a filter; the old one-text payload fallback is gone; one warning for a narrowed search over records without field texts (entity-778, entity-715, entity-731)

## 2.0.123 (2026-12-19)

entity: entity-trash (loop, tombstone purge, write turn), SQLite test store, entities in entity.declared, history purpose chain, multi-word search under hidden fields (entity-24, entity-954, entity-962, entity-715, entity-731)

## 2.0.122 (2026-12-19)

entity-http: JSON Patch through @InputFor, JsonPatchCall removed (common-1987); @Entity carries ENTITY_TAG (server-24)

## 2.0.121 (2026-12-18)

entity: record-bound encryption (protect-5), searchable encrypted fields (protect-45), notifications (entity-23), narrowed search answers (entity-731)

## 2.0.120 (2026-12-18)

Raise the floors of the new exports

## 2.0.119 (2026-12-18)

Page tokens in GraphQL, count=false on reports, @Units (entity-943, entity-654)

## 2.0.118 (2026-12-18)

Page lists by Google AIP-158 page tokens (entity-36)

## 2.0.117 (2026-12-17)

JSON Patch on PATCH routes and Repo.patch (entity-37)

## 2.0.116 (2026-12-17)

Record lifecycle hooks and @EntityObserver (entity-23); encryptStored (protect-6)

## 2.0.115 (2026-12-17)

Merge-patch input of PATCH (entity-37)

## 2.0.114 (2026-12-17)

GraphQL patch as a JSON Merge Patch (entity-37)

## 2.0.113 (2026-12-16)

Take JSON Merge Patch on PATCH routes and allow seed ids inside a seed scope

## 2.0.112 (2026-12-16)

A list may leave its count out and answer more instead of total (entity-36)

## 2.0.111 (2026-12-16)

entity.schema plans an index for a filterable nested ref (entity-633)

## 2.0.110 (2026-12-16)

Test: record store errors carry connection and driver (dsr.10.4)

## 2.0.109 (2026-12-16)

An index for the trash list, partial on the trashed records (entity-791)

## 2.0.108 (2026-12-16)

trash and remove without a revision are tried again after a store write conflict (entity-792)

## 2.0.107 (2026-12-16)

Name the revision a write lost to in a 409 and a 412, with an ETag (entity-776)

## 2.0.106 (2026-12-15)

entityContext.isolationValues() (entity-713)

## 2.0.105 (2026-12-15)

README: bounded retries of an unconditional write, an injectable outbox handler; docs on EntityOutbox (entity-795, entity-782)

## 2.0.104 (2026-12-15)

across(): ids and isolation values only at debug (entity-799)

## 2.0.103 (2026-12-14)

The lookup caches keep "not found"; a recover and an insert of a given id clear it (entity-26)

## 2.0.102 (2026-12-14)

Lookups hold only stored fields of the record and are read with them alone (entity-604)

## 2.0.101 (2026-12-14)

Say that views take records cut by select (entity-605)

## 2.0.100 (2026-12-14)

Take FieldIssues from @leyyo/core, shared with the input-stage checks (common-1429)

## 2.0.99 (2026-12-14)

Start the entity loops in @OnServe (common-1774); count repositories as users of their record-store connection

## 2.0.98 (2026-12-13)

Add repo.change, rollups of an entity of another service (POST .../rollups) and the check of @Derived from fields

## 2.0.97 (2026-12-11)

entity: the source of a queue or delayed job is its destination too (common-1760)

## 2.0.96 (2026-12-11)

entity: the writer of a task comes from callHandler.source of core 2.0.203; its own task detection is gone (common-1512)

## 2.0.95 (2026-12-11)

entity: every start makes the declared @Injectable repositories, not only the schema plan, so a lazy repository starts in production too

## 2.0.94 (2026-12-11)

README promises name their tests (placeholder ids resolved)

## 2.0.93 (2026-12-11)

entity: the EntityOutbox name is main by default in the docs

## 2.0.92 (2026-12-11)

entity: the outbox relay on @leyyo/outbox, applyEarly, makeDeclared

## 2.0.91 (2026-12-11)

entity: fields computed on read and rollups are @ServerSet (readOnly in documents)

## 2.0.90 (2026-12-11)

entity: fill stored rollups that records lack when the worker starts (entity.rollup-outdated)

## 2.0.89 (2026-12-11)

entity: stored rollups (when: 'always'), computed again by EntityWorker from the counted entity's events

## 2.0.88 (2026-12-11)

entity: traits of an entity, and the immutable trait (no changes, deletes or trash; no write routes or mutations)

## 2.0.87 (2026-12-11)

base, http: @Rollup fields computed on answer, one report per field and page (entity-829)

## 2.0.86 (2026-12-11)

base: @Derived with when 'read', computed on answer and never stored (entity-828)

## 2.0.85 (2026-12-10)

entity: OR groups in the where of a list filter

## 2.0.84 (2026-12-10)

entity: a file relation writes its widget and its custom DTO into its schema (doc-209)

## 2.0.83 (2026-12-10)

entity: an update moves a field only along its @Transitions (doc-203)

## 2.0.82 (2026-12-10)

entity: the list-info rule itself (left out of the last commit)

## 2.0.81 (2026-12-10)

entity: x-leyyo.list from @InList and @Sortable (entity-types: SchemaList)

## 2.0.80 (2026-12-10)

entity-types: RelationKind, RelationRole and the x-leyyo shapes of relation and filter

## 2.0.79 (2026-12-10)

entity: x-leyyo.filter in the JSON Schema of @Filterable fields (ops, isFavorite, isRegex)

## 2.0.78 (2026-12-10)

entity: exchange currencies in upper case in the docs and the setup hint

## 2.0.77 (2026-12-10)

entity: relation written into x-leyyo

## 2.0.76 (2026-12-10)

Entity: alongside work in the transaction of a write; the Postgres runs of the base tests pass

## 2.0.75 (2026-12-07)

Move the record stores and their drivers to leyyo/record-mono; repositories run on @leyyo/record, EntityRepoHost checks them before RecordStoreHost

## 2.0.74 (2026-12-07)

Gate entity loops and the store host on a completed startup

## 2.0.73 (2026-12-04)

entity: list the trash, retry unconditional writes on a revision conflict, requireRevision

## 2.0.72 (2026-12-03)

DELETE compares ?revision; ref routes secured only when served; no-op update writes nothing; eager hint

## 2.0.71 (2026-12-03)

Raise peer floors to the versions the packages import from

## 2.0.70 (2026-12-03)

List views: @EntityView, settings and hub layers, Prefer: view= on list and filter
