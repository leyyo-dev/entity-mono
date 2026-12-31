# Use cases

The reasons behind the features of leyyo/entity-mono, written down so the examples, the tutorials
and the getting-started guide (Phase 6 of `todo.md` in leyyo/common-mono) can tell the story behind
each API. One section per feature: the situation a team meets, what a NestJS team does about it
today, what Leyyo offers, and what it brings. The design behind each one is in `design.md` and
`search.md`; the section numbers below point there.

## One definition drives every shape: view, lookup, ref (2026-11-01)

**Situation.** A record leaves a service in several shapes: the full record for a detail page, a
small `{ id, name }` item for combo boxes and auto-suggest, and a copy embedded in other records.
Teams write `toView`, `toLookup` and `toRef` by hand for every entity, and the copies drift: a
field added to the entity is forgotten in one of them.

**In NestJS.** `class-transformer` with `@Expose({ groups })` and `ClassSerializerInterceptor` hides
or shows fields of one class, which works well for views. A lookup or an embedded copy is a new
shape, so it is a second DTO and a mapping function, written and tested by hand per entity.

**What Leyyo offers.** The field decorators say what belongs where; the repository projects every
shape from the one class (`repo.view`, `repo.views`, `repo.lookup`, `repo.lookups`, `repo.ref`).

```ts
@Entity('velo.catalog.Bike', { isolation: ['tenant'], mode: 'current' })
class Bike {
  @Field('leyyo.core.PlainText')
  @InLookup('name')
  @Filterable()
  @Sortable()
  title!: string;
  @Field('object')
  @Relation(() => Supplier, { inRef: true })
  supplier!: { id: string };
  @Field('object')
  @Enum(BikeStatusItems, { inRef: true })
  status!: { id: string };
}
```

**What it brings.**

- No hand-written mapping code per entity; a new field is placed once.
- A ref holds only ids by construction (`inRef` on `@Relation` or `@Enum`), checked at
  startup with a developer error, so embedded copies never carry stale names.
- `entityMeta.of(cls)` and `entityMeta.ref(cls)` give the same metadata to every other layer
  (HTTP, GraphQL, search, indexes, the build manifest).

**entity-u39**

## A lookup looks the same for every entity (2026-11-01, built 2026-11-08)

**Situation.** Every list on screen needs a short label for related records: a combo box, a chip,
an auto-suggest. When each entity answers its own shape (`label`, `title`, `displayName`), the
front end writes a mapper per entity and a generic combo is impossible.

**In NestJS.** Nothing fixes such a shape; each team defines its own "lookup" DTO and route per
entity.

**What Leyyo offers.** A lookup has fixed keys, `id`, `name` and the optional `icon`, `color`,
`bgColor`, `url`, all strings, and every entity serves the same lookup routes
(`GET /bikes/lookups?query=`, `POST /bikes/lookups` with ids, `GET /bikes/lookups/:id`).

```ts
@Entity('velo.Status', { lookup: { color: (d) => (d.isActive ? '#2e7d32' : '#c62828') } })
class Status {
  @Field('unknown')
  @I18n()
  @InLookup('name')
  title!: Record<string, string>;
  @Field('leyyo.core.PlainText | undefined')
  @InLookup('icon')
  icon?: string;
}
```

**What it brings.**

- One combo component and one lookup pool in the front end serve every entity.
- `I18n` names come out in the caller's language; enum values get their label as the name.
- A missing related record still shows: `{ id: '55', name: '?55' }` instead of a failed page.

**entity-u40**

## Relations embedded as refs: reads without joins (2026-11-01)

**Situation.** Lists filter and group by related data: bikes by the country of their supplier,
sales by brand. With foreign keys only, every such list is a join, and on a document store
(Couchbase, MongoDB, Firestore, DynamoDB) there is no cheap join at all.

**In NestJS.** The ORMs join well on relational databases (TypeORM `relations`, Prisma `include`,
MikroORM populate) and that is the right tool there. On document stores Mongoose has subdocuments
and `populate`, but what is copied into a subdocument, and keeping it current, is the team's job.

**What Leyyo offers.** A relation is always an object and its ref is embedded in the owner:
`supplier: { id, city: { id, country: { id } } }`. Filters and indexes use the paths
(`supplier.city.country.id`) directly; views fill the names in when read (section 4, 5.1.1).

**What it brings.**

- Filters and groupings over related data run in one query on any document or JSON store.
- Starting with `{ id }` keeps data future-proof: a ref can grow nested ids without breaking
  readers.
- Cycles are cut by definition (`cycleDepth`), so the shape is fixed and indexable.

**entity-u41**

## Historical or current, per edge, kept up to date by resumable jobs (2026-11-01, built 2026-11-02)

**Situation.** Some embedded data must follow its source (a bike follows the current group of
its brand), some must not (a sale keeps the bike group of the day it was sold). When a source
changes, millions of owners may need an update, and a crash halfway must not leave a mess.

**In NestJS.** A relational ORM avoids the copy by joining, so "current" is free there and
"historical" means copying columns by hand. On a document store, keeping copies in sync is a
hand-written job: a Mongoose post-save hook or a queue consumer that pages through owners with an
offset and a checkpoint.

**What Leyyo offers.** Each edge says `mode: 'historical'` or `'current'`. A change of a source's
ref writes `{entity}.ref-changed` to the outbox; `EntityWorker` updates the owners in
batches selected by a condition the batch makes false, so every batch is idempotent.

```ts
@Relation(() => Bike, { mode: 'historical', onDelete: 'keep' })
bike!: { id: string };
@Relation(() => Brand, { mode: 'current' })
brand!: { id: string };
```

**What it brings.**

- 5 million owners are 5,000 batches of the same cost: no checkpoint, no offset paging, and a
  redelivered event continues where it stopped.
- The worker reads the source's current state, never the event's copy, so an old event never
  writes an old value.
- `updatedAt` and `updatedBy` stay (no user changed the owner); `_revision` rises, so caches and
  optimistic locks see the change.

**Why it is shaped this way.** The mode belongs to the owner, not the source: one source is
historical for a sale and current for a bike. Batches are limited per second and in flight, so
a large fan-out is slow, never heavy.

**entity-u42**

## What a deleted source does: keep, mark, cascade (2026-11-01, built 2026-11-02)

**Situation.** A bike is deleted. The sales that sold it must keep it, the carts that hold it
should show "no longer sold", and its images should go with it. One global rule cannot say all
three.

**In NestJS.** The ORMs give `onDelete: 'CASCADE'` and `SET NULL` on foreign keys (TypeORM, Prisma,
MikroORM), done by the database, which is simpler and better for relational data. On document
stores, and for a soft delete, nothing marks or cascades; it is written by hand.

**What Leyyo offers.** `onDelete` sits on the edge: `keep` (default, nothing is written), `mark`
(the owner's ref gets the source's trash id, `brand: { id: 'b1', _trashId: 't-42' }`),
`cascade` (owners are marked deleted with the same trash id, and removed with it) or `restrict`
(the delete is refused with `RecordInUseError`, 409, while a live owner names the source). `entityMeta.graph()` builds the
dependency graph that every cross-entity feature reads.

**What it brings.**

- One delete is named once: the record, its cascaded owners and the marks carry one trash id.
- Lists can filter or show "brand deleted" (`brand._trashId`) without reading the brand.
- Misuse fails at definition: `mark` on a historical edge, `cascade` on a many relation, or a
  cascade into an entity without a trash are developer errors.

**Why it is shaped this way.** `keep` is the default, since a gone record is named as gone and most
relations need no more. `restrict` is a check and no foreign key: the README of `@leyyo/entity` says
what it holds on each store. `detach` is left out: it loses data for good.

**entity-u43**

## Related values going in and out (2026-11-08)

**Situation.** Clients send relations in every form: an id, an object with a stale name, a code
such as `TR` instead of an id, a list with repeats. Going out, one missing related record should
not fail a whole list page.

**In NestJS.** Validation pipes check the shape of a DTO; looking up a code, dropping a stale name,
and turning a missing relation into a readable placeholder are written per route.

**What Leyyo offers.** Going in, only the first level's `id` is read, a value that has not the
form of the target's ids is read as a code through `@Unique({ isCode: true })`, repeated ids are
dropped, and a missing record fails the write with `RelationNotFoundError`. Going out never fails
because of a relation: a missing one is named `?{id}`, the same whether it never existed, was
deleted or cannot be read, so the answer gives nothing away about other records.

```ts
@Field('leyyo.core.PlainText')
@Unique({ isCode: true })
code!: string;
// a client may now send { country: { id: 'TR' } } for a country with a UUID id
```

**What it brings.**

- Imports and integrations send readable codes; what is stored is always the id.
- A code that looks like an id is refused at create (`InvalidCodeError`), so the two never clash.
- A down service or a deleted record shows as `?55` instead of an error page.

**entity-u44**

## One read per target entity: batches, request memo, lookup caches (2026-11-08)

**Situation.** A page of 100 bikes with a supplier, a city and a country each is the classic
N+1: hundreds of reads for names. GraphQL makes it worse.

**In NestJS.** `dataloader` per request, wired by hand per relation, or MikroORM's identity map
and batched populate, which is more advanced for relational data (a full unit of work). A shared
cache of names across pods is written by hand.

**What Leyyo offers.** The relation map of an entity collects the ids per target over every
record and field and reads each target once, all targets at the same time. Reads of one tick are
joined into one `getMany`; what a call read stays in its context (`asl.memo`); lookups stay in a
local lookup cache (5 minutes) and, opt-in, in a shared lookup cache on `@leyyo/cache`
(`RelationSettings.sharedLookupCache`), cleared by `{entity}.lookup-changed` events.

**What it brings.**

- No dataloader wiring: `repo.views(docs)` and search documents batch by themselves.
- A renamed brand reaches every pod and every service that holds its lookup, through one topic per
  entity.
- A write retires the shared key (`retire`), so a read that started before the write cannot put
  the old lookup back.

**entity-u45**

## Entities of another service as relation targets (2026-11-08)

**Situation.** An order service stores bikes of a catalog service. It needs to check the
bike exists, embed its ref, and show its name, without copying the catalog's code or
database.

**In NestJS.** An HTTP client per service, hand-written lookups, and a cache of names with its own
invalidation; nothing ties it to the relation on the entity.

**What Leyyo offers.** Every entity FQN has a lookup source: the local repository, or the remote of
another service, registered once. The remote is the same `EntityApi` contract the other service
serves, so `lookupsOf`, `refsOf` and `refsByCode` answer the same shapes as a local
repository.

```ts
@Remote({ baseUrl: () => config.get(ShopConfig).url })
export class BikeRemote extends BikeApi {}

lookupSources.remote(Bike, inject(BikeRemote));
```

**What it brings.**

- A relation to a remote entity works like a local one, going in and going out.
- The remote's lookups go through the same local and shared lookup caches, cleared by its lookup events.
- The ref routes take a machine token only, so users never read refs directly.

**entity-u46**

## Polymorphic relations (2026-11-08)

**Situation.** A notification, a comment or an audit entry points to "any record": an order, an
invoice, a customer.

**In NestJS.** TypeORM and Prisma have no first-class polymorphic relation; teams store
`entityType` and `entityId` columns and resolve them by hand.

**What Leyyo offers.** `@Polymorphic()` stores `{ entity, id }` (the FQN and the id), checks that
the record exists going in, fills its lookup going out, and filters by `about.entity` and `about.id`.

```ts
@Field('object')
@Polymorphic()
@Filterable()
about!: { entity: string; id: string };
```

**What it brings.**

- One field instead of two loose columns and a resolver.
- The same rules as other relations: id or code going in, `?{id}` going out.

**entity-u47**

## Multi-tenancy that fails closed (2026-11-01)

**Situation.** A shared collection holds the data of every tenant. One forgotten `where tenantId`
in one query leaks a customer's data to another.

**In NestJS.** MikroORM global filters, Prisma client extensions, or row-level security in
PostgreSQL. They work, but they are set up per project, a missing tenant value often means "no
filter", and cache keys and unique checks are not covered.

**What Leyyo offers.** The entity declares its isolation; values come from the call's context,
never from parameters; a missing value fails the call with `IsolationMissingError`.

```ts
@Entity('velo.catalog.Bike', { isolation: ['tenant'] })
class Bike {
  /* ... */
}

entityContext.use({ isolation: { tenant: () => caller.tenantId } });
```

**What it brings.**

- Every read, query, unique lookup, aggregation, cache key and key document carries the isolation;
  no query runs without it.
- Ids are unique within an isolation (`t1::101`), so tenants can never meet by id.
- An isolated entity may embed a global one (a country), never another isolation's record; checked
  at definition.
- A value with `::`, the mark that joins the parts of a key, is no isolation (2026-11-18): two
  tenants never meet in one key.
- Crossing the isolation is explicit: `repo.across()`, permission-checked and logged (below).

**entity-u48**

## Keys that start with the isolation, for Cosmos DB partitions (2026-11-13, todo [6])

**Situation.** Cosmos DB keeps a transaction inside one logical partition. A repository writes a
record with its unique keys and its outbox event in one transaction, so they must share a
partition, and a large tenant needs a partition of its own.

**In NestJS.** The Azure SDK leaves the partition key to the developer, per container and per
write.

**What Leyyo offers.** With `.isolationKeys(true)` on the store setup every key a repository
writes starts with the isolation (`t1::101`, `t1::unique::code::foo`, `t1::counter`), and
`cosmosRecordPartitions.partitioner` of `@leyyo/record-cosmos` takes the first segment as the
partition. Built offline; it has not been run on a Cosmos DB account yet (todo [6]).

**What it brings.**

- Each tenant gets its own logical partition, and a record's transaction stays inside it.
- Off by default, so existing stores keep their keys.

**entity-u49**

## Soft delete with a short purge; the trash is the product's (2026-11-01, changed 2026-12-23)

**Situation.** A delete must take a record out of every read at once, free its unique values and
clear its caches, and the marked records must go away by themselves. Some products also want an
"undo delete" or a trash screen; most do not, and those that do want it their own way (who may
restore, for how long, with which approvals).

**In NestJS.** TypeORM's `@DeleteDateColumn` with `softRemove` and `restore`, Prisma extensions,
or a Mongoose plugin. They mark records with a date; unique indexes, caches and what removes old
rows for good are left to the team.

**What Leyyo offers.** `repo.trash(id)` marks the record deleted (`_trashId`, the id of that
delete, shared by its cascaded owners) and returns the id. `repo.purgeTrash()` removes the marked
records from their store after a short wait, `TrashSettings.retentionMs` (5 minutes, or
`trashRetentionMs` of the entity), in rounds of `TrashSettings.intervalMs` (a minute) of
`EntityWorker` or `EntityTrash`. Keeping deleted records, listing them and restoring them is not
in the entity layer (until 2026-12-23 `recover`, `listTrash` and their routes were): a product
that wants it reads `record-trashed` and `record-removed`, which carry the values of
the record for a reader that declared `hasValues`, keeps them where it likes and restores a
record by writing it again.

```ts
const trashId = await orders.trash(orderId); // the order and its lines (onDelete: 'cascade')
// a product that keeps what was deleted:
entities.hook({ lifecycle: { events: ['record-trashed', 'record-removed'], hasValues: true } });
```

**What it brings.**

- Every read excludes marked records natively (`_trashId` missing), next to the isolation.
- Trashing clears the cache keys, links and unique keys; a marked record never blocks a new one.
- The store holds deleted data for minutes, not for a month, and no application pays for a trash
  it does not have: no trash record per delete, no trash collection, no trash routes.
- A purge that comes before the worker handled the delete breaks nothing: the owners are still
  marked or cascaded, then removed.

**Why it is shaped this way.** The rule that a system with another side outside leyyo belongs to
the product: marking and purging are the store's upkeep, a trash is a feature with its own rules.
The wait is a setting, so a product may still let the marked records sit in the store.

**entity-u50** entity-t637, entity-t638, entity-t1052, entity-t1053, entity-t1054, entity-t1055, entity-t1056, entity-t1057

## Unique fields on every store (2026-11-01, unique indexes 2026-11-12)

**Situation.** Codes, emails and order numbers must be unique within a tenant. Couchbase, Firestore,
DynamoDB, Cosmos DB and SQL Server's JSON columns have no unique index for such a field.

**In NestJS.** The ORMs declare unique columns (`@Column({ unique: true })`, `@@unique`) and the
database enforces them, which is the best way where it exists. On a store without unique indexes
the team writes a check-then-insert, which races. A form that must say "this e-mail is taken"
under its field gets an async class-validator constraint that queries the repository before the
handler (an `@Injectable()` constraint and `useContainer(...)`, nest#528): it still races, costs a
query per validation and tells strangers which addresses have accounts.

**What Leyyo offers.** `@Unique()` or `@Unique({ with: [...] })` on a field. Where the store has
unique indexes, they enforce it (`ux_<collection>_<fields>`, partial on live records); elsewhere
each value gets a key document written in the record's transaction. Either way a conflict is
`UniqueConflictError` with the field in its params.

```ts
@Field('leyyo.core.PlainText')
@Unique()
code!: string;

const bike = await bikes.findBy('code', 'foo'); // undefined when missing
```

**What it brings.**

- The same guarantee and the same error on ten stores.
- The write is the check: `UniqueConflictError` (409) names the entity and the field, never the
  value, and a front end shows it under that field; no async validator (rule-mono's
  `CONTRIBUTING.md`, "Field rules are synchronous and pure").
- `getBy` / `findBy` with a typed field name instead of generated `getByCode` methods.
- A trashed record frees its value.

**entity-u51**

## System fields, optimistic lock and fields a write may not change (2026-11-01, 2026-11-10)

**Situation.** `createdBy` must say who wrote, a stale form must not overwrite a newer record, and
an order number or an owner must not be changed by a normal update.

**In NestJS.** TypeORM's `@CreateDateColumn`, `@UpdateDateColumn` and `@VersionColumn` cover dates
and versions; who wrote comes from a subscriber that reads the request by hand (often through
`nestjs-cls`). Read-only fields are left out of the update DTO, which a job writing directly to the
repository bypasses.

**What Leyyo offers.** The repository writes `createdAt`, `updatedAt`, `createdBy`, `updatedBy`
(`{ user, client, actor, kind, source }` from the token's `sub`, `azp` and `act` and the call's
kind and source, each part left out when empty) and `_revision`. A write with
another `revision` fails with `RevisionConflictError`; a changed system field or `@Immutable`
field fails with `FieldNotWritableError`, unless the caller has `set-immutable`.

```ts
@Field('leyyo.core.PlainText')
@Immutable()
number!: string;

await orders.update(id, { note: 'gift' }, { revision: 3 });
```

**What it brings.**

- Audit fields that are always right, also for service accounts and delegated calls (`actor`).
- The rule holds in the repository, so jobs and consumers follow it too, not only HTTP.
- Record markers of `@leyyo/security` (`@Owner`, `@Parent`, ...) need their own permission,
  `set-marker`, so correcting a code never lets someone take a record over.
- A record written by a task of `leyyo run` (an import, a fix) names the task:
  `{ kind: 'task', source: 'fleet.import-bikes' }`.

**entity-u52** entity-t636

## Validation inside the repository (2026-11-12)

**Situation.** HTTP bodies are validated, but a cron job, a queue consumer or a migration script
writes through the repository directly and stores whatever it was given.

**In NestJS.** `ValidationPipe` with `class-validator` runs at the controller only. Mongoose
validators run on save, the other ORMs do not validate.

**What Leyyo offers.** Every insert and update runs the given values through the same input
pipeline as the HTTP layer (`parseInput` of `@leyyo/core`: types, casts, pipes, validators) and
fails with `ValidationError` (422) with the path of each value.

**What it brings.**

- One set of rules on the `@Field`s, applied on every write path.
- Jobs and consumers cannot store data an HTTP call could not.

**entity-u53**

## Derived fields, date parts and exchange amounts (2026-11-06)

**Situation.** Reports group sales by month and quarter and sum them in another currency. Done at
query time, that means date functions per store and exchange rates joined into every report.

**In NestJS.** Mongoose virtuals compute values when read, not stored; TypeORM has computed
columns per database. Date breakdowns and multi-currency amounts are written by hand.

**What Leyyo offers.** `@Derived` computes a stored field from others (`when: 'insert'`, `always`,
`if-empty`); `@DateParts()` stores `year`, `quarter`, `month`, ISO `week`, `dayOfWeek`, ... next to
a date; `@Exchange` stores an amount in every currency of the application at the rates of its day.

```ts
@Field('leyyo.core.PlainText')
@DateParts()
@Filterable()
saleDate!: string;
@Field('object')
@Exchange({ at: 'saleDate' })
@Filterable()
total!: MoneyDimension;
// stored: total.values = { try: 3450, usd: 100, eur: 86.25, inr: 8625 }
```

**What it brings.**

- Lists and reports filter and group by `saleDateParts.month` and sum `total.values.eur` on any
  store, without date functions or rate tables.
- Amounts stay historical: later rates do not change a past sale.
- A new currency is filled into stored records by the worker (`entity.exchange-outdated`).

**entity-u54**

## Translated record fields and texts by FQN (2026-11-01, 2026-11-10)

**Situation.** A bike's name exists in several languages; labels of fields, actions and enum
values must be translated too, and a list should answer in the caller's language.

**In NestJS.** `nestjs-i18n` translates keys (with typed keys, which Leyyo lacks); translated
record fields are a JSON column flattened by hand in every serializer.

**What Leyyo offers.** `@I18n()` fields hold `{ en, tr, ... }` and come out flat in the caller's
language in views and lookups; labels live in `assets/i18n/{language}.json` under the entity's FQN
(`meta`, `property`, `actions`, with `#hint`-style variations), read through `@leyyo/common-i18n`.

**What it brings.**

- One rule for every entity, with regional fallback (`tr-TR` to `tr`).
- `entityMeta.texts(Bike)` gives the labels for forms and documentation.
- With `TextSettings.shouldTakeResourceTexts`, texts translated on the text server flow back into
  the records.

**entity-u55**

## Lazy schema upgrades, then in the background (2026-11-06)

**Situation.** The shape of a stored document changes (`brandId` becomes `brand: { id }`). A
document store has no `ALTER TABLE`; a migration script over millions of records blocks a deploy,
and during a rolling deploy old and new pods read the same data.

**In NestJS.** Prisma Migrate, TypeORM and MikroORM migrations manage DDL for relational
databases, and they are mature; Leyyo does not replace them. For document data, Mongoose has no
versioning: teams use `migrate-mongo` scripts or upgrade by hand in code.

**What Leyyo offers.** The entity has a `schema` number and an `upgrades` step per version. Reads
upgrade old documents step by step; after a deploy the worker upgrades the stored records in
idempotent batches (`entity.schema-outdated`).

```ts
@Entity('velo.catalog.Bike', {
  schema: 3,
  upgrades: {
    2: (d) => { d.brand = { id: d.brandId }; delete d.brandId; },
    3: (d) => { d.status = { id: d.status }; },
  },
})
```

**What it brings.**

- No migration step blocks the deploy; the service reads every version at once.
- Stored records catch up by themselves, so queries and indexes see the new shape.
- Code never writes a version higher than its own, so an old pod cannot turn data back.
- Ready steps such as `sysUserUpgrade()` ship with the library.

**entity-u56**

## An index plan from the entity (2026-11-12)

**Situation.** Every filterable field, every isolation path and every unique field needs an
index, and indexes created on connect slow every start and race between pods.

**In NestJS.** Prisma Migrate and TypeORM migrations generate indexes from the schema for
relational databases, together with the whole DDL. For Couchbase or Firestore there is no
generator.

**What Leyyo offers.** `entitySchema` plans the indexes of every repository (isolation first,
partial on live records, unique indexes, list indexes) and `leyyo run entity.schema` applies them
as a deploy step, with `--dry-run`.

**What it brings.**

- Indexes follow the entity; a new filterable field gets its index at the next run.
- Stable names (`ix_products_brand_id`), cut with a hash past PostgreSQL's 63 characters.
- On DynamoDB, where a new index waits a minute for the other writers, the waits overlap: ten new
  indexes take about as long as one, and a failed one is named while the others are made.
- Packages add their own paths (`entitySchema.useListPaths`), as `@leyyo/security-entity` does for
  the record ACL.
- A record store a later hook of the start attaches still gets its schema where the start makes
  it (a late pass at `ready` and `verify`); one attached while the application runs is warned of
  at its first use, with the call that makes its schema (`leyyo.entity.schema.late.source`,
  2026-12-23).

**entity-u57** entity-t1087, entity-t1095, entity-t1096

## A transactional outbox (2026-11-02, claims 2026-11-15)

**Situation.** "Save the record, then publish an event" loses events when the process dies between
the two, and publishes events for writes that rolled back.

**In NestJS.** There is no official outbox; `@nestjs/microservices` and `@nestjs/cqrs` publish
directly. A few small community libraries exist; most teams write a table, a poller and a
publisher by hand, or run Debezium as infrastructure.

**What Leyyo offers.** Entity events are written to the `leyyo_broker_outbox` collection in the record's
transaction; the relay of the outbox publishes them in order and deletes them. Every pod may run a relay:
claims under CAS keep one sender per event and the order per record.

```ts
EntityOutbox.create().configure({ broker: 'main' }).attach(); // its relay runs with the lifecycle
```

**What it brings.**

- No write without its event and no event without its write.
- The events of one record stay in order, across relays and after failures.
- A failing event retries with backoff and is parked after `OutboxSettings.maxAttempts` (10),
  without blocking other records.
- Without a broker the relay hands events to handlers in the process
  (`EntityOutbox.create().configure({ handlers: [...] }).attach()`), each with the id of the
  event (`meta.eventId`, the `event-id` header of the broker path), so a handler that keeps
  events drops a second copy by it and still tells a record created again under its id from the
  one before (2026-12-23, entity-1014, entity-t1015).
- A write leaves its lifecycle event only when something reads it (2026-12-23, below); a write
  that leaves no event is no transaction.

**entity-u58** entity-t209, entity-t211, entity-t213, entity-t217, entity-t223, entity-t1015

**entity-e520** entity-t210, entity-t212, entity-t218, entity-t220, entity-t221, entity-t224, entity-t225, entity-t182

**entity-d521** (the relay is tested in leyyo/outbox-mono since it moved there)

## Events of the caller in the record's transaction (2026-11-18)

**Situation.** A process keeps its state in a record (the run of a saga of leyyo/flow-mono) and
tells others when it ends. The end must be told exactly when the record says so: an event without
the state change, or a state change without its event, leaves the other services wrong.

**In NestJS.** No help: the team writes the row and the event table in one transaction by hand, or
publishes after the commit and loses events when the process dies in between.

**What Leyyo offers.** `insert` and `update` take `events`: the caller's own topics and data,
written to the outbox in the write's transaction and keyed by the record's URN, so the relay
publishes them in order with the record's own events.

```ts
await runs.update(
  run.id,
  { status: 'completed' },
  {
    revision: run._revision,
    events: [{ topic: 'velo.sales.place-order.completed', data: { id: run.id } }],
  },
);
```

**What it brings.**

- No state change without its event and no event without its state change; a write refused by
  its revision writes none of its events.
- The same relay, retries, parking and order as the record events.
- A topic a broker would refuse fails the write at once (`leyyo.entity.invalid-event-topic`),
  never later in the relay.
- An application that sends such events without the relay attached is told so at the first call,
  not by a "table does not exist" of its SQL database: `leyyo.entity.outbox.no-collection` names
  the event, the store and the missing relay, and says what to attach (2026-12-23).

**entity-u59** entity-t228 entity-t1080 entity-t1081 entity-t1086

**entity-e522** entity-t229, entity-t231

**entity-d523** entity-t230

## Encrypted fields with keys that rotate (2026-11-18)

**Situation.** A customer's IBAN or a card's number must not be readable by whoever gets a copy of
the database, a backup or the cache, and one tenant's value must never be readable in another
tenant's record, while the application reads and writes it as a plain field.

**In NestJS.** No help: a team adds TypeORM column transformers or Mongoose getters with a key from
an environment variable, one key forever, the same ciphertext movable between rows and tenants, and
the cache (often Redis) holding the clear value.

**What Leyyo offers.** `@Encrypted()` on the field. The repository protects the value on every
write with `@leyyo/protect` (the purposes `entity`, `record`, the FQN and the field, plus the tenant), unprotects it on
every read, and caches the stored form. The keys come from the key ring of leyyo/protect-mono: they
rotate every 90 days, old values keep reading, and the ring itself is wrapped by a master key from
the secrets of the deployment.

```ts
@Entity('velo.billing.Customer', { isolation: ['tenant'] })
class Customer {
  @Field('leyyo.core.PlainText')
  @Filterable()
  name!: string;
  @Field('leyyo.core.PlainText')
  @Encrypted()
  iban!: string;
}
```

**What it brings.**

- The store, its backups and the cache hold AES-256-GCM payloads only; changing one is detected.
- A tenant's payload copied into another tenant's record fails to read.
- Mistakes are found at start: an encrypted field that is also filterable, unique, searched, in the
  lookup or in a ref, and an entity with encrypted fields but no data protection, are developer
  errors.

**entity-u60**

## Workers that are safe to run twice (2026-11-02)

**Situation.** Propagation, cascades, schema upgrades and currency fills all touch many records,
and each may be interrupted or delivered twice.

**In NestJS.** BullMQ (`@nestjs/bullmq`) runs jobs and retries them, which is mature; making each
job idempotent and resumable is the team's design.

**What Leyyo offers.** `EntityWorker` runs every bulk job of the entity layer in one shape:
batches chosen by a condition the batch makes false, each owner patched under its CAS, stale
events detected by reading the store, `BulkStalledError` when only concurrent writes are met.

**What it brings.**

- Crash-safe and redelivery-safe jobs with no checkpoint table.
- Settings (`WorkerSettings.batchSize`, `pauseMs`) are read at every event, so they change while
  running.
- Event handlers read the store past the cache, so a stale cache never leaks into owners or
  search.

**entity-u61** entity-t411, entity-t412, entity-t413, entity-t414

**entity-e524** entity-t416, entity-t418, entity-t420, entity-t421, entity-t159, entity-t163, entity-t177

**entity-d525** entity-t419

## Search fed from the outbox (2026-11-08)

**Situation.** A list needs full-text search. Writing to Elasticsearch next to the database loses
documents on failures, and a renamed brand stays under its old name in every bike.

**In NestJS.** `@nestjs/elasticsearch` gives the client; syncing documents, retries, ordering,
tenants and relation renames are written by hand.

**What Leyyo offers.** `@Search('high' | 'middle')` marks the searched fields; a hook on any
engine of `@leyyo/search` (or a remote search server) receives the documents through the outbox,
awaited and retried by `EntitySearchFeeder`. A list with `query` asks the search side for ids
only, then reads the records with the filters of the request.

```ts
@Field('leyyo.core.PlainText')
@Search('high')
@InLookup('name')
title!: string;

entities.hook(searchIndexHook(engine));
```

**What it brings.**

- Search never loses a document, and an older revision never replaces a newer one.
- A renamed related record reaches the documents of its owners through propagation, for free.
- Every search is limited to the caller's isolation; filters and paging stay in the store.
- The engine is the application's choice (memory, Meilisearch, OpenSearch, Elasticsearch, ...).

**Why it is shaped this way.** Search answers ids, never lists: the store stays the source of
truth for filters, security and paging.

**entity-u62** entity-t367, entity-t371, entity-t380, entity-t164

**entity-e526** entity-t372, entity-t373, entity-t374, entity-t375, entity-t382, entity-t383, entity-t384

**entity-d527** entity-t368, entity-t379

## A ClickHouse replica for reports and BI (2026-11-13)

**Situation.** Analysts want the records in ClickHouse. ClickHouse has no transactions, so it
cannot be the primary store, and dual writes drift.

**In NestJS.** A ClickHouse client and a hand-written sync job, or a Kafka connector run as
infrastructure that knows nothing about trashed records or tenants.

**What Leyyo offers.** `ClickhouseEntityMirror` of `@leyyo/entity-clickhouse` follows the outbox
and copies every live record into a `ReplacingMergeTree` table, removing it when it is trashed or
removed; plain columns for date parts and exchange amounts are added for BI tools.

```ts
const mirror = new ClickhouseEntityMirror({ store: 'analytics' });
await mirror.ensureTables(); // a command step
await mirror.start();
await mirror.copyAll(); // once, for records written before the mirror
```

**What it brings.**

- A replica fed by change data capture from the record's own transaction, not dual writes.
- `doc JSON` gives typed subcolumns per path without DDL per field.
- Columns such as `sale_date_year` and `total_usd` make BI queries plain.

**entity-u63** entity-t429, entity-t430, entity-t431, entity-t432, entity-t426

**entity-e528** entity-t428, entity-t427

**entity-d529** entity-t433, entity-t425

## Cache-aside with negative cache, single flight and a revision guard (2026-11-01, 2026-11-15)

**Situation.** Caching records in Redis brings the hard cases: a missing key hammered again and
again, a hundred requests missing the same key at once, a slow read putting an old record back
after a write, and clears lost while Redis was down.

**In NestJS.** `@nestjs/cache-manager` caches values and its `wrap` joins concurrent loads; TypeORM
has a query cache. Negative caching, stale-write protection, unique-value links and invalidation
on every pod are written by hand.

**What Leyyo offers.** Every repository with a `cache` reads through it: "not found" is cached,
concurrent misses go to the store once per pod, cache writes carry `_revision` and lose to a newer
one, unique values are links to the document, and clears refused during an outage are replayed
when the cache answers again.

```ts
class BikeRepo extends Repo<Bike> {
  constructor() {
    super(Bike, { collection: 'bikes', cache: 'main' });
  }
}
```

**What it brings.**

- No cache code in services; the rules of the organization hold everywhere.
- A read never puts an old record back, and an insert is never hidden by a cached "not found".
- Any cache failure is a miss: Redis down slows the service, never breaks it.
- `repo.clearCache(...)` and the hub's `entity.clear-cache` clear by hand when needed.

**entity-u64**

## Filters from callers, checked; reports in YAML (2026-11-06, 2026-11-14)

**Situation.** A list endpoint takes filters from the browser. Passing field names and operators to
a query unchecked is an injection hole and a denial of service (a regular expression that
backtracks).

**In NestJS.** `nestjs-paginate` whitelists filterable and sortable columns for TypeORM; other
stores and reports are hand-written.

**What Leyyo offers.** `repo.list(request, window)` checks the `FilterRequest` first: only
`@Filterable` and `@Sortable` fields, operators and values by the `@Field` type of the field (the
same operators as `httpListFilter` of `@leyyo/common-http`), bounded counts, regular expressions
only on `@Filterable({ isRegex: true })` and only of a subset every engine matches in linear time
(no groups, one `*` after `^`); the window is corrected,
never refused. `repo.report` groups and sums, from a request or YAML.

```yaml
select:
  - bike.supplier
  - total: sum(quantity)
where:
  - total: { gt: 100 } # names a value: HAVING
orderBy: [-total]
```

**What it brings.**

- One filter contract (`pag`) for every entity and every store, run natively in the database.
- Mistakes are `InvalidFilterError` (422), never a server error: `starts` on a number or a number
  for a text field is refused before it reaches the store.
- The entity path and `httpListFilter` take the same operators on a field.
- Literal and enum fields and the paths of a ref (`brand.country.id`, `makers[].id`) are
  checked by their own types too; a path outside the ref is checked by its values only.
- Reports group by relations and name the groups like views do.

**entity-u65** entity-t533, entity-t534, entity-t535, entity-t635

## Deep pages by page token (2026-12-18, todo entity-36)

**Situation.** An export or an infinite scroll pages through a large table. With `offset`, the store
skips every record before the page, so page 500 costs 500 pages, and counting all matches next to
each page costs more than the page itself. A record written between two pages shifts every offset,
so a record is read twice or missed.

**In NestJS.** Keyset pagination is written by hand per query (TypeORM's `where` with the last
values), or with `typeorm-cursor-pagination` for TypeORM only; Prisma has `cursor` on a unique field.

**What Leyyo offers.** Page tokens as Google's AIP-158 names them (the leyyo rule `pag.7`): every
list that has more records answers an opaque `pagination.nextPageToken`, counted or not;
`?pageToken=<nextPageToken>` reads the next page by keyset over the sort, with the id as the
tie-breaker, mixed directions included, on every store of the entity layer, and `?count=false`
leaves the count out of any list and of a report. The GraphQL lists of `EntityResolver` take the
same `pageToken` and `count` arguments (entity-943). The token is checked against the sort, the
filters and the search of the call and never pages by a field the caller may not see.

**What it brings.**

- Every page costs the same, however deep; no count on the way.
- A loop over a list that changes passes nothing: a record that leaves the pages already read
  moves no later one, as an offset would. The repository's own jobs page this way (`reindex`,
  `encryptStored`, `updateMany`, the move of a record ACL, the copy into ClickHouse; entity-t1027,
  entity-t1028, entity-t1030, entity-t1031), and across isolations the token names one record
  also when ids repeat in each isolation (entity-t1029).
- A record written between two pages does not shift the pages after it.
- A client starts with a counted first page and goes on with tokens.
- Mistakes are `InvalidPageTokenError` (400): a damaged token, another sort, other filters or
  another search, a token with an offset.

**entity-u938** entity-t928, entity-t929, entity-t930, entity-t931, entity-t932, entity-t933,
entity-t934, entity-t935, entity-t936, entity-t937, entity-t939, entity-t940, entity-t941,
entity-t942, entity-t944, entity-t945, entity-t946, entity-t947

## Standard HTTP routes and GraphQL fields from the entity (2026-11-12)

**Situation.** Every entity needs the same dozen routes: list, filter, one, create, replace,
patch, remove, clone, lookups, refs. Each service writes them again, with small differences.

**In NestJS.** `@nestjsx/crud` did this for TypeORM and is no longer maintained; `nestjs-query`
covers GraphQL and REST with its own model.

**What Leyyo offers.** `EntityApi(Bike)` is an `@HttpApi` contract with the standard routes;
`EntityController` serves it; the same contract is the `@Remote` client of other services.
`EntityResolver(Bike)` gives the GraphQL fields.

```ts
@HttpApi('/bikes')
export class BikeApi extends EntityApi(Bike) {}

@Controller()
export class BikeController extends EntityController(BikeApi, Bike) {}
```

**What it brings.**

- One contract for server, client and API document; routes subsets with `{ routes }` or
  `{ except }`.
- Bodies are checked against the entity's `@Field`s before the repository sees them.
- The ref routes take machine tokens only.

**entity-u66**

**entity-e603** entity-t600, entity-t601, entity-t602 — The view and the inputs are named after the entity in the documents (`velo.orders.OrderView`, `velo.orders.OrderCreate`); the inputs shared by every entity are one type (`leyyo.entity.http.IdsDto`)

## Lookups in GraphQL: one `Lookup` interface, a lookup type per entity (2026-11-19, todo [34])

**Situation.** A bike list in the web shop shows the brand and the model of every bike, and the
brand's name inside the model too. Over GraphQL the relation was `brand: JSON`: the front end got
the filled lookup but no type for it, so its codegen typed it `any`, and a combo of brands had no
query for the lookups of the ids it holds.

**In NestJS.** `@nestjs/graphql` resolves `brand` with a `@ResolveField` and a DataLoader that each
team writes, and declares a `BrandSummary` object type by hand; a shared summary shape across
entities is an interface each type has to repeat.

**What Leyyo offers.** `EntityResolver(Bike)` types every relation as the lookup the views fill it
with: `brand: BrandLookup`, `model: BikeModelLookup` with its own `brand: BrandLookup`, a relation of
many `[BikeModelLookup!]`. Every lookup type implements `interface Lookup { id name }`, and the
lookup type of an entity with a display key (a logo, a status color) also
`interface DisplayLookup { id name icon color bgColor url }` (2026-11-30), so one front-end
component and one fragment render any of them. The lookup queries follow
the REST routes: `bikeLookups(query)`, `bikeLookupsOf(ids)` (at most 1000, in the order of the ids,
records that are gone left out) and `bikeLookup(id)`.

```graphql
fragment short on Lookup {
  id
  name
  ... on DisplayLookup {
    icon
    color
  }
}

{
  bikes(limit: 20) {
    items {
      frameNumber
      brand {
        ...short
      }
      model {
        ...short
        brand {
          ...short
        }
      }
    }
  }
}
```

**What it brings.**

- No extra read: the lookups come from the views, one read per target entity for the whole page
  through the lookup cache or the remote's `lookupsOf`, never one per bike (20 bikes of 3 brands: the
  page, one read of the models, one `lookupsOf` call for the brands).
- Codegen sees `BrandLookup`, `Lookup` and `DisplayLookup`; `EntityResolver(Bike, { records: ['brand'] })`
  adds `brandRecord`, which loads the full brand when a screen needs it.
- Refs stay inside the services: GraphQL shows only lookups.

**entity-u67**

## Record rules as query conditions (2026-11-15, moved here 2026-11-16)

**Situation.** "A user sees only the vouchers of their branch." Filtering after the query breaks
paging (`total` is wrong, a page has 3 items instead of 20) and leaks counts.

**In NestJS.** CASL's `accessibleBy` turns rules into conditions for Mongoose and Prisma, which is
close; other stores and the write side are by hand.

**What Leyyo offers.** `@leyyo/security-entity` installs the record rules of `@leyyo/security` as
the query filter of every repository: `@AuthorizeQuery('see')` filters lists in their query,
`@AuthorizeRecord('update')` hides other records from writes, and an insert or update that would
place a record outside the caller's reach is `RecordOutOfReachError` (403).

```ts
securityEntity.install();

@Get('/vouchers')
@AuthorizeQuery('see')
list(): Promise<ListResponse<Voucher>> {
  return this.vouchers.list();
}
```

**What it brings.**

- Paging stays correct, because the condition is part of the query.
- A hidden record is a 404, indistinguishable from a missing one.
- A route with a rule but no installed filter fails at start, never silently.

**entity-u68**

## Ten stores behind one entity layer, with a shared suite (2026-11-07)

**Situation.** A team starts on MongoDB, a customer demands PostgreSQL, another runs Couchbase.
Moving the entity layer means rewriting repositories and finding new bugs.

**In NestJS.** Each ORM supports its own set: TypeORM and Prisma cover relational databases and
MongoDB, Mongoose MongoDB only; MikroORM is the closest to one model over several. Couchbase,
Firestore, DynamoDB and Cosmos DB need their own code.

**What Leyyo offers.** `@leyyo/entity` depends on no database: it runs on the record stores of
`@leyyo/record`, with drivers for Couchbase, MongoDB, Firestore, DynamoDB and Cosmos DB (on
`@leyyo/document`), PostgreSQL, MySQL, SQL Server and Oracle (a JSON table per collection on
`@leyyo/sql`), and ClickHouse as a replica. Every driver passes `recordStoreSuite` and
`recordStoreUniqueSuite` of `@leyyo/record-testing`, which also run on `MemoryRecordStore`.

```ts
CouchbaseRecordStore.create().store('main').attach(); // the record store `main`
// tests: await MemoryRecordStore.create().attach().connect();
```

**What it brings.**

- Isolation, trash, unique, cache and filters behave the same on every store.
- Unit tests run on the memory store, with the same semantics.
- Every condition, order and group runs in the database; the scan fallback of Firestore and
  DynamoDB is bounded (`DocumentScanLimitError`).

**entity-u69**

## Loops in the application lifecycle (2026-11-16)

**Situation.** The relay, the worker, the search feeder and the lookup listener must start when the
application is ready and stop in the right order on shutdown, or events are sent to handlers that
already stopped.

**In NestJS.** `OnApplicationBootstrap` and `OnApplicationShutdown` hooks, wired per class.

**What Leyyo offers.** `entityLoops.add(loop)` hands any object with `start()` and `stop()` to
`EntityLoopHost`, which starts them at `@OnReady` in order and stops them at `@OnDrain` in
reverse.

**What it brings.**

- The relay, added last, stops sending before the handlers it feeds stop.
- A failed stop is logged and the others still stop.

**entity-u70** entity-t226, entity-t214

**entity-e530** entity-t227

## Field names checked in the editor (2026-11-18)

**Situation.** An entity's fields are named as strings in many places: `@Unique({ with })`,
`@Derived(…, { from })`, the filters, sorts and `select` of a list, the groups and columns of a
report, `findBy`. A typo, or a filter on a field without `@Filterable`, is found only when the call
runs and fails with `FilterFieldError` or a developer error.

**In NestJS.** TypeORM's `FindOptionsWhere<T>` types the keys of `find`, but string paths
(`order: { 'brand.name': … }` in query builders, `select` lists, index column lists) are plain
strings; nothing checks them before a query runs.

**What Leyyo offers.** `@leyyo/entity` brings its editor features to `@leyyo/cli-ts` through
`"leyyo": { "editor" }`: completions of the entity's field names in those strings (only
filterable fields in a filter, sortable in a sort, unique in `findBy`, and the fields of the target
after `brand.`), warnings on a name that is no field (with the fix "did you mean"), on a filter,
group or sort the field does not allow and on `findBy` of a field that is not unique; completions
and checks of `<entity FQN>:<action>` permissions against the actions of the entity's texts; and a
warning on a validator that refuses every value of its field's type (`@MinLength(3)` on
`@Field('leyyo.core.Integer')`).

```ts
await bikes.list({ where: [{ name: 'modle', op: 'eq', values: ['Trail'] }] });
//                                  ~~~~~~~ velo.catalog.Bike has no field 'modle'; did you mean 'model'?
```

**What it brings.**

- The failures of a wrong name move from a run to the keystroke, in VS Code and IntelliJ alike.
- The rules are those of the repository (`ALWAYS_LISTABLE`, the date parts, `@Unique`), so the
  editor never warns about what runs.

**entity-u71**

## Lifecycle hooks, observers and notifications (hooks built 2026-12-17; notifications planned, todo [23])

**Situation.** Teams want to run code around a record's life (`afterInsert` sends a welcome mail)
and to notify users on the channels they choose.

**In NestJS.** TypeORM subscribers and entity listeners, Mongoose middleware; notifications are
hand-written over a mailer package.

**What Leyyo does.** Hooks `beforeInsert` to `afterRemove` (`RecordHooks`) on the repository (its
protected methods) and in observer classes (`@EntityObserver(Order)`, made by the container, so
they inject services). A `before*` hook runs inside the write and may refuse it or change the
record, which is then checked and stored; the trash and remove ones run in the store's
transaction, and `ctx.alongside` adds work that commits with the write. An `after*` hook runs after
the commit, so it never sees a rolled-back record, and its error is logged without failing the
write. Cascades and the trash purge run the hooks with `ctx.isSystem`; the repository's upkeep
(refs, rollups, schema upgrades) runs none. Notifications like Laravel's `notify()`, built on the
`after*` hooks over the mail, SMS, websocket and inbox channels, are still the plan.

**What it brings.**

- No hook ever acts on a write that rolled back, and a failing after hook never fails a write
  that committed.
- Work that must not be lost goes through the outbox (the lifecycle events, or `ctx.alongside`).

**entity-u72** entity-t899, entity-t900, entity-t901, entity-t902, entity-t903, entity-t904,
entity-t905, entity-t908, entity-t909

## Lifecycle events for a reader the application attaches (2026-11-18, changed 2026-12-23)

**Situation.** Auditors ask who changed the status of a repair ticket, when, and from what; a
history consumer the application attaches is to keep it, and other services want to hear that a
record was created or changed. Most applications have no such reader, and must not pay for one:
no extra document per write, no transaction, no compare, no collection.

**In NestJS.** Community audit packages for TypeORM and Mongoose, or a subscriber written by hand,
which writes its rows outside the transaction of the change or in the same database as the
records.

**What Leyyo offers.** A write leaves a lifecycle event in the outbox, in the transaction of the
write, when something reads it: `{entity}.record-created`, `.record-updated`, `.record-trashed`
and `.record-removed`. leyyo's own readers are derived (a relation that marks
or cascades, a feed, a stored rollup); any other is declared once, where the application is set
up: `entities.hook({ lifecycle: { events, hasValues } }, { models })`. Without a reader a write is
its record alone and the application has no outbox collection (the rule that a feature of an
outside product is without effect until a hook is defined). Each event says which record and revision, when, who
(`[client, user, actor]`) and whether the system wrote it (the workers' jobs, cascades, the trash
purge). `record-updated` names the fields that changed; for a reader that keeps a history
(`hasValues: true`) `record-created` and `record-updated` carry the values of its
fields (all but those with `@IgnoreHistory` and the secrets, see "A secret in a history"), before and after, and `record-trashed` and `record-removed` those the record held; for any other reader no value is copied. A `@Pii` or `@Encrypted` value
goes as a payload of `@leyyo/protect` (the purposes `entity`, `history`, the FQN, the field and the isolation values, a chain),
so only a service with the key ring reads it; with a history reader attached and no data
protection such a field is a developer error at the first use (without such a reader it is none).
Keeping the history is not the entity layer's job: the reader does. A reader attached later gets
the events from then on; the writes made before left none.

```ts
// where the application is set up: the history consumer reads the tickets, with their values
entities.hook({ lifecycle: { hasValues: true } }, { models: [RepairTicket] });

@Entity('velo.workshop.RepairTicket', { isolation: ['branch'] })
class RepairTicket {
  @Field('leyyo.core.PlainText')
  status!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Pii()
  customerEmail?: string;
  @Field('leyyo.core.Integer')
  @IgnoreHistory() // a counter no history needs
  views!: number;
}
// tickets.update(id, { status: 'in-progress' }) leaves on velo.workshop.repair-ticket.record-updated:
// { entity, id, revision: 2, isolation: { branch: 'velo-istanbul' }, at, by: ['velo-web', 'defne-yildirim'],
//   isSystem: false, fields: ['status'], values: { status: { before: 'open', after: 'in-progress' } } }
```

**What it brings.**

- No change without its event and no event without its change: one transaction.
- Every write path, workers and cascades included, marked as system changes.
- Personal values never leave the service in clear.
- One outbox row per event something reads: the cost of a history is paid by the application
  that keeps one, and only for the entities it names. On PostgreSQL a create without a reader is
  1 statement instead of 4, an update 2 instead of 6 (measured 2026-12-23).
- No reader, no trace: no outbox document, no transaction for it, no outbox collection.

**entity-u73** entity-t170, entity-t171, entity-t172, entity-t1033, entity-t1034, entity-t1035,
entity-t1036, entity-t1037, entity-t1038, entity-t1039, entity-t1040, entity-t1041, entity-t1042,
entity-t1043, entity-t1044, entity-t1045, entity-t1046, entity-t1047, entity-t1048, entity-t1049,
entity-t1050

**entity-e531** entity-t173, entity-t174, entity-t175, entity-t177, entity-t178

**entity-d532** entity-t176

## Explicit reads across isolations: `repo.across()` (2026-11-18)

**Situation.** The operations team of the rental fleet looks at the e-bikes of every branch, or
of a few; a support tool reads a customer's rentals wherever they started. The isolation must not
get a hole for it.

**In NestJS.** Turning a global filter off (`filters: { tenant: false }` in MikroORM) where the code
needs it; nothing asks for a permission or logs it.

**What Leyyo offers.** `repo.across(options?)` gives a read-only view over every isolation, or a
given set (`{ isolations: [{ branch: 'velo-istanbul' }, { branch: 'velo-kobenhavn' }] }`): `find`,
`get`, `getMany`, `exists`, `list` and `lookups`. Every call asks `permissionCheck` for
`<entity FQN>:across` with no fallback (a service without a security hook refuses it,
`AcrossDeniedError`) and is logged (`info`) with the caller and what it read. There are no writes.

```ts
const fleet = rentals.across({
  isolations: [{ branch: 'velo-istanbul' }, { branch: 'velo-kobenhavn' }],
});
const low = await fleet.list({ where: [{ name: 'batteryPercent', op: 'lt', values: [20] }] });
```

**What it brings.**

- Crossing the isolation is visible in the code, permission-checked and logged.
- The query filter of the call (the record rules) still applies; only the isolation is crossed.

**entity-u74**

## A job writes a record of a tenant: `entityContext.runIn` (2026-11-26)

**Situation.** A job closes the overdue rentals of each tenant at night, and a timeout of a state
machine moves a record of a tenant days after the call that set it; neither runs in a call that
names the tenant, so the isolation readers find nothing and every write fails closed.

**What Leyyo offers.** `entityContext.runIn({ tenant }, work)`: inside `work` the repositories read,
write and key records in the given isolation, through every await; outside it nothing changes.
`readIn` and `stateIn` read in a given isolation; `runIn` covers the writes too.

**What it brings.**

- Jobs and event handlers write isolated records without a fake call context.
- The isolation stays explicit at the place that knows it, and ends with the work.

**entity-u587** entity-t586

## A trash component (2026-12-19, todo entity-24)

**Situation.** A bike shop removes a few thousand records a day. Each leaves a tombstone in the
search index, so a late document of the record does not bring it back; nothing ever deleted the
tombstones, and after a year the tombstone index was larger than the index of the bikes. The trash
itself was purged by the worker of the relations, so a service with no relations to follow had to
run a worker only for that.

**In NestJS.** Soft delete is a column of the ORM (`@DeleteDateColumn`); what removes old rows for
good, and what cleans a search index after them, is a cron job each project writes.

**What Leyyo offers.** `@leyyo/entity-trash`, a workspace of its own: `EntityTrash` is a loop the
lifecycle starts (`entityLoops.add(new EntityTrash({ tombstones: [search] }))`). Every round it
removes the records marked deleted that waited their time (`repo.purgeTrash()` of every repository) and deletes
the tombstones older than `SearchTombstoneSettings.retentionDays` (7 days), of entities with and
without a trash, through `purgeTombstones` of the hook of `searchIndexHook`.

**What it brings.**

- The tombstone index stays as large as a week of removals, not as the life of the service.
- A tombstone lives by its own age: long enough for an event delivered again, whatever the
  wait of the purge is.
- The trash has a loop of its own; a worker is for the relations.
- `trash.tick(deadline)` does the same at a platform cron, without timers.

**entity-u75** entity-t975, entity-t977, entity-t978, entity-t979, entity-t980

## Two pods never write one record to search at the same moment (2026-12-19, todo entity-24)

**Situation.** Two pods feed the search index. One reads the stored document of a bike for
revision 7 and is paused; the other writes revision 8; the first wakes up and writes revision 7
over it. The bike is found under its old name until its next change.

**In NestJS.** The search write is the application's code; ordering it across pods needs a lock or
the versioning of one engine, written per project.

**What Leyyo offers.** `searchIndexHook(engine, { writeTurn: searchWriteTurn() })`, with
`searchWriteTurn` of `@leyyo/entity-trash/lock`: the read of the stored revision and the write of
a record run under a lock of `@leyyo/lock` per record, on any lock store and any of the search
engines. A write that cannot get its turn in time fails, and its event is tried again.

**What it brings.**

- The same on every search engine: no engine needs conditional writes.
- Opt-in: a service with one feeder pays nothing.
- The base package knows a function, not the lock package.

**entity-u986** entity-t976, entity-t981, entity-t982

## A stored record with its system fields typed: `Stored<T>` (2026-11-26)

**Situation.** The repository writes `createdAt`, `createdBy`, `updatedAt`, `updatedBy` and
`_revision` on every record, but an entity class declares only its own fields, so
`(await bikes.get(id))._revision` was `unknown` and a class had to write
`declare readonly _revision: number` to send the revision back with an edit.

**What Leyyo offers.** `Stored<T>` of `@leyyo/entity-types`, `T` with its system fields typed as
stored (`StoredFields`). The reads and writes of a repository (`find`, `get`, `getMany`, `findBy`,
`getBy`, `list`, `listInternal`, `insert`, `update`, `replace`, `upsert`, `setInternal`, `readIn`
and the reads of `across()`) give it (`StoredRecord`). It is additive: a `Stored<Bike>` is still a
`Bike`, so code that takes a `Bike` compiles as before; a repository without a class (`Repo`,
documents of any shape) gives the system fields as optional, so casts written before
(`doc as { id: string }`) compile too.

**Why.** The repository knows these fields are there; the type should say so, instead of every
entity class repeating it.

**entity-u607** entity-t606

## Field errors of the before hooks in one 422 (2026-11-27)

**Situation.** An order takes a coupon code, and only the coupon service knows whether the code
is valid; a basket checks the stock of each line. The input pipeline checks types and rules that
need nothing but the value; a check that needs a fetch runs in `beforeInsert` / `beforeUpdate`,
and there it could only throw one error: not on a field path (`$.couponCode`) and not together
with the write's other field errors, so a form learned of them one round trip at a time.

**What Leyyo offers.** The hooks get a collector: `issues.add('$.couponCode', new
InvalidCouponError({ code }))`. The repository throws every error as one `ValidationError` (422),
together with the errors of the input pipeline, before the store is touched; the body is the one
of the input pipeline's 422 (one item per error, its `path` in its params). One error class per
kind, with the field in its params. A field the pipeline refused is left out of the record the
hook sees (`issues.has('$.qty')` tells it), so the hook never reads a value of a wrong type. A
hook may still throw to refuse the whole write. It lives in the base repository, so it works on
every store, and the shared store suite checks it on each one.

**What it brings.**

- A form gets every wrong field of a write at once, the fetched checks among them.
- The hook stays the one place of a write's checks, whoever calls the repository (a route, a
  job, an event handler).

**NestJS.** Such checks live in the service by hand and throw one exception; class-validator's
async constraints run per value and need a container for their dependencies (`useContainer`, the
long-standing nest#528), and their errors are not joined with a check written in the service.

**entity-u618** entity-t611, entity-t612, entity-t613, entity-t615, entity-t616

## Time-ordered ids: UUID version 7 (2026-11-27)

**Situation.** Random ids (UUID version 4) land anywhere in a B-tree index, so every insert
splits pages of a clustered primary key (MySQL InnoDB above all) and the records keep no order of
creation.

**What Leyyo offers.** `ids: 'uuid'`, the default, makes a UUID version 7 (RFC 9562, the `v7` of
`@leyyo/util-uuid`): it starts with the time, so new ids go into the index in order and sort
roughly by creation. Records made before keep their version 4 ids; both are UUIDs of the same
form, so reads, lookups, relations and the code check take either.

**entity-u619** entity-t614

## A missing repository fails the start, not the first call (2026-11-27)

**Situation.** Velo's catalog service serves `/bikes` and embeds brands. The file of `BrandRepo`
is never imported (a refactor moved it), so no repository of `Brand` is ever made. The service
starts and reports ready; the first write of a bike with a brand fails with a 500 in production.
The same happens to every route of `/bikes` when the file of `BikeRepo` is the one left out.

**In NestJS.** A provider that is not in a module fails the start with an injection error, but a
repository found at runtime (by entity name, through a registry or `getRepository`) fails only on
the call that asks for it.

**What Leyyo offers.** Two checks in verify hooks (`@OnVerify` of `@leyyo/core`), which run after
every `@OnReady` hook and the loads those defer, before the application reports `running`; a
remote or a repository that the application registers in its own `@OnReady` hook counts, whatever
the order of the hooks. `EntityControllerHost` of `@leyyo/entity-http` checks that the entity of every
`EntityController` has its repository (`leyyo.entity.no-repository`); `EntitySourceHost` of
`@leyyo/entity` checks that every relation target of a repository has a repository or a remote
(`leyyo.entity.no-lookup-source`). Both join the application when the package is imported; the
error's fix names the module to import.

```ts
// src/main.ts
import './catalog/brand.repo'; // without it the start fails with leyyo.entity.no-lookup-source
```

**What it brings.**

- A missing repository shows on the developer's machine and in the deploy's start, never on a
  user's first call.
- The error names the entity, the field and the target, and says how to fix it.
- A check never runs before the registrations it checks: a ready hook listed after it cannot make
  it fail.

**entity-u641** entity-t639, entity-t640, entity-t642, entity-t643

## The outbox relay and the trash purge on a platform cron (2026-11-28)

**Situation.** A service runs on an edge runtime (Cloudflare Workers) or as a Kubernetes CronJob:
nothing runs between two calls, so the relay's loop and the trash purge never come round,
and the outbox fills while the trash is never emptied.

**In NestJS.** `@nestjs/schedule` runs `@Cron` and `@Interval` methods on timers of a long-lived
process; on a cron platform the application writes its own entry point that calls each job by
hand, with no deadline and no shared order.

**What Leyyo offers.** `EntityLoopHost` adds the round `leyyo.entity.loops` to `scheduledRounds`
of `@leyyo/core`; the platform's handler calls `scheduledRounds.run({ at, cron, deadline,
waitUntil })`, and every loop added with `entityLoops.add` is ticked once (`tick` is required on
an `EntityLoop`): `relay.tick(deadline)` drains the outbox batch by batch, `worker.tick(deadline)`
purges the trash at most once per `TrashSettings.intervalMs`. Under `isolateBackgroundWorkHost`
the ticks are the only way the loops run: a started loop runs no round of its own there. The
one-time job of `new EntityWorker({ encryptsStored: true })` runs at the ticks there too, within
the deadline, each tick going on after the last record the one before handled.

```ts
const worker = new EntityWorker();
entityLoops.add(worker);
EntityOutbox.create()
  .configure({ handlers: [worker] })
  .attach(); // without a broker
// in the Workers `scheduled` handler
await scheduledRounds.run({ at: new Date(controller.scheduledTime), cron: controller.cron });
```

**What it brings.**

- One setup for a long-lived pod and a cron platform: a started loop does nothing at a tick, so
  the same code runs both ways without doing the work twice.
- No work starts after the deadline of the invocation; what is left goes at the next tick.
- A failed tick is logged and the other loops still run; the purge keeps its interval even when
  the cron ticks every minute.

**entity-u649** entity-t646, entity-t647

## A client per request is never kept by a record store (2026-11-28)

**Situation.** A SQL database or a document store runs with a client per request
(`connectionScope: 'request'`), because the runtime forbids reusing a socket across requests. An
entity adapter that keeps the driver's client beyond a request (a statement, a transaction's
connection) would use the socket of a finished request and fail at random.

**In NestJS.** TypeORM and Mongoose keep one pool for the process; a client per request is wired
by hand, and nothing tells a repository that the client it holds belongs to a request.

**What Leyyo offers.** `store.connectionScope` tells the scope of the store's connection, and an
adapter lists the scopes it runs on (`connectionScopes`, `process` only today). A connection
whose scope its adapter does not run stops the start with `leyyo.record.store.unsupported-scope`,
which names the store, the adapter, the scope and the scopes it runs on.

**What it brings.**

- The mismatch shows at the start, before the connection is opened, never as a broken socket on
  a user's call.
- An adapter made for a client per request says so in one getter; the others stay safe without a
  change.

**entity-u650** entity-t644

## The kind of a relation, written out and never stored (2026-12-02)

**Situation.** Velo's sales service draws its model for a review: an order has a company, a
company profile belongs to exactly one company, an order has tags. The reviewer asks which side is
"many", and where a company's orders are; the answer is only in the developers' heads, and a
`kind: 'one-to-one'` option written next to the relation would one day disagree with the `@Unique`
that really makes it one.

**In NestJS.** TypeORM asks for the kind as the decorator itself (`@ManyToOne`, `@OneToOne`,
`@OneToMany`, `@ManyToMany`), and the uniqueness of a one-to-one is a separate `@JoinColumn` and
index that may not match it; Mongoose has no kind at all, only `ref`.

**What Leyyo offers.** The kind follows from what is stored: `@Relation(() => Company)` is
`many-to-one`, with `@Unique()` `one-to-one`, with `isMany: true` `many-to-many`. The side that
is not stored is named with `@Inverse(() => Order, 'company') orders` on `Company`, read as
`one-to-many`. The kind is in the definition (`relation.kind`), the graph's edges, the models
announced to the entity hooks and the JSON Schema of the field
(`x-leyyo.relation: { target, kind, role }`), so OpenAPI shows it with no extra work. An inverse
that names a field that is no relation back to its entity stops the start
(`leyyo.entity.invalid-inverse`).

**What it brings.**

- One source for the kind: the option that makes a relation unique is the one that makes it
  one-to-one.
- Documents, diagrams and generated clients see both sides of a relation, the stored and the
  inverse one, without a join table or a second copy of the ref.
- A typo in an inverse shows at the start, not as an empty list in a diagram.

**entity-u667** entity-t659, entity-t660, entity-t661, entity-t662, entity-t666

## A parent owns its children: `role: 'parent'` (2026-12-02)

**Situation.** An order line belongs to its order: when the order goes to the trash its lines go
with it, and a line follows its order's ref. A line's tag is only an association. Both are
`@Relation`s, and the developer spelled `onDelete: 'cascade', mode: 'current'` on every line-like
relation, while a reader of the model could not tell ownership from a peer that happens to
cascade. A folder tree had the same problem with its `parent`.

**In NestJS.** TypeORM's `onDelete: 'CASCADE'` and `cascade: true` are database and save options;
nothing says which side owns the other, and a tree needs `@Tree` with its own tables or columns.

**What Leyyo offers.** `@Relation(() => Order, { role: 'parent' })`, seen from the child, `peer` by
default. A parent defaults `onDelete` to `cascade` and `mode` to `current`; the options given win
(`{ role: 'parent', onDelete: 'keep' }` keeps a line whose order is gone). A parent is single. A
parent relation to the same entity is a tree, with `@Inverse(() => Folder, 'parent') children`
for the other side. The role is in the definition, the graph, the announced models and the JSON
Schema next to the kind.

**What it brings.**

- Ownership is said once, by name; the delete and follow behaviour come with it.
- Documents and diagrams draw a part of a whole apart from an association.
- A tree is a plain relation: trashing a node trashes its subtree, with no tree
  tables.

**entity-u668** entity-t663, entity-t664, entity-t665, entity-t666

## Quantities in every unit of their kind (2026-12-18, todo entity-654)

**Situation.** A shop sells parcels weighed in kilograms and in pounds, fabric by the metre and by
the yard. A list sorted by weight, a filter "under 5 kg" or a report of the total weight needs one
unit, but every record keeps the unit it was entered in.

**In NestJS.** Nothing built in: a service converts by hand before it writes (often into a second
column), or every query converts with a `CASE` per unit; libraries such as `convert-units` only
convert values.

**What Leyyo offers.** `@Units('weight')` on a field of the entity: clients write
`{ unit: { id: 'lb' }, quantity: 1 }`, the repository stores the quantity in every unit of the
kind (`values`), at fixed factors, on every write of the field. The kinds `weight`, `length`,
`volume` and `area` and their units are literals of `@leyyo/entity-types`, shared with front ends;
`unitTable` converts at the same factors.

**What it brings.**

- Lists, filters and reports use one unit (`weight.values.kg`) whatever unit a record was entered in.
- The unit the user entered stays as entered, with its quantity.
- A wrong unit is `InvalidUnitError` (422), never a silent conversion.

**entity-u952** entity-t948, entity-t949, entity-t950, entity-t951

## Entities on SQLite, with no server (2026-12-18, todo entity-551)

**Situation.** A tutorial, a tool or a small service of one process wants entities (refs, trash,
history, unique keys) but no database server: no container to start, no password to set. The
rentals tutorial of the site used plain `@leyyo/sql-sqlite` with migrations for lack of a store.

**In NestJS.** TypeORM or Prisma on SQLite, with an entity class per table and migrations for its
columns; the repository logic (soft delete, revisions, outbox) is the application's own.

**What Leyyo offers.** `@leyyo/record-sqlite` (leyyo/record-mono): the record store on SQLite over
`@leyyo/sql-sqlite`, the built-in `node:sqlite`, so nothing native to install.
`SqlSqlite.create('main').configure({ file: './data/app.db' }).attach()` and
`SqliteRecordStore.create().attach()` are the whole setup; a test takes `':memory:'`. A collection
is a table `(key, value JSON text, cas)`; conditions, orders and groups run in SQLite's JSON
functions; unique keys are expression indexes; a transaction holds the one connection, so the
repository's write, its unique keys, trash and outbox event go in together.

**What it brings.**

- The same entities and repositories as on PostgreSQL, so an application moves to a server store by
  changing two lines of setup.
- Tests of the repositories without a container: the shared record suites and the repository tests
  of `@leyyo/entity` pass on a database in memory.
- Its limits are stated, not hidden: one process writes at a time (a transaction holds the
  database), claims take the CAS loop, and a list index makes nothing.

**entity-u953** record-t22, record-t23, record-t24, record-t25, record-t26, record-t27

## An encrypted value that cannot be moved to another record (2026-12-18, todo protect-5)

**Situation.** A clinic keeps the IBAN of each patient encrypted. Someone with write access to the
database (a support tool, a leaked replica credential) copies the payload of a rich patient's IBAN
into their own record of the same clinic, so refunds go to that account; the payload is genuine,
so it decrypts.

**In NestJS.** Column encryption (TypeORM transformers, Prisma middleware) encrypts the value
alone; nothing ties it to its row, so a copied cipher text decrypts anywhere the key is.

**What Leyyo offers.** The payload of an `@Encrypted` field is bound to its record: the record id
is the last purpose of its chain, after the entity, the field and the isolation values, so a copy
in another record fails with `ProtectedPayloadInvalidError`. Records written before are read as
they are; their next write, or one run of `encryptStored` after the deploy, binds them.

**What it brings.**

- A payload is good for one field of one record of one tenant, and nowhere else.
- The migration is the job the application already runs for encrypted fields, in place, under
  the CAS of each record, without hooks and without moving `updatedAt`.

**entity-u960** entity-t955, entity-t956, entity-t910, entity-t911

## Finding a record by a value that is stored encrypted (2026-12-18, todo protect-45)

**Situation.** A CRM keeps a customer's e-mail address encrypted, but the support desk types an
address to find the customer, and an import looks up the existing customer by it.

**In NestJS.** Either the address is kept in clear next to the cipher text, or the application
adds a hash column by hand, often an unkeyed SHA-256 that anyone with the table reverses by
hashing the addresses they know, and keeps it in step with the key rotation itself.

**What Leyyo offers.** `@Encrypted({ isSearchable: true })`: every write keeps a blind index of
the value (an HMAC under a key of the same ring, narrowed by the entity, the field and the
tenant), and a list filter `eq`, `in`, `not-eq` or `not-in` of the field is turned into a filter
of the index under every key not revoked, so a record indexed before a rotation is still found.
`encryptStored` adds the index to records written before the field became searchable.

**What it brings.**

- Exact search on a value the store never holds in clear; a stolen table alone gives no address
  back, since an index cannot be tried without the data key.
- The same keys, rotation and revocation as the payload; no second secret to keep.
- Its limits are stated: equal values show as equal, other operators and sorting are refused,
  and the application stores one spelling of a value.

**entity-u961** entity-t957, entity-t958, entity-t959

## Telling a customer that the order shipped, on the channels they chose (2026-12-18, todo entity-23)

**Situation.** When an order ships, its customer gets a notice in the app's inbox and, if they
turned it on, a mail; the shop's staff get a mail. The notice must go when the order really
shipped (not for a write that rolled back) and must not be lost when the mail server is down.

**In NestJS.** No notification system: an event emitter or a queue job is fired after the save,
outside its transaction, so a crash in between loses it, and each channel and the user's choice
of channels are written by hand.

**What Leyyo offers.** A class per notification (`EntityNotification`, as Laravel's) with its
channels and its content per channel; `ctx.notify(recipients, notification)` from a record hook
writes one delivery per recipient and chosen channel into the outbox, in the write's transaction
from a `before*` hook. `notifier` hands each delivery to its channel at least once, each with an
id to send it once; `InboxNotificationChannel` keeps an inbox in the record store with paging,
unread counts and read marks, and mail, SMS or websocket packages add their channels.

**What it brings.**

- A notice goes only for a committed write, and survives a crash or a channel that is down.
- One channel that fails holds back only its own deliveries.
- The recipient chooses the channels; the notification decides what each one shows.

**entity-u967** entity-t963, entity-t964, entity-t965, entity-t966

## A search server that ignores the hidden fields of a caller (2026-12-18, todo entity-731)

**Situation.** HR staff may not see the salary band of an employee, but they search the employee
list by text. The search is answered by a server of another team, which may not know of the hidden
fields: if it searched the band too, the records it returned for "platinum" would tell the band.

**In NestJS.** Field rules and the search engine are separate; nothing makes sure the search kept
out what the caller may not see.

**What Leyyo offers.** The repository hands the search the hidden paths and takes its ids only
when the answer says it kept the search outside them (`isNarrowed: true`, which the built-in
`searchIndexHook` sets); otherwise the search is refused as a search the caller may not make, and
a developer warning names the entity.

**What it brings.**

- A search answerer that is not up to date fails closed, never shows a hidden value.
- Works through a transport, since the promise travels in the answer.
- Records indexed before the security package was installed have no texts by field, so such a
  caller does not find them: the first such search of the entity logs one warning that names
  `repo.reindex()`, once per entity (decided by the user, 2026-12-23).

**entity-u969** entity-t968, entity-t723, entity-t988

## A search of several words by a caller with hidden fields (2026-12-19, todo entity-731)

**Situation.** HR staff may not see the notes of an employee. They search "ela gold": Ela's name
is in one field, her band `gold` in another, both fields they see. The search found nothing: for
such a caller the texts are kept field by field, so the hidden ones can be left out, and no single
field held both words. A caller who sees every field found her.

**In NestJS.** The search engine and the field rules do not know each other; a search that honours
hidden fields is written by hand.

**What Leyyo offers.** `searchIndexHook` searches such a text word by word: the records of the
rarest word, kept while every other word stands in a field of theirs the caller sees. "ela gold"
finds Ela; "ela falcon", where `falcon` stands only in her hidden note, finds nothing.

**What it brings.**

- A caller with hidden fields searches like everybody else, on the fields left to them.
- A hidden field still never answers: a word found only there does not count.
- It needs nothing of the engine, so it is the same on every one of them.

**entity-u983** entity-t974

## The central application knows which entity lives where (2026-12-19, todo entity-962)

**Situation.** A central application names the entities its consumers follow (a history
consumer the application attaches, for one). It had no list to name them from: a service
declared its views, not its entities.

**What Leyyo offers.** At start every service sends `entity.declared` with `entities`, the FQNs of
its repositories, next to its views. The central application makes its list of followed
entities of it, and tells its consumers when a service comes with a new one.

**What it brings.**

- A new entity is known to the central application without a deploy of its consumers or a change
  of their settings.
- One declaration for every central product that needs to know the entities of a service.

**entity-u984** entity-t972

## A history value cannot be read as a record value (2026-12-19)

**Situation.** The email of a customer goes into the history protected. Were its purpose one
dotted text, `entity.history.<FQN>.email`, the record payload of an entity named `history.<FQN>`
would share it; someone who may write the store could move a payload from one to the other and
have it opened there.

**What Leyyo offers.** A history value is protected with a chain of purposes of its own: `entity`,
`history`, the FQN, the field, then the isolation values. `@leyyo/protect` keeps the parts of a
chain apart, so no FQN with dots makes the purposes of another kind of payload. A history
consumer the application attaches opens the values with the same chain, and a record is read with its
chain only: a payload of one dotted purpose opens nowhere.

**What it brings.**

- A value written today shares its purposes with no other kind of payload.
- One rule for every reader: the chain, nothing else (entity-t725).

**entity-u985** entity-t973, entity-t725

## Two writes that must happen together (2026-12-23, todo entity-778)

**Situation.** Velo swaps the prices of two bikes: the first update goes through, the second
names a bike that is not there. The first price stays changed, and the history keeps an entry of
a swap that never happened as a whole.

**In NestJS.** `dataSource.transaction(async (manager) => ...)` of TypeORM rolls both back; an
audit package that writes on a connection of its own still keeps an entry of the first.

**What Leyyo offers.** `repositories.transaction` over one record store: every write a repository
of the store makes inside the work commits with the others or not at all, with its unique keys
and its outbox events.

```ts
await repositories.transaction(async (tx) => {
  const bikes = tx.of(Bike);
  await bikes.update(first, { price: secondPrice });
  await bikes.update(second, { price: firstPrice });
});
```

**What it brings.**

- After a failed second write the first does not stay, and neither does its lifecycle event (when
  something reads it), so a history consumer has no entry of it (entity-t990).
- Events, `after*` hooks and the caches learn the writes only once they are committed
  (entity-t989, entity-t991, entity-t999).
- A record written in the work is read there as written: an order and its lines go in together
  (entity-t992).
- A write of another store, or a store without transactions, is a clear developer error, never
  a transaction in name only (entity-t995, entity-t996).

**Why it is shaped this way.** Every write was a store transaction already, with its events in
the outbox of the same store; joining them into one needs no second mechanism and keeps "the
event leaves only if the record stayed" for several records too. The stores have no two-phase
commit, so one transaction is one store.

**entity-u1004** entity-t989, entity-t990, entity-t991, entity-t992, entity-t993, entity-t994,
entity-t995, entity-t996, entity-t997, entity-t998, entity-t999

## A discount on every bike of a category (2026-12-23, todo entity-778)

**Situation.** Velo gives ten percent on every city bike. The service lists the bikes and calls
`update` in a loop it wrote itself: paging, the records that change while it runs, and stopping
at shutdown are its own business.

**In NestJS.** `repository.update({ category: 'city' }, { discount: 10 })` of TypeORM is one
statement: fast, but no subscriber sees the rows, so no audit entry and no event per record.

**What Leyyo offers.** `repo.updateMany(filter, patch)`: a bulk job that changes every record a
list filter matches, each with a full `update` of its own.

```ts
const count = await bikes.updateMany(
  { where: [{ name: 'category', op: 'eq', values: ['city'] }] },
  { discount: 10 },
);
```

**What it brings.**

- One `record-updated` per record, so the history, the search and the caches follow every bike
  (entity-t1000).
- The rules of a write hold for each record: field rules, hooks, unique values.
- A filter is required, so no call changes every record by accident (entity-t1001).
- Inside `repositories.transaction` it is all or none; on its own what was written before an
  error stays (entity-t1002, entity-t1003).

**entity-u1005** entity-t1000, entity-t1001, entity-t1002, entity-t1003

## A subscriber that follows one location (2026-12-24)

**Situation.** Every Velo branch runs a screen of the bikes that stand there. It subscribes to the
bikes' events and wants only its own: those that arrive, change status, or leave.

**In NestJS.** A TypeORM subscriber sees `databaseEntity` and `entity` inside the process; what goes
to the broker is written by hand per event. Too little, and every consumer calls back for the
record, which may have changed again; the whole record, and private fields leave with it.

**What Leyyo offers.** `@InEvent()` on the few fields others decide by.

```ts
@Entity('velo.catalog.Bike', { mode: 'current' })
class Bike {
  @Field('leyyo.core.PlainText')
  @InEvent()
  status!: string;
  @Field('object')
  @Relation(() => Branch)
  @InEvent()
  location!: { id: string };
  @Field('leyyo.core.PlainText | undefined')
  note?: string;
}
// bikes.update(id, { location: { id: 'velo-izmir' } }) leaves on velo.catalog.bike.record-updated:
// { ..., fields: ['location'],
//   current: { status: 'free', location: { id: 'velo-izmir' } }, previous: { location: { id: 'velo-istanbul' } } }
```

**What it brings.**

- The values come in every event, also unchanged, so a subscriber decides without a call back
  (entity-t1112).
- The old value comes too when it changed: the screen of Istanbul hears the bike leave
  (entity-t1113).
- No event for the mark alone: without a reader a write is its record (entity-t1114).
- A `@Pii`, `@Secret` or `@Encrypted` field is refused, so no private value leaves by a mark
  (entity-t1115).
- The marked fields stand in the manifest and the announced model: a removed one is seen as the
  breaking change it is (entity-t1116).

**entity-u1117** entity-t1112, entity-t1113, entity-t1114, entity-t1116

**entity-e1118** entity-t1115

**entity-d1119** entity-t1112, entity-t1113

## Who looked at this record (`entities.hook({ reads })`, 2026-12-26)

**Situation.** A clinic must show who opened a patient's file, from where and when. The writes are
in the history; the reads leave no trace.

**In NestJS.** An interceptor per route logs the URL. It does not see which records a list showed,
and a read by another route or a job is missed.

**What Leyyo offers.** `entities.hook({ reads: {} }, { models: [Patient] })`: every read through the
repository is kept, with the ids shown, the user, the address and the route.

**What it brings.**

- Off until someone reads it, and per entity: nothing is written for the rest (entity-t1189).
- Lists name the records they showed, never the value that was looked for (entity-t1190).
- A page that reads one record five times is one read (entity-t1191).
- No read waits for its trace or fails with it (entity-t1192, entity-t1193).

**entity-u1194** entity-t1189, entity-t1190, entity-t1191, entity-t1192, entity-t1193

**entity-d1195** entity-t1189, entity-t1190

## A secret in a history (2026-12-26)

**Situation.** A locker has a door code. The history of the lockers is kept for years and read by
the whole support team; the code must not lie there, yet a change of it must show.

**In NestJS.** A TypeORM subscriber copies the entity into an audit table; every secret column has
to be remembered in that code, and a new one is copied until somebody notices.

**What Leyyo offers.** `@Secret()` is enough: the history says that `doorCode` changed, never its
value. `@MaskHistory()` shows `***` instead, and `@KeepHistory({ reason: '...' })` keeps the value,
protected, for a reason the code must state.

**What it brings.**

- Safe without thinking of it: a new secret field never reaches the history (entity-t1169), nor
  one inside a DTO (entity-t1199).
- A restore can tell a mask from a value (entity-t1197).
- A reviewer reads in the model which secrets are kept, and why (entity-t1198, entity-t1200).

**entity-u1203** entity-t1169, entity-t1197, entity-t1198, entity-t1199, entity-t1200, entity-t1201,
entity-t1202

**entity-d1204** entity-t1169, entity-t1198

## A lawsuit stops a delete, and a customer asks to be forgotten (2026-12-30, todo entity-1255, protect-149)

**Situation.** Deleted orders are purged after minutes. Then a court asks for some of them. On
another day a customer asks for the erasure of their data: it lies in twelve entities of four
services, and the invoices must stay by law.

**In NestJS.** Both are written by hand: a flag that every delete has to check, and a script per
table that nobody updates when a new table gets an email column.

**What Leyyo offers.** The central application places a hold, and no purge or permanent delete
touches the record until every case is released. `@DataSubject` says in each entity whose record it
is and what an erasure does to it; `erasure.run`, or the central application, does it in every
service and gets a report.

**What it brings.**

- Nothing is removed while the holds are not known, and a missed one is found before a purge
  (entity-t1263).
- A held record is not erased, and the report says so (entity-t1270).
- The answer to the customer writes itself: removed, anonymized, kept and why (entity-t1267).
- A new entity with a `@Pii` field that says nothing is named in the report (entity-t1267).

**entity-u1266** entity-t1259, entity-t1260, entity-t1261, entity-t1262, entity-t1263, entity-t1264,
entity-t1265

**entity-u1275** entity-t1267, entity-t1268, entity-t1269, entity-t1270, entity-t1271, entity-t1272,
entity-t1273, entity-t1274

## At parity with NestJS

- Named connections opened and closed by the lifecycle, with typed lazy injection: what
  `TypeOrmModule` and `@InjectDataSource` give for the ORMs Nest wraps.
- `native` access to the underlying driver, as a raw connection in Nest.
- Index and DDL management for relational databases: the ORMs' migrations remain the stronger
  tool there; Leyyo's entity layer keeps JSON documents and does not replace them.

**entity-u76**
