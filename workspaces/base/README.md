<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                      ░██   ░██   ░██
                      ░██         ░██
 ░███████ ░████████░████████░██░████████░██    ░██
░██    ░██░██    ░██  ░██   ░██   ░██   ░██    ░██
░█████████░██    ░██  ░██   ░██   ░██   ░██    ░██
░██       ░██    ░██  ░██   ░██   ░██   ░██   ░███
 ░███████ ░██    ░██   ░████░██    ░████ ░█████░██
                                               ░██
                                         ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 repository
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/entity

Entities of the Leyyo platform for Node.js: definitions, repositories, refs, isolation,
trash (soft delete) and cache-aside. The design is in leyyo/entity-mono's `docs/design.md`.

```bash
npm install @leyyo/core @leyyo/document @leyyo/entity
```

`@leyyo/document` is a peer for the checks of a caller's regular expressions (`linearPattern`),
shared with leyyo/document-mono; it loads no driver.

## Relations

A text field whose name ends with `Id` and is no `@Relation` is warned about at start ("a plain
text field ends with Id; is it a relation?"): a record of another entity is referred to with
`@Relation`, which keeps its ref current, applies `onDelete` and indexes it. An id of
something that is no entity of this service (a payment provider's customer id, a journal entry,
another product's id) says so with `@PlainId()`, and the warning leaves it out:

```ts
@Field('leyyo.core.PlainText')
@PlainId()
stripeCustomerId!: string;
```

- A relation's kind follows from its options and is never given (entity-t659): `@Relation` alone is
  `many-to-one`, with `@Unique()` (without `with`) `one-to-one`, with `isMany: true`
  `many-to-many` (`entityMeta.of(cls).fields.get(name).relation.kind`, the graph's edges, the
  models `announced` to the entity hooks). The one-to-many side is not stored, the many side
  holds the ref; `@Inverse(() => Order, 'company') orders` on `Company` names it, so documents and
  diagrams know it. It carries no `@Field` and no other entity decorator, and the start refuses one
  whose target field is no relation back (`leyyo.entity.invalid-inverse`).
- `role: 'parent' | 'peer'` (default `peer`) says, seen from the record that holds the relation,
  whether its target owns it: `@Relation(() => Order, { role: 'parent' }) order` on an order
  line. A parent defaults `onDelete` to `cascade` and `mode` to `current` (the options given win,
  the entity's defaults come after it) and is single. A parent relation to the same entity is a
  tree: `@Relation(() => Folder, { role: 'parent' }) parent` with
  `@Inverse(() => Folder, 'parent') children`.
- `onDelete: 'restrict'` refuses the delete of a record that others still name:
  `@Relation(() => Bike, { onDelete: 'restrict' }) bike` on a rental makes `trash` and `remove` of
  the bike fail with `RecordInUseError` (409, `{ entity, id, owner, field }`) and write nothing;
  see "A delete that is refused" below. The default stays `keep`.
- The JSON Schema of a relation field (OpenAPI, AsyncAPI, `schemaOf` of `@leyyo/doc`) carries
  `x-leyyo.relation: { target, kind, role }`, also in a DTO mapped from the
  entity.
- A record is named by `repo.identity(doc)`: `{ entity, id }`, plus `isolation` for an isolated entity;
  `repo.urn(doc)` is only a derived key for event keys and logs.
- Going in, a related value is `{ id }` (a list `{ id }[]`, never mixed up; entity-t263); an id has the form of
  the target's ids, anything else is a code read through the target's `@Unique({ isCode: true })`
  field. `@Polymorphic()` stores a record of any entity as `{ entity, id }`; a polymorphic parent
  stores its URN (see "Polymorphic parents").
- Going out, views name every relation with the lookup of its source; a missing or unreadable source
  is `{ id: '55', name: '?55' }`.
- `@FileRelation()` (`{ hook, isMany, isWrapped, custom }`) keeps a file of the file service behind a file
  hook of `@leyyo/file`: `{ id }`, a list, or `{ lookup: { id }, custom }`. A write checks the files
  it gains and leaves one `entity.files-changed` in its transaction (the files to claim and to
  release per hook), which `EntityWorker` hands to the hook after the write; a removed record
  releases all its files, a trashed one keeps them. Views give the `FileLookup` of each file (a wrap
  its lookup and `custom`). The hook must be attached at the start; `@leyyo/entity` finds it on
  `globalThis` and never imports `@leyyo/file` (entity-t749).
  Its JSON Schema names the widget, `file` or `multi-file` (`x-leyyo.widgets`), and
  `x-leyyo.file` (`isMany`, `isWrapped`); a wrapped file may name the DTO of its `custom` values,
  `custom: () => Caption`, which the UI descriptor of `@leyyo/doc` gives as `fileFields` and
  describes (entity-t814). The DTO describes the values for a form; a write does not check them.
- Each target is read once per write, view list or report (`getMany` in parts of 500, reads of a
  tick joined, the call's `asl.memo`, a local lookup cache of 5 minutes: `RelationSettings`; entity-t272, entity-t273).
- A lookup holds only stored fields of its record, and a view list reads only those: the lookups the
  caches miss are read with `select` (`lookupSelect()`: `id`, the `@InLookup` fields and the `from`
  fields of a computed key), past the record cache (entity-t873). A computed key names what it reads:
  `@Entity(fqn, { lookup: { name: { from: ['first', 'last'], compute: (d) => ... } } })`.
  `@InLookup` on a `@Rollup` or a `@Derived` of `when: 'read'`, or a `from` naming one, is refused
  (`leyyo.entity.invalid-lookup`): the caches and the refs elsewhere are cleared only when the
  record itself is written (entity-t874, entity-t875).
- The cached records of a repository are named by the whole FQN of the entity (or its `name`).
  **Behaviour change (2026-12-25):** it was the last part only, so `shop.Order` and `billing.Order`
  on one cache connection read each other's records. While a deploy rolls, pods of the old and the
  new version do not clear each other's keys: a record written meanwhile may be read old for up to
  its time to live, 10 minutes (entity-t1132). A record whose clear the unavailable cache refused
  is read from the store until the clear is done again (entity-t1131).
- Lookups can be shared by the pods of a service through a cache connection of `@leyyo/cache`, each
  service with its own prefix:
  `{ "leyyo.entity.RelationSettings": { "sharedLookupCache": "lookups", "lookupEvents": true } }`, with
  `CacheRedis.create('lookups').configure({ url })`. The writer retires its shared key; with
  `lookupEvents` (off by default) an update of the lookup, a trash, a remove and an
  insert of a given id leave
  `{entity}.lookup-changed` (`velo.catalog.brand.lookup-changed`) in the outbox, and
  `new EntityLookupListener().start()` (it needs the lookup topics of every local and remote lookup
  source from the hub of `@leyyo/core`, which the application gives a broker:
  `hub.useTopics(brokerHubTopics(broker))`) clears the record from the local lookup cache and from
  the service's own shared cache in every pod.
- A record the source does not answer (removed, trashed) is kept as "not found" in both lookup
  caches for `lookupMissTtlMs` (5 minutes; 0 keeps none), so a view naming it reads the source once
  (entity-t876, entity-t878); an insert of an entity with given ids clears it (entity-t877).
- `repo.clearCache({ isolation, ids })` clears cached records by hand: the ids with their links, or
  every record of the entity (of one isolation) where the cache can list its keys (Redis alone or
  a cluster). The central application sends it on the hub's `entity.clear-cache`
  (`{ entity, isolation?, ids? }`) when the settings allow it
  (`{ "leyyo.entity.EntityCacheSettings": { "canClearFromHub": true } }`, off by default): one pod
  clears the shared cache, every pod its local lookup cache.
- Texts translated on the text server (leyyo/i18n-mono) reach the `@I18n` fields of the records
  with `TextSettings.shouldTakeResourceTexts` on (off by default):
  `new EntityTextListener({ channel: i18nHub }).start()` listens to the resources of
  every entity with `@I18n` fields and writes a changed one into its record (`within` runs the
  write of an isolated entity in its isolation). Enum names and entity texts need nothing: they
  are read from `@leyyo/common-i18n` at every read.
- `new EntityWorker().start()` runs the bulk jobs of the events that records of other entities act
  on, each on a topic of its entity (`entityNames.eventTopic(fqn, event)`):
  `{entity}.ref-changed` refreshes the refs of the owners that follow it, and
  `{entity}.record-trashed` and `.record-removed` mark or cascade the owners
  of a relation with `onDelete` `mark` or `cascade`; the shared `entity.schema-outdated` and
  `entity.exchange-outdated` upgrade stored records. It needs these topics from the hub of
  `@leyyo/core` in its `shared` mode (one pod of the service takes each event; a failed job is
  tried again by the broker), only for the entities its graph needs them for; `EntitySearchFeeder`
  does the same for the searched entities. Without a broker both are handlers of the outbox
  (`EntityOutbox.create().configure({ handlers: [feeder, worker] }).attach()`). Both read the source from the store, never
  from the cache (`repo.readIn`), and skip an event a later write made stale (a trash event of a
  record that is live again under its id); a store behind the event fails it with `RecordBehindError`, so it comes
  again (entity-t421, entity-t418). `stop()` ends
  a running job between two records with `WorkerStoppedError`, so its event is tried again; a job
  that cannot go on fails with `BulkStalledError`, and one that left out records it could not read
  with `BulkUnreadableError`, after all the others (entity-t1151).
- `entityLoops.add(loop)` hands the worker, the feeder or the lookup listener to the lifecycle
  (`EntityLoopHost`): started when the application is ready, in the order added, and stopped when
  it drains, the last added first. Opt-in; a loop not added is started and stopped by the
  application. The outbox relay is the one of `@leyyo/outbox` (entity-800, 2026-12-11), set up
  from the subpath `@leyyo/entity/outbox` and started by `OutboxHost` of `@leyyo/outbox`:
  ```ts
  import { EntityOutbox } from '@leyyo/entity/outbox';

  entityLoops.add(new EntityWorker());
  EntityOutbox.create().configure({ broker: 'main' }).attach(); // the outbox `main`
  ```
- The waits of the loops (the worker's between two trash purges)
  run on `backgroundWork` of `@leyyo/core`: timers that never keep a Node.js process alive, and
  on an edge runtime waits that are due at the next call or tick (`backgroundWork.runDue`; entity-t751).
- Under `isolateBackgroundWorkHost` of `@leyyo/core` (an edge or function host, where nothing may
  run between two calls) a started loop runs only through `tick`: `entityLoops.isTickOnly` is
  `true`, `worker.start()` still needs its topics and asks for the upgrades, but starts no purge
  loop and plans no wait, and the purge comes at the ticks below (entity-t1006, entity-t1008). On
  Node.js nothing changes. The job of `encryptsStored` is not started there either (a job nobody
  awaits is frozen with the isolate): the ticks run it (entity-t1068).
- Without a loop of its own, a platform cron runs the trash purge (and the relay through
  `outboxes.get('main').tick(deadline)` of `@leyyo/outbox`): `EntityLoopHost`
  adds the round `leyyo.entity.loops` to `scheduledRounds` of `@leyyo/core` at bootstrap (and
  removes it at shutdown), so every `scheduledRounds.run({ at, cron, deadline, waitUntil })` (a
  Workers `scheduled` handler, a Kubernetes CronJob) calls `entityLoops.tick(deadline)`. It runs
  `tick(deadline)` of every loop added, in the order added, each after the one
  before; no loop is ticked once `deadline` passed, and a failed tick is logged
  (`an entity loop failed its tick`) while the others still run. A loop that runs its own loop
  (started on Node.js) does nothing at a tick, so one process never does the work twice:
  - `worker.tick(deadline)` purges expired trash (`purgeTrash`) when `TrashSettings.intervalMs`
    passed since the last tick that purged, starting no repository after the deadline and ending
    the one running then between two records (entity-t1207); it does nothing with `purgesTrash: false`. The bulk jobs of the events still come from the hub
    (`worker.start()`) or from the relay, as its handler.
  - With `encryptsStored: true`, `worker.tick(deadline)` then protects the stored clear values of
    `@Encrypted` fields in the time left, unless the job of `start` runs (a started worker on
    Node.js): repository by repository, none started after the deadline, the one running ended
    between two records when it comes. The next tick goes on after the last record handled
    (entity-t1071), and an entity done is not read again by that worker (entity-t1070). The place
    is kept in memory only: a new process starts at the first record, where protected values are
    read and left. The number `tick` returns stays the purge count.
  - `tick` is required on `EntityLoop`, also on a loop of the application. The feeder, the lookup
    listener and the text listener only take the events handed to them, so their `tick` resolves
    at once.
  ```ts
  // a Cloudflare Workers entry point
  export default {
    async scheduled(controller, env, ctx) {
      await scheduledRounds.run({
        at: new Date(controller.scheduledTime),
        cron: controller.cron,
        waitUntil: ctx.waitUntil.bind(ctx),
      });
    },
  };
  ```
- An event keeps the correlation id of the call that wrote it (`correlationId` of its outbox row);
  the relay sends it in a context of that id, so the readers of the event see the
  request that made the change, and with its own id as the `event-id` header (`EVENT_ID_HEADER`).
  A delete or ref event that misses a value of its entity's isolation is skipped with a
  warning: its jobs would reach the owners of every tenant.
- The events are sent by the relay of `@leyyo/outbox` through `EntityOutboxStore`, an
  `OutboxStore` on the outbox collection (it passes `outboxStoreSuite`). A claim reads the due
  events oldest first by `createdAt`, and each record sends its first unsent event by the
  record's `revision` of the write, then `seq`, the event's place in its write (the lifecycle
  event, the repository's other events, then the caller's events in the order given), so the
  events of one write go out in the order they were written, also within one millisecond, and two
  pods with skewed clocks never send the revisions of one record reversed (entity-t231,
  entity-t859). A claim takes the due events of a record in that order, up to its batch, so the
  events of one write go in the same round (entity-t213, entity-t218). An
  unavailable broker or handler stops the round; any other failure counts an attempt and waits
  (`OutboxSettings` of `@leyyo/outbox`: `retryMs` doubling up to 5 minutes, `maxAttempts` 10)
  while the others flow; the later events of its record claimed in that round are given back
  unsent and wait behind it (entity-t220); then it is parked
  (`parkedAt`), logged as an error, and holds its record until an operator sends it
  again: `outboxes.get('main').unpark({ ids })` (entity-t1147; a version of `@leyyo/outbox` with
  `unpark`; one that names the closed targets at a claim has their events left out by the query, so
  a target that is down never hides the others, entity-t1154) or, by hand, `parkedAt` removed (entity-t221). Every pod may run a relay: each claims an event under its CAS, by the record
  store's clock, before sending it (`leaseMs`, 60 s), so two relays never send one event at once
  (entity-t223, entity-t224). The broker is named (`broker: 'main'`, loaded with the first event)
  or given; without one, `handlers` take the events in the process: the relay calls
  `handle(topic, data, meta)` of each (`OutboxHandler`), where `meta.eventId` (`OutboxEventMeta`)
  is the id of the event, the one a broker gets as the `event-id` header, the same at every try of
  the event (entity-t1015). One that fails holds none of the others back, and only it is
  called again when the event is tried again (kept in the process: after a restart, or on another
  pod, the others see the event again too, so a handler must be idempotent; entity-t1134).
  **Behaviour change (2026-12-25):** a handler that fails with a 503 counts as a try of the event
  (`OutboxHandlerFailedError`), which is parked after `maxAttempts`; before, one SMS provider that was
  down held the events of every record and its message was tried without an end (entity-t1161). The
  target is held, without a try, only when the worker stops or every handler that acts on the topic is
  unavailable for the same connection (entity-t1162, entity-t1165). A handler says so with
  `handles(topic)`: the notifier acts on `NOTIFICATION_TOPIC` only, the worker, the feeder, the
  lookup listener and the ClickHouse mirror on the topics they need (entity-t1166); one without it
  acts on every topic. So with several handlers on a topic an outage longer than the tries of one of them parks its events: unpark them after it. A handler that keeps what it gets drops a second copy by it; one that
  needs no id declares `handle(topic, data)`, and a handler called another way (a hub
  subscription, by hand) gets no `meta`. A handler that is a class
  of the container (it has `@Inject` fields, `ChangeKeeper` of a service) is taken from it in
  `main.ts` with `container.get(...)` of `@leyyo/core`, which builds it with its dependencies;
  `inject()` there throws `leyyo.core.di.no-context` (it works only in field initializers), and
  `registry.get(...)` gives the class's record, not an instance:
  `EntityOutbox.create().configure({ handlers: [container.get(ChangeKeeper)] }).attach()`.
  A handler of the application that reads lifecycle events says which, or none is written for it:
  `entities.hook({ lifecycle: { events: ['record-updated'] } }, { models: [RepairTicket] })`
  (see "Lifecycle events"). The relay itself declares no reader; it is the carrier.
  `attach()` tells `entitySchema` that the outbox collection is read (`useOutbox`), so the schema
  step makes it; an application without a relay and without a writer of events gets no outbox
  collection.
  A message written through the outbox itself (`outboxes.get('main').in(tx)`, `tx` of the record store) goes into the same
  collection.
- A caller adds events of its own to a write, in the same transaction, keyed by the record's URN
  (`RecordOutboxEvent`): `repo.update(id, changes, { revision, events: [{ topic:
'velo.sales.place-order.completed', data }] })`, the same for `insert`. A topic a broker
  refuses (not dotted kebab-case, `leyyo.`, `.dlq`) is `leyyo.entity.invalid-event-topic`.
  Such an event, and a notification of a hook (`ctx.notify`), is not known to the schema step: the
  outbox collection is made for an attached relay (`EntityOutbox...attach()`), which the
  application needs anyway to send them. On a store that makes nothing by itself (a SQL database)
  a call that brings one without that collection is refused before it writes, with the developer
  error `leyyo.entity.outbox.no-collection`: it names the event, the store and whether a relay is
  attached, and its `fix` says what to attach and to run the schema step (entity-t1080,
  entity-t1081, entity-t1086). A table is never made by a write. A store that makes a collection
  on first use cannot tell, so there the event is written and `leyyo.entity.outbox.unrelayed` warns
  when no relay of the process sends it; a relay in another process is told with
  `entitySchema.useOutbox(store, collection)` (entity-t1109).
- An area writes its own records with the record, all or none, through `alongside`: work of
  the caller run in the write's transaction, after the record and its events. It joins with a
  `RecordCollection` of the same record store: `orders.insert(order, { alongside: (tx) =>
jobs.join(tx).insertIfAbsent(key, job) })`, the same for `update`, `replace` and `upsert`. It runs
  again with each try of an unconditional `update`, and also when the change leaves the record as
  it is (then in a transaction that still finds the record at the revision read) (entity-t809).
- An entity of another service is read through its `@Remote`:
  `lookupSources.remote(Bike, inject(BikeRemote))` (its `lookupsOf` and `refsOf` routes, and
  `refsByCode` for codes: what the owner did not find as an id is asked for as a code). Its
  lookups are cached for every caller of the isolation, and the record rules of the other service
  (a query filter, `@Owner`) are not known here. When its `lookupsOf` answers by the caller (the
  remote forwards the caller's token), say so:
  `lookupSources.remote(Bike, inject(BikeRemote), { isCallerBound: true })`. In a caller's call the
  lookups are then asked for each time and never cached, a record it does not answer is shown as
  `?{id}`, and a write that names one is `RelationNotFoundError`. Without the option a name one
  caller was given is shown to the others, so leave it out only for entities whose names every
  caller of the isolation may see (entity-t1139).
- The class of such an entity is not needed: `@Relation('velo.tax.TaxCode') taxCode` names it by
  its FQN, with `lookupSources.remote('velo.tax.TaxCode', inject(TaxCodeRemote))`. What
  the ref holds besides the `id` is said by the interface `{FQN}Ref`, recorded by `leyyo extract`:
  `export interface TaxCodeRef extends BaseRef, leyyo.Namespace<'velo.tax'> { country: CountryRef }`
  (`leyyo` of `@leyyo/rule-types`). Each field is the ref of another entity or a list of them
  (else `leyyo.entity.invalid-ref-type`), nested ones are read the same way, and without the
  interface the ref is the `id` alone (entity-t1215 to entity-t1218). Codes are not taken, and its
  lookups are not cached here, as its isolation is not known (nor checked against the owner's). Once the process has loaded an entity class with that FQN, the relation is to that
  class; `@Inverse` and `@Rollup` always take a class, as they need its fields (entity-t1209 to
  entity-t1213).
- A relation whose target has neither a repository in the service nor a remote fails the start
  (`leyyo.entity.no-lookup-source`), checked by `EntitySourceHost` in a verify hook (`@OnVerify` of
  `@leyyo/core`): after every `@OnReady` hook and the loads they defer, so a remote or a
  repository registered in an application's own `@OnReady` hook counts, in whatever order the
  hooks are listed; it joins the application with the package. The usual
  cause is a repository module that nothing imports: import it where the application starts
  (`src/main.ts`).
- `entityContext.runIn({ tenant: 'velo' }, () => work())` runs `work` with given isolation values,
  which the readers are not asked for inside it: a job or an event handler that writes a record of
  a known tenant (a timeout of `@leyyo/flow-entity`) sets it there, since no call carries it.
  Names it leaves out are read as usual; the values hold for every await inside `work` only.
- `entityContext.isolationValues()` gives the isolation values of the call (those of `runIn` and
  of the readers, an empty one left out; `undefined` without any), never the identity: what a job,
  a flow run or a saga keeps to run in later with `runIn` (entity-t880).
- `entityContext.use({ client, user, actor, source, language, isolation })` tells the repositories
  where the caller is; `createdBy` / `updatedBy` are `{ user, client, actor, kind, source }`, each
  part left out when empty (`kind` is `asl.kind`, `source` the route, topic, job or command of the
  call; a task of `leyyo run` writes `{ kind: 'task', source: '<task name>' }`). With `@leyyo/caller`:
  `entityContext.use({ client: () => caller.clientId, user: () => caller.userId, actor: () => caller.actorId })`.
  Lists filter on `createdBy.user`, `updatedBy.client` and the like. Records of older versions hold
  tuples; an entity turns them with a schema upgrade:
  `@Entity(fqn, { schema: 2, upgrades: { 2: sysUserUpgrade() } })` (design section 7.2).
- Views name who wrote: `users.hook(...)` gives the lookups of `user` and `actor` (the users
  service), `clients.hook(...)` those of `client` (the OIDC service); one object may serve both.
  Without a hook a part is `{ id, name: id }`, an id the hook does not know `{ id, name: '?{id}' }`.
- Every write moves the record's `_revision` on by one. `update`, `replace`, `trash` and `remove`
  take the revision the caller read (`{ revision: 3 }`); at another one they write nothing and
  throw `RevisionConflictError` (409), checked in the write's own transaction. `@leyyo/entity-http`
  builds `ETag` and `If-Match` (412) on it.
- An `update` or `replace` without a revision is unconditional: when another write came between
  its read and its write (the revision read again in the write, or the store's CAS), it reads the
  record again and tries again, up to `RevisionSettings.conflictRetries` (5) more times, waiting a
  random time up to `retryDelayMs` (20 ms) doubled per try, at most `maxRetryDelayMs` (500 ms), so
  20 concurrent `PATCH`es without a revision all land, the last one winning (nvl-t716, nvl-t719;
  entity-t785). A conflict comes out only after the last try. A write with a revision is never
  tried again for a conflict: a stale one is 409 at once (entity-t786).
  The store's own abort of a write is tried again the same way, with or without a revision:
  `StoreAbortedError` of `@leyyo/record`, a deadlock or a serialization failure of a SQL database
  (PostgreSQL 40001 and 40P01, MySQL 1213 and 1205, SQL Server 1205 and 3960, Oracle ORA-00060
  and ORA-08177) or an aborted transaction of a document store (Firestore `ABORTED`, a
  transaction conflict of DynamoDB or Cosmos DB). The database kept nothing of the write and says
  nothing about the record, so `update`, `change`, `merge`, `patch`, `replace`, `trash` and
  `remove` run again, up to `conflictRetries` more times; after the last try the
  `StoreAbortedError` comes out, a 409 with the driver's error as its cause (entity-t1082 to
  entity-t1084; two writers in a real deadlock on PostgreSQL and MySQL both land, entity-t1085).
  The same holds for a record of another collection that the work `alongside` read and wrote, when
  another write changed it in between: DynamoDB, Couchbase, Cosmos DB and the memory store say so
  with `StoreChangedError` and nothing was written, so the write runs again, with or without a
  revision, and the last try hands that error on (entity-t1107, entity-t1108, on every document
  store with transactions). It is never reported as a `RevisionConflictError` of your record.
  An `insert` is tried again too: under the same id (made once, a counter's number too), with
  `beforeInsert` and the work `alongside` on every try, as `beforeUpdate` runs on every try of an
  update, and `afterInsert` once; the record, its unique keys and the events of a stopped try
  were rolled back together, so one record and one event stay (entity-t1089, entity-t1090). A
  bulk job (`purgeTrash`, `encryptStored`, `reindex`, the cascade, the ref and rollup jobs of
  `EntityWorker`) handles a stopped record again the same way; after the last try the job ends
  with the abort, what it did stays done and a paged job's `progress` stays before the stopped
  record (entity-t1091, entity-t1092). A transaction of the call (`repositories.transaction`) is
  never tried again: the caller decides. It needs `@leyyo/record`, `@leyyo/record-sql` and
  `@leyyo/record-document` of the versions that know `StoreAbortedError`.
  `trash` and `remove` without a revision are tried the same way when another write changed the
  record in the store's transaction (a write conflict of MongoDB, the store's CAS); with a
  revision such a conflict is `RevisionConflictError` at once (entity-t883).
  The tries are bounded, so a crowd on one record can still end in a conflict though no revision
  was sent: measured on the memory store (nvl-t719), 50 writers at once gave 1-2
  `RevisionConflictError` (409), 100 gave 12-16. Nothing is lost: a refused write left the record
  as it was, and the caller may send it again. Raise `conflictRetries` for a record that many
  callers write at once, or keep a counter elsewhere.
  So an unconditional write is not "the last one wins, always", as an SQL `UPDATE` is: the whole
  record is one value, and writing it without comparing would undo the other fields another caller
  just changed. With the default 6 tries, 6 writers at once always land; beyond that it depends on
  timing. On PostgreSQL 20 at once all landed on a quiet machine and 1 to 7 were refused on a busy
  one; of 100, 12 to 16 and 85 to 89 were (nvl-t719).
  The 409 then says "changed since it was read" to a caller that named no revision: the repository
  read the record, and its tries ran out. Such a caller sends the same request again; it has no
  revision to read anew.
  It writes the same changes again on each try, so a value worked out from an earlier read
  (`update(id, { stock: read.stock - 1 })`) overwrites a newer one: 20 such sales at once can
  leave the stock 19 too high, without an error (nvl-t716). A change worked out from the record
  goes through `repo.change(id, (current) => ({ stock: current.stock - 1 }))`: the record is read
  from the store, `compute` answers the changes, which are written only on that revision, and on a
  conflict the record is read again and `compute` runs again, up to the same tries
  (entity-t866, entity-794). `compute` may run more than once, so it does no other work; answering
  `undefined` writes nothing.
- Seeds give ids (util-195): a record a project writes once per environment and names by its id
  (`const SYSTEM_USER = uuidTool.reserved(1)` of `@leyyo/util-uuid`) is inserted by a seed step of
  `@leyyo/migrate` (`leyyo g seed`): inside a seed an entity with `ids: 'uuid'` takes a given UUID
  (any UUID, reserved or not; another text is the developer error `leyyo.entity.seed-id-not-uuid`),
  and `ids: 'given'` takes a reserved one. Outside a seed a reserved UUID is refused on every insert
  and upsert, `ReservedIdError` (403), so no client creates such a record; reading it is fine. A
  counter takes no given id, also in a seed: it would hand out the number again. The repository
  reads the seed scope of `@leyyo/migrate` by its shape from `globalThis`
  (`Symbol.for('@leyyo/migrate/seed-scope')`, `{ isActive }`), so neither package depends on the
  other (entity-t894 to entity-t896).
- `repo.merge(id, patch, options)` applies a JSON Merge Patch (RFC 7396) to a live record, as the
  `application/merge-patch+json` body of `PATCH` in `@leyyo/entity-http` does (entity-37): `null`
  clears a field (removed when its type takes `undefined`, `null` when it takes only `null`, a 422
  when it takes neither), an object merges into the stored one (`null` inside removes a member),
  an array or a scalar replaces, a relation is replaced whole. Like `change`, it merges into the
  record as the store holds it and writes on that revision, merging again after a conflict; with
  `revision` it writes only on that one. A cleared field the entity does not declare follows
  `unknownFields`. `mergePatch.apply(target, patch)` is the RFC 7396 algorithm alone
  (entity-t891 to entity-t893).
- `repo.patch(id, operations, options)` applies a JSON Patch (RFC 6902) to a live record, as the
  `application/json-patch+json` body of `PATCH` in `@leyyo/entity-http` does (entity-37): the
  operations (`add`, `remove`, `replace`, `move`, `copy`, `test`, with JSON Pointers of RFC 6901)
  run in order on a copy of the record as the caller sees it (no system, isolation or internal
  fields, none the field rules hide), all or none. A removed field is cleared as a `null` of
  `merge` clears it; a changed field is written whole through the checks of `update` (types, field
  rules, field access, immutable and marked fields, transitions, hooks, refs); a `null` set by an
  operation is refused on a field whose type takes none. Like `merge`, it runs on the record as the
  store holds it, writes on that revision and runs again after a conflict (a `test` too); with
  `revision` it writes only on that one. The errors: `JsonPatchMalformedError` (400, `at`) for a
  malformed document or a pointer segment `__proto__`, `constructor` or `prototype`;
  `FieldNotWritableError` (400) for a pointer into a system field; `JsonPatchTargetMissingError`
  (422, `index`, `path`) for a missing location; `JsonPatchTestFailedError` (409) for a failing
  `test`. `jsonPatch.parse(document)` and `jsonPatch.apply(target, operations)` are the RFC 6902
  algorithm alone, `jsonPatch.segmentsOf(pointer)` the RFC 6901 segments (entity-t914 to
  entity-t920). It is an own implementation, no dependency.
- `@Entity(fqn, { requireRevision: true })` makes callers name the revision: `PUT`, `PATCH` and
  `DELETE` of `@leyyo/entity-http` without `If-Match` (other than `*`) or `?revision`, and
  `replace`, `patch` and `remove` of `@leyyo/entity-graphql` without `revision`, are 428
  (`RevisionRequiredError`) and write nothing. The repository's own methods do not ask it: jobs and
  listeners (`EntityTextListener`) write without a revision.
- Answers carry the system fields (`createdAt`, `createdBy`, `updatedAt`, `updatedBy`,
  `_revision`); `_trashId`, `_schema` and `_auth` stay inside. `@Entity` declares them on the class
  (`@ServerSet`, so an input never sets them; `createdBy` and `updatedBy` as `SysUserDto`, a named
  type in GraphQL and OpenAPI), so a handler that answers with a record (`return repo.insert(x)`)
  keeps them; a field the class declares itself stays its own (`systemFieldsOf(cls)` lists the
  others; entity-t581). The bodies of `@leyyo/entity-http` and `@leyyo/entity-graphql` leave them out. `repo.selectOf(fields, 'list')`
  reads the `fields` of a caller (`@InList` fields by default, `*` the whole record) and
  `repo.actionRules(candidates)` with `repo.actionsFor(doc, rules)` the `_actions` of each record;
  `actionsOf(doc, allowed)` of a repository narrows them by the record's state and refuses the same
  writes with `RecordActionDeniedError` (design sections 7.3 and 7.4).
- A field with `@Transitions` of `@leyyo/core` (`{ draft: ['sent'], sent: ['done', 'draft'], done:
[] }`) moves only along its map: `update` refuses a move from the stored state to one the map
  does not list, and clearing a stored state, with `StateTransitionDeniedError` (409; entity-t813).
  A record without a stored state takes any state of the map. The map is data only, so the UI
  descriptor gives it to the front end as it is (doc-203).

## Polymorphic parents

A record that is the child of records of several entities (the comments of orders, products and
invoices) names its parent by its URN, `urnTool.of(fqn, id)` of `@leyyo/core`: the FQN's segments
joined with `:`, then the id (`velo:shop:Order:42`; a `:` inside the id is `%3A`). It is one text
field, so the children of a parent are one equality on one indexed field (entity-t848):

```ts
@Entity('velo.social.Comment', { isolation: ['tenant'] })
class Comment {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Polymorphic({ role: 'parent' })
  @Filterable()
  parent!: string;
}

await comments.insert({ text: 'Late again', parent: urnTool.of('velo.shop.Order', order.id) });
await comments.list({ where: [{ name: 'parent', op: 'eq', values: ['velo:shop:Order:42'] }] });
```

- `role: 'parent'` makes `@Polymorphic` store the URN instead of `{ entity, id }`; it is single,
  declared as a text, and keeps its URN going out (no lookup is filled in). `polymorphicParents.parse(field, urn)`
  gives `{ entity, id }` back.
- The URN carries the id only, never the isolation values: the parent is in the child's isolation or
  global (as for every polymorphic relation), so the child's own isolation names it.
- Targets are open by default: every entity the service knows, its repositories and its remotes
  (`lookupSources.remote(...)`), also those a unit loaded later brings. `targets: () => [Order, Product]`
  (classes, or the FQNs of remote entities) closes the list; the start refuses a target that is no
  entity or of another isolation (`leyyo.entity.invalid-polymorphic`, `isolation-mismatch`).
- Going in, the URN names a target with exactly one part, its id or its code (read through the code
  field, as a relation is); it is stored with the id. Any other text, a URN of an entity outside the
  targets or of another isolation, is `InvalidRefError` (422); a missing record is
  `RelationNotFoundError` (entity-t849).
- `onDelete` is `cascade` by default (the owner entity needs `softDelete`): the trash and
  the remove of the parent reach the children through `EntityWorker`, which needs the delete topics
  of every target (entity-t850, entity-t851). `keep` leaves them; listen to the target's
  `{entity}.record-trashed` and `.record-removed` for anything else. `restrict` refuses the delete
  of the parent while a live child names it (entity-t1233). `mark` is not taken: a URN text has
  no place for the trash mark, and a view names a gone parent anyway. An immutable entity keeps.
- The collection has an index on the field, across isolations (a global parent has children in every
  isolation). The JSON Schema of the field carries `x-leyyo.polymorphic: { role, targets? }`, so the
  OpenAPI document lists a closed list of targets.

## Lifecycle events

A write leaves an event in the outbox, in the transaction of the write, on a topic of its entity
(`entityNames.eventTopic(fqn, event)`), only when something reads it: `{entity}.record-created`,
`.record-updated`, `.record-trashed` and `.record-removed`
(`velo.workshop.repair-ticket.record-updated`). Without a reader a write is its record alone: no
outbox document, nothing compared or copied for one, no transaction opened for one, and no outbox
collection in the schema (since 2026-12-23; until then every write of every entity left its
event). Keeping a history is not this package's job: a history consumer the application attaches
does.

```ts
// where the application is set up, once: what reads the lifecycle events
entities.hook({ lifecycle: {} }); // every event of every entity
entities.hook({ lifecycle: { events: ['record-removed'] } }, { models: [Order] });
entities.hook({ lifecycle: { hasValues: true } }, { models: [RepairTicket] }); // a history
```

- Who reads. leyyo's own readers are found by themselves, from what is declared and attached in
  the process: a relation to the entity with `onDelete: 'mark'` or `'cascade'` (and a polymorphic
  parent that may name it) and a feed (`@Search` fields with a hook that takes documents, the
  ClickHouse mirror) turn on `record-trashed` and `record-removed`; a stored
  rollup turns on all four events of the entity it counts. Every other reader is declared with
  `entities.hook({ lifecycle })`: a consumer of the broker, a handler of the relay, a history
  consumer, and a reader in another service (an owner that cascades there, a stored rollup there),
  which the writing service cannot know. `events` names the events (all four when missing),
  `{ models }` the entities (every entity when missing); needs add up. A transport attached to the
  entity hooks and an attached `EntityOutbox` declare nothing. `repo.hasLifecycle(event)` says
  whether an event is written now.
- A reader attached while the application runs gets the events from then on. The writes made
  before left none and get none afterwards: a history that starts late first sees an older
  record as a `record-updated` at its current revision. On a store that makes no collection by
  itself (the SQL stores) run the schema step again when the first reader appears.

- The data (`EntityEventData`) names the record (`entity`, `id`, `revision`, `isolation`) and says
  when (`at`), who (`by`, `{ user, client, actor, kind, source }`) and whether the repository wrote it on its own
  (`isSystem`: the workers' jobs, cascades, schema upgrades, exchange fills, `encryptStored`,
  the trash purge).
- `record-updated` names the stored fields that changed (`fields`; the dates, the users and the
  revision of the write left out). For a reader that keeps a history (`hasValues: true`)
  `record-created` and `record-updated` carry the values of its fields (`values`:
  `{ status: { before: 'open', after: 'in-progress' } }`), and `record-trashed` and
  `record-removed` those the record held when it went, each as `before`
  (`{ status: { before: 'open' } }`; entity-t1052), so a product that keeps deleted records has
  what was deleted. Without such a reader no value is
  copied or protected and the events carry none (entity-t1056).
- **Which fields**: every declared field (`@Field`), without a mark, except a `@Secret` one (below). `@IgnoreHistory()` keeps the
  values of a field out (a counter, a large text, an embedding); it is still named when it changed
  (entity-t170, entity-t171). The id, the isolation, the dates and the users are not repeated: they
  stand in the event. A stored field the class does not declare, and an internal one (`_auth`), is
  only named, since nothing says whether it is private. A field added later is in the history from
  then on, so a large one needs its mark when it is written.
- **Secrets, three ways.** A history outlives the record and more people read it, so the value of a
  `@Secret` field (of `@leyyo/core`) is never written there unless the field says so; that it
  changed is still told in `fields` (entity-t1169):

  | Mark                                                       | The history gets                                                                |
  | ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
  | none on a `@Secret` field; `@IgnoreHistory()` on any other | only that the field changed                                                     |
  | `@MaskHistory()`                                           | `***` for each value, with `isMasked: true` (entity-t1197); `null` stays `null` |
  | `@KeepHistory({ reason: '...' })`                          | the value, protected (`isProtected: true`) (entity-t1198)                       |

  ```ts
  @Field('leyyo.core.PlainText')
  @Secret()
  @KeepHistory({ reason: 'the branch proves which door code was valid on a day' })
  doorCode!: string;
  ```

  The reason is required: without one the code does not compile, and an empty one is the developer
  error `leyyo.entity.keep-history-without-reason` (entity-t1200). It stands in the announced model
  (`EntityModelInfo.history`: `{ doorCode: { mode: 'kept', reason } }`), never in an event. The
  marks may stand on a `@Pii` or `@Encrypted` field too; a masked one needs no data protection
  (entity-t1202). Two marks on one field, or `@KeepHistory` on a field that is none of the three,
  are `leyyo.entity.history-marks` (entity-t1201).

- A `@Secret` field inside a DTO is left out of the DTO's value, which then says `isPartial: true`
  (entity-t1199); `@KeepHistory` on the field that holds the DTO keeps it. Whoever restores a
  record from a history skips the masked values and knows a partial one lacks something: neither
  may overwrite what the record holds.
- The values of a `@Pii` (of `@leyyo/core`) or `@Encrypted` field, and the kept secrets, go as
  payloads of `@leyyo/protect` (`isProtected: true`), and so does the whole value of a field whose
  DTO has a `@Pii` field at any depth (entity-t1169). A reader with the key ring builds the purposes as a
  chain: `entity`, `history`, the entity's FQN, the field, then one per isolation value in the
  order of the event (`tenant=t1`; `tenant#sha256=<hex of the value>` when `tenant=<value>` passes
  256 characters): `dataProtection.forPurpose('entity').forPurpose('history').forPurpose(fqn)
.forPurpose(field).forPurpose('tenant=t1')`. With a reader that keeps a history and without data
  protection such a field is the developer error
  `leyyo.entity.history-without-protection`: at the repository's first use, or at the first create,
  update or delete after a reader attached later. Without such a reader it is no error.
- **`@InEvent()`: a value subscribers decide by.** The value of a marked field goes in every
  lifecycle event of its record (`current`), also when it did not change and also to a reader
  without `hasValues`; a changed one goes as it was too (`previous`, in `record-updated`), so a
  subscriber of one location hears that a bike left it. No reading back, no race with a later
  write:

  ```ts
  @Field('leyyo.core.PlainText')
  @InEvent()
  status!: string;
  // { ..., fields: ['status'], current: { status: 'taken', location: { id: 'b' } }, previous: { status: 'free' } }
  ```

  Mark the few fields others decide by; the rest send only their names (`fields`). The mark turns
  no event on: without a reader nothing is written. A field without a value is left out. The value
  goes in clear, so `@Pii`, `@Secret` (also on a field of its DTO) and `@Encrypted` with it are the developer error
  `leyyo.entity.in-event-field` at the repository's first use (and `leyyo/in-event-field` of
  `@leyyo/cli-eslint` while writing), as is a field that is not stored (`@Inverse`, `when: 'read'`).
  The mark is a contract: it stands in `leyyo.manifest.json` (`model.inEvent`), and removing it
  breaks the subscribers that read the value.

- One outbox row per event something reads, written by every path (`insert`, `update`, `replace`,
  `upsert`, `setInternal`, the bulk jobs, cascades, `trash`, `remove`, `purgeTrash`).
  Consumers subscribe to the topics they need: `EntityWorker`, `EntitySearchFeeder`, the lookup
  listener and the ClickHouse mirror skip `record-created` and `record-updated`.
- Handlers check the shape of an event's data first (`entityEventCheck`); data of another shape
  is logged and skipped.

### Who read what

Off by default. A reader of reads declares it, for the entities where it matters (health records,
salaries, customers), and the repositories then write who read which records to the outbox:

```ts
entities.hook({ reads: {} }, { models: [Patient, Salary] });
entities.hook({ reads: { except: [Country] } }); // or every entity but some
entityContext.use({ address: () => caller.ip }); // where a read came from
```

- One event holds many reads (`{entity}.records-read`, `EntityReadsData`): `{ kind, ids, by, at,
address, permission, isolation, correlationId }`. `by.source` names the route
  (`GET /patients/:id`), `permission` is what `entityContext.use({ permission })` reads; core keeps
  no permission a call was let in with, so without that reader only a `raw` read names one
  (entity-t1189).
- What counts: `find`, `get`, `getMany`, `findBy`, `getBy` (`record`), `list`, `report`, `raw` and
  the same of `across()`. A list is one read with the ids it showed, never one per record. A record
  asked several times in one call is one read; one that was not found, or that the caller may not
  read, is none, and neither are `exists`, refs, lookups and the repository's own reads
  (entity-t1191).
- Never a value: of a filter only the names of its fields and whether there was a search text, as
  the email someone looked for is personal too (entity-t1190). The ids, the user and the address
  are personal data: say how long the reader keeps them.
- `await entities.withoutReads(() => ...)` leaves a route or a job out that shows the records to
  no one. `@IgnoreAudit('<reason>')` says the same as a mark: on an entity its ordinary reads are not
  kept (`raw` and `across()` still are, as they pass its isolation), on a method every read inside it
  (entity-t1256). It needs its reason, and stops the start on a class that is no entity and beside
  `@Audited` of `@leyyo/security-audit`: a change, an export or a secret shown is never left out
  (entity-t1257, entity-t1258).
- A read never waits for its trace. Reads are kept in the process and written together after a second
  (at once from 500 on; within the call on an edge host), and when the application stops
  (entity-t1192). A store that takes no write fails no read: they are tried again every 5 s, the
  newest 10,000 of an entity are kept, and lost ones are counted (entity-t1193).
- Reads that cannot be written are seen without the log. `entities.readsHealth()` tells per entity
  `{ waiting, oldestAgeMs, failedWrites, lost, isFailing }`, a hook with `readsHealth(health)` is
  called when a write fails, reads are lost or a write works again, and four metrics carry the same
  with the entity as their only label: `entity_reads_waiting`, `entity_reads_oldest_seconds` (both
  as of the last try to write), `entity_reads_write_failures_total` and `entity_reads_lost_total`. None
  tells an id, a user or a filter (entity-t1224 to entity-t1227).
- Two kinds of loss. A **known** one, past the 10,000 or at a stop while no store takes them, is in
  `lost`; when the process writes again, its next event says it too (`EntityReadsData.lost`), so the
  trail itself shows the gap. An **unknown** one is what a killed process still held, usually the
  reads of its last second: no count has it. Look for a pod that ended while its
  `entity_reads_waiting` was above 0; that last value is an estimate, not a count. This is a record
  of use, not a gate.
- The outbox collection is made by the schema step when a reader is declared; run it again
  (`leyyo run entity.schema`) when the first one appears.

## A delete that is refused

`onDelete: 'restrict'` on a relation (or a polymorphic parent) makes a caller's `trash` and `remove`
of the target ask whether a live record still names it, and fail with `RecordInUseError` (409)
when one does (entity-t1231):

```ts
@Relation(() => Bike, { onDelete: 'restrict' })
bike!: BikeRef; // on Rental: a bike with a rental is not deleted
```

- Only live records hold back; a trashed one, or the record itself, does not (entity-t1232,
  entity-t1233). The records of every isolation the target reaches count, also those the caller may
  not see, so the error names the relation, never the record behind it (entity-t1234).
- A missing record is still 404 and a stale revision still a conflict (entity-t1235). The check runs
  before the `beforeTrash` and `beforeRemove` hooks.
- The purge of trashed records and a cascade are never refused (entity-t1242).
- It costs one query per such relation on each delete, on the index `{field}.id` that
  `entity.schema` makes; run it after adding `restrict`. A list of refs (`isMany`) has no such
  index, so the query reads through the owners.
- Only the repositories of this service are asked. A target that another service owns fails the
  start (`leyyo.entity.restrict-not-local`, entity-t1240).
- In `repositories.transaction` delete the owners first, then the record: the check sees what the
  transaction deleted (entity-t1236), but not an owner it inserted. On SQL Server without
  `READ_COMMITTED_SNAPSHOT` the query may wait for the owners the open transaction has locked;
  delete the owners in a transaction of their own there.

**It is a check, not a foreign key**, and it holds the same on every store with transactions
(PostgreSQL, MySQL, SQL Server, Oracle, SQLite, MongoDB, Couchbase, Firestore, DynamoDB, Cosmos DB,
the memory store):

- Held: a record committed before the check refuses the delete. The query is a consistent one on
  every store; on DynamoDB that is a scan of the table, since its secondary indexes run behind.
- Not held: a record written between the check and the commit of the delete stays, naming a record
  that is gone (`?{id}` in a view, entity-t1241). No store refuses the delete by itself, the SQL
  ones neither: the ref is a value in the record, with no foreign key on it.

To close the gap, let the writer change the target in the same transaction. The delete holds the
revision its check read, so one of the two always notices the other: the delete asks again and is
refused, or the writer finds the record gone and rolls back (entity-t1243, run on PostgreSQL,
SQLite and the memory store):

```ts
await repositories.transaction(async (tx) => {
  await tx.of(Bike).update(bikeId, { status: 'rented' }); // a real change: an equal value writes nothing
  await tx.of(Rental).insert({ bike: { id: bikeId } });
});
```

## Records held back from deletion

A lawsuit or an audit needs records that would be deleted. The central application places a hold on
them; while it stands, `purgeTrash` leaves them and `remove` answers `RecordHeldError` (423)
(entity-t1260, entity-t1261). They may still be changed and marked deleted.

Turn it on with `{ "leyyo.entity.RecordHoldSettings": { "canHoldFromHub": true } }`; it is off by
default. Needs a transport on the hub of `@leyyo/core`.

```ts
// hold.changed, sent by the central application
{ placed: { id: 'h1', case: 'suit-1', entity: 'velo.sales.Order', ids: ['o1'], by: 'u1' } }
{ released: { case: 'suit-1' } } // every hold of the case; { hold: 'h1' } for one
```

- Without `ids` a hold is on every record of the entity; `isolation` narrows it
  (`{ tenant: 't1' }`, entity-t1262).
- Each hold counts by itself: a record of two cases stays held until both are released.
- **Until the holds are known, nothing is removed for good.** `remove` answers
  `RecordHoldsUnknownError` (503), and a purge asks for the list again first and waits for another
  round when the center does not answer (entity-t1263).
- A pod that was cut off may miss a hold until the next purge asks for the list; a `remove` in
  between does not see it.
- When the record a held one belongs to is removed, the held one is marked deleted instead and
  purged after the release (entity-t1264).
- Placing and releasing go to the audit trail (`auditSignal`: `record.hold`, `record.release`), told
  by one pod. The error never names the case.
- `recordHolds.isHeld(entity, id, isolation)` asks in code, `recordHolds.list(entity)` lists them.

## The erasure of a person

Say in each entity whose record it is, and what happens to it when that person asks to be forgotten:

```ts
@Entity('velo.sales.Customer')
class Customer {
  @Field('leyyo.core.PlainText') @DataSubject({ onErase: 'remove' }) id!: string;
  @Field('leyyo.core.PlainText') @Pii() name!: string;
}

@Entity('velo.sales.Order', { mode: 'historical' })
class Order {
  @Field('leyyo.core.PlainText') id!: string;
  @Field('object | undefined')
  @Relation(() => Customer)
  @DataSubject({ onErase: 'anonymize', values: { email: 'erased@example.invalid' } })
  customer?: { id: string };
  @Field('leyyo.core.PlainText') @Pii() email!: string;
}

@Entity('velo.sales.Invoice')
class Invoice {
  @Field('leyyo.core.PlainText') id!: string;
  @Field('leyyo.core.PlainText')
  @DataSubject({ onErase: 'keep', of: 'velo.sales.Customer', reason: 'kept for 10 years by law' })
  customerId!: string;
}

const report = await erasure.run({ id: 'r1', entity: 'velo.sales.Customer', person: 'c1' });
```

| `onErase`   | What happens                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------ |
| `remove`    | the record is removed for good                                                                   |
| `anonymize` | the field that names the person and every `@Pii` one are cleared, also one that holds such a DTO |
| `keep`      | nothing; `reason` is needed and stands in every report                                           |

- A personal field that is required needs a value in `values`; without one the start fails with
  the line to write (entity-t1274). So an anonymized record stays valid for its next update.
- The report has, per entity, how many were removed and anonymized and what was left: `kept`, `held`
  (see above) or `failed`, with ids. `isDone` is `false` while something is held or failed: run the
  same request again, it does only what is left (entity-t1268, entity-t1270).
- **`unlinked` names the entities nobody looked into**: they hold a `@Pii` field or a relation to
  the person and have no `@DataSubject`.
- What is no entity is added: `erasure.add('sessions', async (request) => ({ removed: 1, anonymized: 0, left: [] }))`.
- `isolation` limits it to one tenant; without it every one is searched (entity-t1269). An entity
  without the isolation named is left alone, as `failed`. It is a
  command of the system: the query filter and the field rules of a caller are not asked, so guard
  the route that calls it. Hooks run (`isSystem: true`); one that throws is a `failed` record.
- The copies follow: the caches are cleared, the search document and the lookups are written again
  from the events. The events of an erasure carry no old value and have `isErasure: true`, so a
  reader that keeps a history forgets the record too; events that still wait in the outbox lose
  their history values (entity-t1271).
- Not covered: values in events your own code writes, in logs, backups, and in what a consumer
  outside stored.
- From the central application: `{ "leyyo.entity.ErasureSettings": { "canEraseFromHub": true } }`
  (off by default). It sends `erasure.requested`, one pod does the work, and the report goes up as
  `erasure.reported`. What every entity would do goes up at the start (`erasure.declared`).

## Transactions and bulk updates

A write of a record with unique key documents or outbox events is a transaction of its own (the
record, its unique keys, its events); a write that is its record alone is one insert, or one
replace under the CAS it was read with. `repositories.transaction` puts the writes of several records into one (entity-778):

```ts
await repositories.transaction(async (tx) => {
  const order = await tx.of(Order).insert({ customer: { id: 'c1' } });
  await tx.of(OrderLine).insert({ order: { id: order.id }, sku: 'A-1' });
  await stock.update('A-1', { reserved: 1 });
});
```

- It runs on one record store (`{ store: 'reports' }`, else `main`). Every write a repository of
  that store makes inside the work joins it, through `tx.of(Entity)` or the repository itself;
  the work's value is returned (entity-t989).
- All or none: an error the work throws rolls back every write with its unique keys and its
  outbox events, so no lifecycle event, and nothing a reader would keep of one, leaves for a write
  that did not stay (entity-t990). Events leave only after the commit, as always: the relay reads
  the outbox.
- The `after*` hooks and the cache work of the writes run once the transaction committed, and never
  after a rollback (entity-t991, entity-t999).
- **Behaviour change (2026-12-25):** all cache clears of a commit run first, then the hooks, each in
  the order of the writes; before, a slow hook held back the clears behind it (entity-t1157). From
  the commit until its clear ended, the process that wrote reads the record, and its name in a
  relation, from the store (entity-t1158). Another process may read the old one until then.
- **Behaviour change (2026-12-25):** a write inside an open transaction of the database itself
  (`@Transactional`, `database.transaction(...)` of `@leyyo/sql`), which its record store joins, puts
  off its `after*` hooks and cache work to the commit of that transaction, and drops them when it
  rolls back; before, they ran as soon as the write returned (entity-t1155, entity-t1156). Reads by id
  go past the cache there, and a conflict is not tried again. It needs the `@leyyo/record` whose
  stores have `afterCommit`.
- Inside the work a repository of the store reads a record by its id through the transaction
  (`get`, `find`, `getMany`, the target of a relation), past the cache: a record written there is
  read as written, so an order and its lines go in together (entity-t992). Lists, reports and
  searches see only what is committed.
- **Behaviour change (2026-12-25):** `findBy` and `getBy` inside a transaction, of the repositories or
  of the database, use no cache: in `repositories.transaction` the record is found by its committed
  unique value and read as written; in an open transaction of the database both are as written
  (entity-t1159). A relation whose own store joined such a transaction is read past the caches too,
  also by a repository of another store (entity-t1160).
- A write the store refused inside the transaction (a taken id or unique value, a record changed
  meanwhile) ends it: it rolls back with that error, also when the work caught it; such a write
  is not tried again there. A write refused before it wrote (`RecordNotFoundError`, a
  `ValidationError`) may be caught, and the work goes on (entity-t993). A unique value the store
  reports only at its commit is still the `UniqueConflictError` of its field (entity-t994).
- A repository of another store cannot join: its write is the developer error
  `leyyo.entity.transaction.other-store` and everything rolls back (entity-t995). A store whose
  driver has no transactions is refused before the work runs
  (`leyyo.entity.transaction.no-transactions`, entity-t996); a write that joins after the work
  ended (not awaited there) with `leyyo.entity.transaction.ended` (entity-t997).
- A `repositories.transaction` inside another one joins it; there are no savepoints
  (entity-t998). Await the writes one after another. A store may run the work again after a
  transient conflict, as it does for a single write, so the work does nothing outside the store
  that cannot be done twice.

`repo.updateMany(filter, patch, options?)` is a bulk job: it changes the fields of `patch` in
every live record a list filter matches (checked as `list` checks it), each with a full `update`
of its own, so each record gets its rules, hooks, a new revision and its own
`{entity}.record-updated` (entity-t1000). It returns how many records were updated.

```ts
const count = await bikes.updateMany(
  { where: [{ name: 'category', op: 'eq', values: ['city'] }] },
  { discount: 10 },
);
```

- The filter needs a search text or a condition (`leyyo.entity.update-many.no-filter`), so no
  call changes every record by accident (entity-t1001).
- The ids are read first (`batchSize` at a time, 500 by default) by page token over the id, so a
  record that leaves the filter while they are read moves no other one out of reach
  (entity-t1028), then written one by one: a
  record that leaves the filter by its own change is written once, one gone or out of reach
  meanwhile is skipped. `pauseMs` and `signal` work as in the other bulk jobs (`BulkOptions`).
- On its own it is not atomic: an error ends the job and what was written before stays. Inside
  `repositories.transaction` every update joins it, all or none, the events too (entity-t1002,
  entity-t1003); keep such a set small, as the transaction stays open while it runs.

## Lifecycle hooks

Code that runs around a record's life, like the model events and observers of Laravel:
`beforeInsert`, `afterInsert`, `beforeUpdate`, `afterUpdate`, `beforeTrash`, `afterTrash`,
`beforeRemove` and `afterRemove` (`RecordHooks<T>`). They are
written in two places, and both run, the repository first:

- on the repository, as protected methods of the same names (`protected override
beforeInsert(order, ctx)`);
- in an observer class, `@EntityObserver(Order)`, whose methods have the same names. The container
  makes it once, so it injects services (`readonly mailer = inject(Mailer)`); it needs no
  `@Injectable`. Several observers of one entity run in the order they were defined.

```ts
@EntityObserver(Order)
class OrderObserver implements RecordHooks<Order> {
  readonly stock = inject(StockService);
  readonly board = inject(DispatchBoard);

  async beforeInsert(order: Order, ctx: RecordWriteHookContext): Promise<void> {
    if (!(await this.stock.has(order.sku, order.qty))) {
      ctx.issues.add('$.qty', new OutOfStockError({ sku: order.sku }));
    }
  }

  beforeTrash(order: Order, ctx: RecordBeforeHookContext): void {
    if (order.status === 'shipped' && !ctx.isSystem) {
      throw new OrderShippedError({ id: order.id });
    }
  }

  afterUpdate(next: Order, current: Order): void {
    if (next.status !== current.status) {
      this.board.refresh(next.id);
    }
  }
}
```

The entity class itself holds no hooks: a record is a plain object, not an instance of its class,
so a method on the class would have no record as `this` and no services; the repository and the
observers are made by the container.

**`before*` hooks** run inside the write and may refuse it: an error they throw reaches the caller
as it is, and nothing is written (no record, no event, no work of `alongside`).

- `beforeInsert(record, ctx)` and `beforeUpdate(next, current, ctx)` run after the derived fields
  and before every check: a change they make to `record` or `next` is what is validated, gets its
  refs and unique keys, and is stored. `next` is the whole record as it will be stored, `current`
  the record as stored now, `ctx.fields` the fields the write sets (an insert's given fields, an
  update's changed and cleared ones). A check of fields adds one error per wrong field to
  `ctx.issues`, thrown with the errors of the input pipeline as one `ValidationError` (422); a field
  the pipeline refused is left out (`ctx.issues.has('$.qty')`). `update`, `replace`, `change`,
  `merge` and the `upsert` of a record that is there run the update hooks; the `upsert` of a new
  one runs the insert hooks.
- `beforeTrash` and `beforeRemove` run in the store's transaction, on the record
  read there, after the query filter, the state (`actionsOf`) and the revision were checked. They
  get a copy: a change of it is not stored.
- `ctx.alongside((tx) => ...)` adds work to the write's transaction, after the record and its
  events, as the `alongside` option does: it commits or rolls back with the record.
- A write that is tried again (an `update` or a delete without a revision that met another write)
  runs its `before*` hooks again; they hold no outside work that must happen once.

**`after*` hooks** run once the write is committed and the cache is cleared, so they never see a
write that rolled back. `afterInsert`, `afterUpdate` and `afterTrash` get the
record as stored (`_revision`, `_trashId`); `afterRemove` the record as it was. An error is logged
(`an after hook of a record failed; the write stays`, with the entity, the id, the hook and who
threw) and never fails the write; the other hooks still run. `afterUpdate` is not called for an
update that changed no stored value. An after hook runs in the process of the write and is lost
with it: work that must not be lost (a mail, a call to another service, a notification) listens
to the lifecycle events of the entity (`{entity}.record-created`, ...; it declares itself their
reader, see "Lifecycle events"), which the outbox delivers at least once, or writes its own record with `ctx.alongside` of a
`before*` hook; a notification goes through the outbox with `ctx.notify` (see "Notifications").

### Notifications

`ctx.notify(recipients, notification)` of every hook sends a notification, as Laravel's
`notify()` (entity-23): a class per kind, extending `EntityNotification`, says on which channels
it goes (`channels`, `inbox` by default) and what each one sends (`toData`, or `render(channel,
recipient)` for a channel of its own shape). Each recipient may choose among them
(`recipient.channels`) and says where a channel reaches it (`addresses`). One delivery per
recipient and channel goes into the outbox (`NOTIFICATION_TOPIC`, keyed by its own id, so a
failing one holds no other back), with its content rendered at once.

```ts
class OrderShipped extends EntityNotification {
  readonly name = 'velo.shop.OrderShipped';
  override readonly channels = ['inbox', 'mail'];
  constructor(private readonly _order: Order) {
    super();
  }
  toData(): NotificationContent {
    return { orderId: this._order.id };
  }
}

@EntityObserver(Order)
class OrderNotices implements RecordHooks<Order> {
  async beforeUpdate(next: Order, current: Order, ctx: RecordWriteHookContext): Promise<void> {
    if (next.status === 'shipped' && current.status !== 'shipped') {
      await ctx.notify({ id: next.customerId, channels: ['inbox'] }, new OrderShipped(next));
    }
  }
}

notifier.use(new InboxNotificationChannel()); // and the channels of mail, SMS, ... packages
EntityOutbox.create()
  .configure({ handlers: [worker, notifier] })
  .attach(); // without a broker
notifier.listen(); // with a broker: the deliveries come from the hub
```

- In a `before*` hook the deliveries join the write's transaction: they go only when it commits
  and are never lost (entity-t963). In an `after*` hook they are written to the outbox when called,
  after the commit; a crash between the two loses them (entity-t964).
- `notifier` hands each delivery to the channel of its name, at least once; a channel not added is
  `leyyo.entity.notification-channel-missing`, which leaves the delivery in the outbox, and a
  second channel of a name `leyyo.entity.notification-channel-taken`.
- **Behaviour change (2026-12-25):** a delivery whose message may have gone although the channel failed
  is parked at once (`NotificationUncertainError`) and sent again only when it is unparked: an SMS
  or a mail whose recipient is `accepted` or `unknown` in the counts of its error, and without counts
  any timeout (504) but one of connecting (`op: 'connect'`). A channel says otherwise with
  `isUncertain(error)`; one that sends a delivery once by its id answers `false` (entity-t1163). With a
  broker (`listen`) nothing can park it: it is logged as an error and done (entity-t1164).
- A channel implements `NotificationChannel` (`name`, `send(delivery)`); `delivery.id` lets it send
  a delivery that comes twice once. `InboxNotificationChannel` keeps them in a collection of a
  record store (`leyyo_notification_inbox` of `main`): `list(recipient, { limit, offset, isUnread })`
  answers `{ items, pagination }` newest first, `countUnread`, `markRead` (entity-t965,
  entity-t966). A recipient sent with a kind is asked for with it, `{ id, kind }`; its id alone is
  the inbox of one sent without a kind.
  **Behaviour change (2026-12-25):** the id alone read the notifications of every kind before, so
  the user 42 saw and marked those of the customer 42. An application that sends kinds passes
  them to `list`, `countUnread` and `markRead` too (entity-t1133). `MemoryNotificationChannel` of `@leyyo/entity/testing` keeps what it was sent.

**Which writes run them.** The hooks follow the life of a record, not the repository's upkeep:

| Path                                                                                | Hooks                         | `ctx.isSystem`  |
| ----------------------------------------------------------------------------------- | ----------------------------- | --------------- |
| `insert`, `upsert` of a new record                                                  | `beforeInsert`, `afterInsert` | `false`         |
| `update`, `replace`, `change`, `merge`, `upsert` of a record                        | `beforeUpdate`, `afterUpdate` | `false`         |
| `trash`; a cascade of `onDelete: 'cascade'`                                         | `beforeTrash`, `afterTrash`   | `false`; `true` |
| `remove`; a cascade, `purgeTrash`                                                   | `beforeRemove`, `afterRemove` | `false`; `true` |
| `setInternal`, ref refreshes, owner marks, rollups, exchange fills, schema upgrades | none                          |                 |
| `encryptStored`                                                                     | none                          |                 |

The writes without hooks change no field of the record's own: they keep what the repository
derives (refs, rollups, exchange values, the schema shape, the protection of a value) or a field of another package
(`_auth`); a hook could not refuse them without leaving the data stale. They still leave their
`record-updated` event (`isSystem: true`). The trash and remove of a cascade or the purge
run their hooks per record; one that refuses them fails the job, which the worker tries again, so
a hook that guards callers checks `ctx.isSystem`. `ctx.trashId` names the trash of a `trash` and of
the `remove` of a trashed record.

## Reads across isolations

`repo.across(options?)` is a read-only view over the records of every isolation, or of those of
`isolations` (a name left out takes every value):

```ts
const fleet = rentals.across({
  isolations: [{ branch: 'velo-istanbul' }, { branch: 'velo-kobenhavn' }],
});
await fleet.list({ where: [{ name: 'batteryPercent', op: 'lt', values: [20] }] });
await fleet.find(id); // uuid ids; a counter or given id needs its isolation: find(id, { branch })
```

- `find`, `get`, `getMany`, `exists`, `list` (no search text) and `lookups`; no writes.
- Every call asks `permissionCheck` of `@leyyo/core` for `<entity FQN>:across` with no fallback:
  without a security hook, or without the permission, it fails with `AcrossDeniedError` (403).
- Every call is logged (`info`, `records are read across isolations`) with the entity, the read,
  the caller, the names of the isolations and how many ids; the ids and the isolation values only
  at `debug` (`the ids and isolations read across isolations`), since a given id can be personal
  data (an email) that the log does not know to mask (entity-t879). The query filter of the call still applies; trashed records are not read.
- A global entity has no isolation to cross (`leyyo.entity.across-global`).

An isolation value is never empty and never holds `::`, which joins the parts of a key: a call
with such a value fails with `IsolationMissingError`, an event or a job naming it reads nothing (entity-t186, entity-t756).

## Encrypted fields

`@Encrypted()` stores a field encrypted and authenticated by `@leyyo/protect` (an optional peer;
leyyo/protect-mono): every write protects its value (any JSON) with the nested purposes `entity`,
`record`, the entity FQN and the field (a chain: no FQN with dots makes the purpose of another
entity, field or kind of payload), for an isolated entity one more per isolation value
(`tenant=t1`; a value too long for a purpose goes in as its SHA-256, `tenant#sha256=<hex>`,
entity-t726) and last the record id (`id=42`), so a payload moved to another record of the same
tenant fails to read (entity-t955); every read unprotects it. An older payload is still read and
gets the full chain at the record's next write or from `encryptStored`: one without the record id
(written 2026-12-02 to 2026-12-18, entity-t956); until then such a payload can still be moved
between records of the same tenant. A payload of any other purpose, also the one dotted text
`entity.<entity FQN>.<field>`, is refused (entity-t725). A computed lookup key
(`@Entity(fqn, { lookup: { name: { from: ['first', 'last'], compute: (d) => ... } } })`) gets the record without its `@Encrypted` and
`@Secret` fields, and in a search lookup without any private field, since lookups go into other
records, caches and search documents in clear (entity-t727). The store and the cache hold only the payload; records in
memory, views, hooks and upgrades see the clear value.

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

ProtectEntity.create().configure({ store: 'main' }).attach(); // @leyyo/protect, @leyyo/protect-entity
```

- A payload copied to another field, entity or tenant fails to read (`ProtectedPayloadInvalidError`
  of `@leyyo/protect`), and so does a stored value that is not a payload (a record written before
  the field became encrypted). A read does not take such a value as clear: the store would then
  decide what the record holds, unauthenticated. The refusal is logged as an error with the field
  and what to do (`encryptStored`), at most once a minute per field.
- **A field with stored values that becomes `@Encrypted`.** Deploy it with
  `@Encrypted({ acceptsClear: true })`, run `encryptStored` (below), then deploy without the
  option. While it is on, a stored value that is not a payload is read as it is, so `get`, `list`
  and `update` of the old records go on working; every write encrypts, a payload that does not
  open is refused all the same, and a record with a clear value is not cached. It is a hole on
  purpose, so it is off by default and never silent: the application warns at every start, and
  with the count of the clear values it read (at most once a minute per field). A search by a
  field that is also `isSearchable` finds the old records only once `encryptStored` indexed them.
  Let every pod run the new version before `encryptStored`: an older one reads and writes the
  field without encryption (entity-t1122).

  ```ts
  @Encrypted({ acceptsClear: true }) // until encryptStored() went through every record
  iban!: string;
  ```

- **Behaviour change (2026-12-24):** a `list` (also `listInternal` and the list of `across()`) no
  longer fails because one of its records holds a value it cannot open: the field is left out of
  that record, and the ids and fields are logged as one error per page. `get`, `find` and a write
  of the record itself still throw (entity-t1121).
- **Behaviour change (2026-12-25):** one record that cannot be read (such a value, or an `upgrades`
  function that throws) spoils nothing else. `getMany` answers `undefined` for it, a list leaves
  out a record whose upgrade throws, both logged as an error with the ids; `get` and `find` throw
  its error, but no longer to the callers of other records read in the same tick (entity-t1136,
  entity-t1137). A bulk job (reference refresh, exchange, rollups, `upgradeStored`, `reindex`) goes
  on past it: a field that does not open stays as stored and out of the event, a record that cannot
  be upgraded is left as it is and logged (entity-t1138). A job that one event starts (the owners of
  a deleted record, the refs, the stored rollups of the worker) handles every other record, of
  every owner, and then fails with `BulkUnreadableError`, so the event is tried again and then
  parked: nothing else would come back to the record, and the child of a removed parent would stay
  for good (entity-t1151, entity-t1152). A record of a newer schema still fails
  its list: it says that an older deploy is running.
- `await repo.encryptStored(options?)` protects those values in place after a field became
  `@Encrypted`, with the purposes a write uses, in every isolation, trashed records included, and
  returns how many records changed (entity-t910). It also binds an older payload to its record
  (entity-t911, entity-t956) and adds the blind index a searchable field lacks (entity-t959). Each record goes in a transaction of its own
  under its CAS, `_revision` raised, the cache cleared and a `record-updated` event left
  (`isSystem: true`, no `fields`: the clear values did not change; entity-t912); `updatedAt` stays
  and no hook runs. `null`, missing values and payloads stay. A value of the form of a payload
  that opens with no purpose of the record (copied from another tenant) stays too and is logged
  by its field, never its value (entity-t911), and so does one whose key is revoked or unknown;
  since 2026-12-24 such a field no longer ends the run: the other fields of the record and the
  records after it are protected and indexed (entity-t1123). No store condition tells a payload from a clear
  value, so the job reads every record with a value in such a field and no worker event asks
  for it: run it once after the deploy, or start the worker with
  `new EntityWorker({ encryptsStored: true })` for that deploy, which runs it in the background
  in every pod that starts (entity-t913), or at the worker's ticks on an edge host or under a
  platform cron (entity-t1068). A job ended by its `signal` can be continued: give
  `encryptStored({ signal, progress })` the same `BulkProgress` object (`{ count: 0 }` at first)
  again and it reads on after the last record it handled, with `progress.count` the records
  changed over every run (entity-t1069); `reindex` takes it too.
- `@Encrypted({ isSearchable: true })` finds the field by equality without holding it in clear
  (protect-45): every write keeps a blind index of the value in the internal field
  `_blind.<field>` (an HMAC-SHA256 of its JSON text under a key of the ring, `Protector.blind`,
  narrowed by `entity`, `blind`, the FQN, the field and the isolation values, never the record
  id), and a list filter `eq`, `in`, `not-eq` or `not-in` of the field looks for the indexes of
  the given values under every key not revoked, so records indexed before a rotation are found
  (entity-t957, entity-t959). `null` and `undefined` filters read the field; other operators, a
  sort, a group and a filter across isolations are `FilterFieldError` (entity-t958). The index is
  never in an answer, and `setInternal` cannot write `_blind`. Equal values have equal indexes,
  so the store shows which records of a tenant share a value: keep it to values of many possible
  texts (an e-mail address, a national id), and write them in one spelling (trimmed, lower case)
  before they are stored, as the index is of the exact value.

  ```ts
  @Field('leyyo.core.PlainText')
  @Encrypted({ isSearchable: true })
  email!: string;

  await customers.list({ where: [{ name: 'email', op: 'eq', values: ['ada@velo.example'] }] });
  ```

- The field is never `@Filterable`, `@Sortable`, `@Unique` (or in the `with` of one), `@Search`,
  `@InLookup`, a relation, an enum, a polymorphic relation, an exchange amount, `@DateParts`, a
  system or an isolation field: `leyyo.entity.encrypted-field` when the entity is verified (entity-t137, entity-t589). A lookup
  function, a derived field or an event written from the clear value copies it out in clear; keep
  them on fields that are not secret.
- Without data protection set up (`@leyyo/protect` loaded with a key store), the record store host
  refuses to start and the repository its first use: `leyyo.entity.encrypted-without-protection`.
- `null` and missing values are stored as they are.

## Fields computed on read

`@Derived(compute, { from, when })` computes a field from others. `insert`, `always` (the
default) and `if-empty` store the value; `read` never does: the field is computed while an answer
is made, only when the answer holds it (the whole record, or `fields` naming it), from its `from`
fields, which a list reads for it even when `fields` names the computed field alone.

```ts
@Field('number | undefined')
@Derived((d) => yearsSince(d.birthDate), { from: ['birthDate'], when: 'read' })
age?: number;
```

The field is `@ServerSet`: a value of it in a write body is ignored, and documents mark it
`readOnly`, so a request schema leaves it out (entity-t847); every `@Rollup` field is too. With
`@Filterable` or `@Sortable` the entity fails its
check (`leyyo.entity.invalid-derived`), as the store has no value to filter or sort by; a compute
that throws leaves the field out of that answer, with a warning (entity-828, entity-t832).

`from` is the developer's word: a value is computed again only when a field of it changes, so a
field `compute` reads but `from` does not name leaves a stored value stale when it changes, without
an error. On a developer machine and in tests `compute` runs on a proxy that records the fields it
reads; a field of the entity read but not named (other than `id` and the field itself) is
`leyyo.entity.derived-undeclared`: thrown in tests, written to `.TODO.md` and logged on a developer
machine, where the value is still computed. On a server `compute` runs on the record as it is, at
no cost (entity-870, entity-t869). The fields are not taken from the source of `compute`: a parser
misses computed keys (`d[name]`), helpers and bundled code, while the proxy sees every read.

## Parts of other packages

A package adds typed fields to an entity it does not own with `@EntityPart`: a class with field
decorators, put under a path of the entity. The entity's code does not change.

```ts
@EntityPart(FQN, { of: Part, at: 'extensions.doorEng' })
export class DoorEng {
  @Field('leyyo.core.Integer')
  @Filterable()
  widthCm!: number;

  @Field('object | undefined')
  @Relation(() => FireRating)
  rating?: Ref<FireRating>;
}
```

- **Names.** A field is named by its path everywhere: `extensions.doorEng.widthCm` in a filter, a
  sort, `fields`, a report, an index and an error. `from` and `with` name fields of the part, and
  the `compute` of `@Derived` gets the part, not the record.
- **Decorators.** `@Relation`, `@Enum`, `@PlainId`, `@Filterable`, `@Sortable`, `@Immutable`,
  `@Unique` and `@Derived` (each `when`) work as on the entity. Another decorator of an entity's
  fields (`@Encrypted`, `@DataSubject`, `@IgnoreHistory`, `@MaskHistory`, `@KeepHistory`, `@FileRelation`, `@Rollup`, ...) fails, as do `inRef`,
  `isCode` and a parent relation: they are never without effect. Every decorated field has its
  `@Field`.
- **A part may be missing.** Its required fields count only in a record that has it.
- **Writes.** On the way to the parts every key is written on its own: `update` and `replace` leave
  the parts and keys they do not name, `null` removes one. The value of a part itself is replaced
  whole; `merge` changes single fields of it. An immutable field refuses to be left out of a part
  that is written again, and the part with it cannot be removed; adding the part to a record sets
  it.
- **Other keys on the way** (`extensions.version`) are kept as they are, without a check.
- **Order.** The module of the part is imported before anything reads the entity: its `EntityApi`,
  its controllers and resolvers, a DTO mapped from it. A part that comes later is
  `leyyo.entity.late-part`, never left out in silence. So the entity class lives in a module of its
  own, apart from its `EntityApi`.
- **The entity** may declare the property's type (`extensions?: Extensions`), without decorators.
- **Indexes.** Each filterable or sortable field of a part has its index, like the entity's own;
  a store has a limit (64 in MongoDB and MySQL), and `entitySchema.plan()` lists them all.
- **Events and history** know the top-level field: `record-updated` says `extensions`, and a history
  carries its whole value, without the `@Secret` fields of the parts and protected as one payload
  when a part has a `@Pii` field.
  A key on the way that no loaded part declares has no marks, so its value goes in clear.

## Quantities in units

`@Units(kind)` stores a quantity with its value in every unit of its kind, as a `UnitDimension`
of `@leyyo/entity-types` (entity-654): like `@Exchange` without a day of rates, since units convert
at fixed factors. Clients write the unit and the quantity; the repository adds `values` on every
write of the field, so a list or a report filters, sorts and sums one unit
(`weight.values.kg`) whatever unit each record was written in.

```ts
@Entity('velo.shop.Parcel')
class Parcel {
  @Field('object')
  @Units('weight')
  weight!: UnitDimension<WeightUnit>;
}

await parcels.insert({ weight: { unit: { id: 'lb' }, quantity: 1 } });
// weight: { unit: { id: 'lb' }, quantity: 1, values: { mg: 453592.37, g: 453.59237, kg: 0.45359237, t: 0.00045359237, oz: 16, lb: 1 } }
```

- The kinds and their units are literals of `@leyyo/entity-types`: `weight` (`WeightUnit`: `mg`,
  `g`, `kg`, `t`, `oz`, `lb`), `length` (`LengthUnit`: `mm`, `cm`, `m`, `km`, `in`, `ft`, `yd`,
  `mi`), `volume` (`VolumeUnit`: `ml`, `cl`, `l`, `m3`, `us-fl-oz`, `us-gal`, `imp-gal`) and
  `area` (`AreaUnit`: `mm2`, `cm2`, `m2`, `ha`, `km2`, `sq-in`, `sq-ft`, `acre`). The inch,
  foot, yard, mile and pound are those of the international agreement of 1959.
- `unitTable` converts at the same factors (`unitTable.valuesOf('weight', 'kg', 2)`). A value is
  rounded to 12 significant digits, so a conversion leaves no floating point noise; the value of
  the unit written is the quantity as given (entity-t948, entity-t951).
- A unit that is not of the kind, or a quantity that is not a finite number, is
  `InvalidUnitError` (422, entity-t949). Input for `values` is ignored.
- A kind that is not a `UnitKind`, and `@Units` on an exchange amount, a relation, an enum or a
  file, are the developer error `leyyo.entity.invalid-units`; an `@Encrypted` field is never
  `@Units` (`leyyo.entity.encrypted-field`) (entity-t950).

## Traits

What kind of model an entity is (entity-824): `entityMeta.of(cls).traits` lists the traits written
in `@Entity({ traits })` and those derived from its fields; a plain entity has none. Only a trait
that changes what runs is written:

- `immutable` (entity-825): records that are never changed or deleted, such as a ledger or an
  audit log. The repository refuses `update`, `replace`, `upsert`, `trash` and `remove`
  (`leyyo.entity.immutable`), the entity has no trash, and `@leyyo/entity-http` and
  `@leyyo/entity-graphql` serve no route or mutation that changes or deletes a record. Its
  relations keep their refs as written (`mode: 'historical'`, `onDelete: 'keep'`); a `current`
  ref or a `cascade` would change the record (`leyyo.entity.invalid-traits`).

Derived:

- `tree`: the entity has a `parent` relation to itself.

`traits` takes only the written ones, each once, and an immutable entity cannot ask for
`softDelete: true` (`leyyo.entity.invalid-traits`).

## Rollup fields

`@Rollup(() => Target, { via, where, fn, name })` is one value of the records of another entity
that point to this one (Airtable's rollup and count fields): how many (`count`), or the `sum`,
`avg`, `min` or `max` of one of their fields. It is computed while an answer is made and never
stored.

```ts
@Entity('velo.catalog.Catalog')
class Catalog {
  @Field('number | null | undefined')
  @Rollup(() => Product, {
    via: 'catalog',
    where: [{ name: 'isActive', op: 'true' }],
    fn: 'avg',
    name: 'price',
  })
  activePriceAvg?: number | null;
}
```

- `via` is a `@Filterable` relation of the counted entity to this one (one record, not a list),
  `name` a `@Filterable` field of it; `where` is a filter's conditions, without a sort. Anything
  else fails the entity's check (`leyyo.entity.invalid-rollup`).
- A page is computed with one report of the counted entity per rollup field, grouped by `via`
  over the page's ids, never a read per record; the report runs through the counted entity's
  repository, so its field and record rules hold.
- `views(docs)` answers every rollup of a whole record and those a cut record (`pick`) names;
  `views(docs, { rollups: [] })` answers none for whole records, which the list routes of
  `@leyyo/entity-http` pass, so a list computes a rollup only when `fields` or a view names it,
  and a read by id answers all of them.
- A record no counted record points to gets `0` for `count` and `null` otherwise. A rollup on
  read can be neither filtered nor sorted by (entity-829, entity-t834 to t836).

### Stored rollups

`when: 'always'` stores the value in the record (entity-830), so a list filters and sorts by it
without computing it:

```ts
@Field('number | undefined')
@Filterable()
@Rollup(() => Member, { via: 'team', where: [{ name: 'isActive', op: 'true' }], fn: 'count', when: 'always' })
activeCount?: number;
```

- An insert writes `0` for `count` and `null` otherwise; a write body never sets the field.
- A stored rollup is a reader of every lifecycle event of the entity it counts, in the service of
  the rollup. Every lifecycle event of the counted entity carries `rollupOwners`, the ids its `via` points
  to before and after the write. `EntityWorker` hears those topics and computes the rollups of
  those records again, the whole aggregate from the store (`repo.rollupIn`), and writes the ones
  that changed as a system write (`repo.refreshRollups`). A move writes both the old and the new
  owner; an update that touches none of `via`, `name` and the `where` fields writes nothing; two
  writes at once end with the last count.
- The aggregate runs in the isolation of the counted record, without the filters of a call.
- Records stored before a rollup was added get it when a worker starts: `repo.requestRollups()`
  finds a live record without the value and writes `entity.rollup-outdated`, and one worker fills
  them (`repo.fillRollups`).
- The counted entity may be served by another service, like a relation's target (entity-830,
  entity-t868): a rollup reads its values from the entity's source in `lookupSources`, its
  repository here, else its remote (`lookupSources.remote(Player, inject(PlayerRemote))`), whose
  service answers `POST .../rollups` of `@leyyo/entity-http` (services only, entity-t867). The
  counted service does not know the rollup, so its application declares the reader
  (`entities.hook({ lifecycle: {} }, { models: [Player] })`), or its writes leave no event and the
  stored value stays as it was. The
  lifecycle events of an entity carry the ids of each `@Filterable` relation to one record,
  before and after the write (`rollupOwners`), so the owner's worker knows whom to count again
  without the counted service knowing its rollups. Across services the count is a system read:
  the counted service's rules per caller do not apply. A stored rollup without a source is warned
  once and left as it is; a read-time one is `leyyo.entity.no-rollup-source`.
- An immutable entity stores no rollup, and
  `insert` and `if-empty` of `@Derived` mean nothing for a rollup (`leyyo.entity.invalid-rollup`,
  entity-t843 to t845).

## Internal fields

`repo.setInternal(id, '_auth', value)` writes a field of another package on a live record (the
record ACL of `@leyyo/security`, written only by the ACL service); `undefined` removes it. Callers
never set a `_` field (`FieldNotWritableError`), `update` and `replace` keep it, views never show
it (entity-t334). The dates and users of the change and the hooks stay as they are; the revision moves on.

## Collections and indexes

Collections and indexes are created by a command, never on connect (entity-t752, entity-t147): `leyyo run entity.schema` (a
task of `@leyyo/core`; the application starts with its connections open, nothing serves) runs
`entitySchema.apply()`, which calls `ensureCollection()` and `ensureIndex(...)` of the entity
stores for what every repository needs. Run it as a deploy step, before the new version writes.
In `development` and `test` the start runs it too, after the stores opened (`EntitySchemaHost`;
`ENTITY_SCHEMA_ON_START`, else `SCHEMA_ON_START` of `@leyyo/core`; entity-t559).
A record store attached, or a repository made, in a later bootstrap hook or in a ready hook gets
its schema in a late pass of the same start (at `ready` and at `verify`, only what no pass before
made); a repository whose store is still not attached at `verify` stops the start
(`leyyo.record.store.not-found`). What comes while the application runs gets no schema: its
first use logs the developer warning `leyyo.entity.schema.late.source`, whose `fix` is
`await entitySchema.apply({ stores: ['archive'], onlyNew: true })` after the attach (entity-t1087).

- On DynamoDB every new index waits until the other processes that write the table know it
  (`indexRefreshMs` of `@leyyo/document-dynamodb` and up to 5 s: 65 s by default), also on a new,
  empty table. The store takes concurrent calls (`capabilities.hasConcurrentIndexes`), so `apply`
  makes its collections in turn and then asks for all their indexes at once, and the waits overlap:
  68 s for four indexes and 69 s for ten on empty tables of DynamoDB Local (261 s and 652 s
  one by one). DynamoDB itself still builds the indexes of one table in turn, which may take
  minutes each (not measured on AWS), so many new indexes on one table may outlast the 10 minutes the
  start or the schema task gives the schema; the next run goes on with what is missing. When some
  fail, the others are made first and a `MultipleError` names the failed ones (`failed`:
  `brands.ix_brands_country_id`); an index that is ready costs two reads, so the next run makes
  only what is missing (entity-t1095). Every other store gets one index after the other. On a developer machine, where one process writes the tables, set
  `DOCUMENT_DYNAMODB_INDEX_REFRESH_MS=20`; with more writers every one of them needs the same value.
- Every entity with a repository is planned, also when nothing has asked for its repository yet:
  `plan` first makes every `@Injectable` subclass of `Repo` the container has not made
  (`repositories.makeDeclared()`), so a lazy repository needs no `@Injectable({ eager: true })` to
  get its collection (entity-t858). A repository made with `new` counts once it is made, at
  import (`export const bikeRepo = new BikeRepo()`); an entity without any repository (one read
  through `lookupSources.remote`) has no collection here.
- Every start makes them too, in every environment, at bootstrap after the stores opened
  (`EntitySchemaHost`), also in `staging` and `production` where the start plans no schema: the
  check of `EntityControllerHost` and the routes find a lazy repository as on a developer machine
  (entity-t865).
- In a run of `leyyo run entity.schema` or `leyyo run core.schema` (with its step `entity`) that
  changes the schema, `EntitySchemaHost` applies the plan at bootstrap, right after the stores
  opened (`entitySchema.applyEarly()`), and the task then makes only what a later bootstrap hook
  attached and prints what was ensured (entity-t856, entity-t857, entity-t1102). A package whose bootstrap hook reads its own collection
  orders that hook after the host (`@OnBootstrap({ after: [EntitySchemaHost] })`), so the deploy
  step finds the collection made on an empty schema: the key ring of `@leyyo/protect-entity` reads
  `leyyo_entity_protection_keys` this way. `--dry-run` makes nothing, so such a hook still finds an empty schema.

```bash
leyyo run entity.schema --dry-run     # prints the plan, changes nothing
leyyo run entity.schema               # creates what is missing, prints what it ensured
leyyo run entity.schema --store main  # only that record store (repeatable)
```

- The record collection of each repository: a unique index per `@Unique` field where the store
  enforces them (`capabilities.hasUniqueIndexes`): the isolation, the field and its `with`
  fields, partial on "not trashed" (`_trashId` missing); an index per filterable or sortable field,
  isolation first (not for lists, objects (`object`, a map, a DTO; entity-t1170) and `@I18n` fields), and per nested ref whose every hop is
  `@Filterable` (`brand.country.id` when `Product.brand` and `Brand.country` both are, the
  country in the brand's ref; entity-t884); one per related id the workers look owners
  up by (`brand.id`); and for an entity with soft delete one for the purge (`purgeTrash`:
  `updatedAt`, `id`, across isolations, partial on the records marked deleted).
- The outbox (`leyyo_broker_outbox`) by time; a collection shared by several entities appears once. There is
  no collection of trash records (until 2026-12-23 `trashes`, which may be dropped).
- An ordinary index holds the whole value, and databases limit it (about 2.7 KB in a B-tree of
  PostgreSQL): a longer value of a filterable or sortable field refuses the write. Bound such a text
  (`@MaxLength`), and don't list a field of type `unknown` that may hold a large object: its type says
  nothing, so it gets an index. Filters and sorts on a field inside an object (`ext.code`) work
  without an index, by a scan. Versions before 2.0.152 made an index of the whole object; `apply`
  drops nothing, so drop it by hand (`ix_<collection>_<isolation>_<field>`).
- Names are `ix_<collection>_<fields>` and `ux_<collection>_<fields>` in snake_case
  (`ux_products_tenant_id_code`); a name over 63 characters is cut and ends with a hash of the
  whole, so it never changes (entity-t143). An existing index is left as it is.
- `inspect()` of a store collection says what exists of it, `{ hasCollection, indexes }`, read
  from the database's catalog without creating anything (PostgreSQL, MySQL, SQL Server, Oracle,
  MongoDB), or `undefined` where the store cannot tell; the record layer
  (`@leyyo/record`) checks it at `start`. The memory store answers `undefined`, or, with
  `.strictSchema(true)` of its setup, what `ensureCollection` and `ensureIndex` made.
- Unique values (`@Unique`): where the store enforces unique indexes (MongoDB, PostgreSQL, MySQL,
  Oracle, the memory store) the unique index keeps them, and a write that breaks one fails with
  `UniqueConflictError` of its field (`{ entity, field }`, never the value, entity-t755; a front end shows it
  under that field, so "this e-mail is taken" needs no async validator); `findBy` reads with a query on the field (and on its `with`
  fields: `findBy('slot', 's1', { group: 'g1' })` for `@Unique({ with: ['group'] })`). Elsewhere
  (Couchbase, Firestore, DynamoDB, Cosmos DB, SQL Server) the repository keeps a key document per
  value in the record collection, in the transaction of the write. **Run `leyyo run entity.schema`
  before the service writes**: a store with unique indexes takes duplicates while the index is
  missing, and the repository cannot tell (the stores list no indexes), so the run fails later,
  when the index cannot be made over the duplicates. Key documents left from an earlier version
  are no longer read and can be removed.
- List indexes: `entitySchema.useListPaths(owner, paths)` adds list fields that a package queries
  on every record (the token lists of the record ACL, which `@leyyo/security-entity` would add); each
  record collection then gets an index over the elements of each (`StoreIndex.isList`): GIN on
  PostgreSQL, a multi-valued index on MySQL, a multivalue index on Oracle, multikey on MongoDB;
  nothing on SQL Server, Couchbase (not yet), Firestore, DynamoDB and Cosmos DB.
- `entitySchema.plan()` returns the plan and `entitySchema.format(plan)` prints it, for a test or a
  check of the application.

## List filters

`repo.list(request, window)` and `repo.report(...)` take the `FilterRequest` of a caller as it is
(`{ query, where, orderBy }`, the leyyo rule `pag`) and check it first. A condition names a
`@Filterable` field (a sort a `@Sortable` one) and takes only the operators and values of the
field's `@Field` type:

| Type of the field                                    | Operators (each with its `not-`)                                                   | Values                   |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------ |
| every type                                           | `eq`, `null`, `undefined`                                                          | of the type              |
| text (`string`, `leyyo.core.PlainText`, a date, ...) | `gt`, `gte`, `lt`, `lte`, `between`, `in`, `starts`, `ends`, `matches`, `contains` | texts                    |
| number (`number`, `leyyo.core.Integer`, ...)         | `gt`, `gte`, `lt`, `lte`, `between`, `in`                                          | numbers                  |
| boolean                                              | `true`, `false`                                                                    | booleans                 |
| array (`string[]`, a list of DTOs)                   | `includes`, `intersects`, `empty-array`                                            | texts, numbers, booleans |
| object (`object`, a DTO)                             | `exists`                                                                           | the keys, as texts       |

- A part of `where` may be a group, `{ or: [condition, condition, ...] }`: the parts are joined
  with AND, the conditions of a group with OR; two conditions at least, no group in a group, its
  conditions counted against the limit of 50 (entity-t817, entity-t818). `report` takes
  conditions only.
- The type is read from the `@Field` types of the entity and of the DTOs on the path
  (`address.city`, `parts[].qty`); a date is text (ISO 8601), and the `null` and `undefined` of a
  nullable field are left out (`leyyo.core.Integer | null` is a number).
- A literal or an enum type (`defineLiteral`, `defineEnum`) has the type of its values: a literal
  of texts takes the operators and values of a text.
- A relation or an enum field is filtered as it is stored, its ref: the field is an `object`
  (`array` for a list: `makers empty-array`), its `id` has the type of the target's `id`
  (`maker.id eq 'm1'`; an enum's is text) and the nested relations and enums of the ref
  follow (`maker.country.id`, `makers[].country.id`); a list needs `[]` in its path.
- A field whose type is not known (`unknown`, a union of several types, a path below an `object`
  field, a path below a ref that the ref does not hold) has its values checked only:
  texts, finite numbers or booleans, of one type for the ordered operators.
- `matches` takes a `*` `?` pattern of at most 100 characters; a regular expression (`/.../`) only
  on a field of `@Filterable({ isRegex: true })`, and only of a subset that every engine matches
  in a time linear in the text (entity-t720, entity-t721): literal characters, `.`, `\d` `\w`
  `\s` (and `\D` `\W` `\S`), punctuation after a backslash, classes (`[a-z0-9_]`, `[^,;]`), one
  repeat after a character (`?`, `*`, `+`, `{n}`, `{n,}`, `{n,m}`, numbers up to 100), `^` first
  and `$` last. No groups, alternatives (`in` lists values), backreferences, lookarounds, lazy
  or possessive repeats; one of `*`, `+`, `{n,}` at most, and only after a leading `^`; `?` and
  `{n,m}` vary in at most 16 ways together; at most 100 characters per match besides the `*`.
- The JSON Schema of a `@Filterable` field says how a list filters it, so a front end builds the
  filter row of a list from the schema: `x-leyyo.filter: { ops, isFavorite?, isRegex? }`, `ops`
  the operators of its type above (left out when its type does not say them),
  `@Filterable({ isFavorite: true })` puts it in the filter row by default, `isRegex` says
  `matches` takes a regular expression. A field without `@Filterable` has no `filter`: it is not
  filterable. A DTO mapped from the entity says the same (entity-t810).
- `@InList` and `@Sortable` write `x-leyyo.list: { isDefault?, isSortable? }` the same way, so a
  front end knows the default columns and the sortable fields of a list (entity-t812).
  `/^AB-\d{1,4}$/`, `/^al.*$/` and `/err/` pass; `/(a+)+b/`, `/a*a*a*b/`, `/^(al|ga)/` and
  `/a+b/` are `InvalidFilterError` (`*a*b*` is the pattern for the last). In the process such an
  expression runs as a state machine, never on the engine of JavaScript (entity-t721). The subset is
  `linearPattern` of `@leyyo/document`. An accepted expression the store still stops at its own
  limit (MongoDB's `match limit exceeded` against a very long text, `StoreRegexLimitError` of the
  adapter) is `InvalidFilterError` too, in `list` and `report` (entity-t747, entity-t748).
- The name of a sort key and a path of `fields` (`selectOf`) are field names like a filter's:
  dotted letters, digits and `_`, at most 200 characters; anything else is `InvalidFilterError`
  or `FilterFieldError` (422), never a developer error (entity-t722).
- At most 50 conditions, 1000 values of one condition and 10 sort keys. Any mistake is
  `InvalidFilterError` (422) with the problem (`level is a field of type number: it takes no
starts`); a field that is not filterable or sortable is `FilterFieldError`. The window is
  corrected, never refused: `limit` 1–100 (20 when missing), `offset` 0–10 000 (entity-t338).
- A list counts its matches next to its page (`find` and `count` together), which on a large table
  costs more than the page. `repo.list(request, { shouldCount: false })` (`?count=false`, the
  leyyo rule `pag.7.4`) leaves the count out: it reads one record past `limit` and answers
  `pagination: { limit, offset, more }`, without `total` (entity-t885); for lists that page
  forward. A search text without a sort answers `more` too, from its matches.
  `repo.report(request, { shouldCount: false })` answers `more` in place of `total` the same way
  (entity-t946); a report takes no page token.
- Lists page by page tokens, as Google's AIP-158 says (the leyyo rule `pag.7`, entity-36): an
  offset makes the store skip every record before it. Every list that has more records answers
  `pagination.nextPageToken`, counted or not (entity-t939); `repo.list(request, { pageToken })`
  reads the page after it by keyset over the sort, after the place of the last record in the
  order of the store (`StoreQuery.after` of `@leyyo/record`). The last page has
  no token. The order always ends with the id, also without an `orderBy`; across isolations
  (`across().list`) of an entity whose ids repeat in each isolation (`counter`, `given`) the
  isolation ids follow it, so a token names one record (entity-t1029). The bulk jobs that go over
  every record (`reindex`, `encryptStored`, `refreshRefs` of a list of ids) read their pages the
  same way, never by offset (entity-t1027). A page read by a token is never counted (`{ limit, offset: 0, more, nextPageToken? }`)
  and runs on every store (entity-t928, entity-t929).
  - The id is always the last key, the tie-breaker of equal values, so every list is sorted by it
    after the asked sort (by the id alone without one), and a token always points to one place.
  - The token is opaque: base64url JSON of the sort it was made for, a hash of its filters and
    search, the stored values of its keys in the last record of the page and the key of that
    record. A token that is not
    one, one of another sort, of other filters or another search, `pageToken` with an offset other
    than 0, `pageToken` with a search ordered by relevance (a text without a sort) and `pageToken`
    on `report` are `InvalidPageTokenError` (400, entity-t930, entity-t931, entity-t940).
  - It is not signed: it holds only values of fields the caller may sort by and the id and
    isolation of that record, and a sort on a field
    the caller may not see is refused before the token is read (`FilterFieldError`), so a token,
    even a system's or a hand-written one, never reaches a hidden field (entity-t933, entity-t934).
  - A key holds a text, a number, a boolean, `null` or nothing (a missing field): the pages go on
    past such records in the order the store gives them (entity-t932, entity-t1126). A key that
    holds a list or an object gives no token.
  - **Behaviour change (2026-12-25):** a page that ends with a record without a value in a sort key
    gives a token now; before, the records after it were never reached. A token written by an
    earlier version is refused with `InvalidPageTokenError`, so a client in the middle of a list
    during the deploy starts again at the first page (entity-t1127).
  - A search ordered by relevance pages by offset and gives no token.
- The field rules of `@leyyo/security` apply (`fieldGuard.viewerOf` of `@leyyo/core`, asked once
  per call): in a caller's call (HTTP, GraphQL, WebSocket, gRPC, MQTT, or one with a token) a
  filter, a sort, a report group, value, condition or column on a field the caller may not see is
  `FilterFieldError`, as for a field that is not listed, so a hidden value cannot be found by
  narrowing a filter; the ref of a grouped relation in a report leaves the hidden fields of its
  entity out (entity-t594, entity-t595). A search text (`query`) finds a record only by the fields the caller may see
  (entity-t723): the search gets the hidden paths (`EntityIdSearch.hidden`), and
  `searchIndexHook` answers from the texts by field (`{index}_fields`); the words of a text may
  stand in different fields the caller sees, never in a hidden one (entity-t974; each word is
  searched on its own there, so each is taken as a prefix, and a text of more than eight
  different words by its first eight); a record indexed before the security package was installed is found
  by such a caller after `repo.reindex()` (entity-t724); the first such search of an entity that
  meets records with texts but none by field logs one warning that names `repo.reindex()`, once
  per entity (entity-t988). The answerer says that it kept the
  search outside the hidden paths (`isNarrowed: true` of `EntityIdSearchResult`, as
  `searchIndexHook` does); an answer of such a search that does not say so (a hook of the
  application or a server that ignores `hidden`) is refused with `FilterFieldError` of the `query`
  and the developer warning `leyyo.entity.search.not.narrowed` (entity-t968). Jobs and events
  without a token read as the system; without a security package nothing changes.
- The operator table is the one of `httpListFilter` of `@leyyo/common-http` for texts, numbers and
  booleans, so a list served by a repository and one filtered by `httpListFilter` take the same
  operators on a field.

## List views

A view is a named set of fields and a default order of an entity's list, chosen by the client with
`Prefer: view=<name>` on the list and filter routes of `@leyyo/entity-http` (entity-765):

```ts
@EntityView('card', { fields: ['number', 'status', 'total'], orderBy: [{ name: 'createdAt', direction: 'desc' }] })
@EntityView('short', { fields: ['number'] })
@Entity(FQN)
class Order { ... }
```

- The fields and the sort keys are checked when the class is defined: each must be a field of the
  entity or a system field (`leyyo.entity.view.unknown-field`); a name is lower-case kebab-case
  (`invalid-name`), one view per name (`repeated`).
- `EntityViewSettings` overrides a view or adds one per entity FQN at run time, and the hub over
  both (`entity.views-changed`, `entity.views` at start; leyyo/common-mono `docs/hooks.md` 6.13):
  `{ "leyyo.entity.EntityViewSettings": { "views": { "sales.Order": { "card": { "fields":
["number"] } } } } }`. The later layer wins: the class, the settings, the hub. A view whose field
  a list cannot read, or sort by (`@Sortable`), is skipped with a warning; the last good one of its
  name stays.
- At start the service names its entities and its views to the hub in `entity.declared`:
  `{ entities: ['sales.Order', ...], views: { ... } }`, the FQNs of its repositories sorted (a lazy
  repository is made first) and the views of `@EntityView` as written (`views` left out when there
  is none; entity-t972). A central application knows from it which entity lives in which service.
- `entityViews.find(fqn, name)` gives the view in force, `entityViews.of(fqn)` every view of the
  entity, `repo.checkView(spec)` the problems of a view.

## Query filter

A security package restricts which records a call may read and write with one filter, set at
startup: `queryFilters.use((q) => ...)`. It is asked with the record class, the entity's FQN and
the use (`list`, `report`, `read`, `write`) and answers conditions (`StoreWhere`, with
`{ or: [[...], [...]] }` for OR), `'none'` when the call may act on nothing, or `undefined` when
it does not restrict the call.

- `list` and `report` add the conditions to their query, so `limit`, `offset` and `total` stay
  right; each store runs them natively.
- `find`, `get`, `getMany`, `findBy`, `getBy` and `exists` leave out a record that does not match
  (`get` fails with `RecordNotFoundError`, so a hidden record looks like a missing one).
- Writes ask with `write`. `update`, `replace`, `upsert`, `setInternal`, `trash` and
  `remove` treat a record that does not match as missing (`RecordNotFoundError`, before the
  revision is compared), so a hidden record is never changed and looks like a missing one (entity-t252, entity-t253);
  `insert` and `update` refuse a record that would not match as it is stored
  (`RecordOutOfReachError`, 403): a record planted outside the caller's boundaries or
  classifications, or moved out of them. The bulk jobs of the workers (refs, cascades,
  upgrades, exchange amounts, trash purges) are the system's and never ask (entity-t757).
- **Soft delete.** `repo.trash(id)` marks a record deleted (`_trashId`, the id of that delete,
  which it returns): no read, list, lookup or unique value finds it any more. That, and removing
  such records from their own store, is all the repository does with them: nothing here lists
  them or brings one back (the rule `prd.11.5`, 2026-12-23; `recover`, `listTrash`,
  `findTrashId` and the permission `<entity FQN>:trash` are gone). An application that keeps
  deleted records, lists them and restores them builds that outside, from the events: it
  declares a reader with `entities.hook({ lifecycle: { events: ['record-trashed',
'record-removed'], hasValues: true } })` and gets the values of every deleted
  record, and it restores one with an `insert`.
- `repo.purgeTrash()` removes the marked records for good once they waited
  `TrashSettings.retentionMs` (5 minutes; `trashRetentionMs` of `@Entity` for one entity,
  entity-t1057), each by the time of its own mark, in every isolation; `EntityWorker` and
  `EntityTrash` run it every `TrashSettings.intervalMs` (a minute), so a marked record is gone
  after 5 to 6 minutes (entity-t1055). A held record stays ("Records held back from deletion"). `0` removes at the next round; a longer wait is a
  setting: `{ "leyyo.entity.TrashSettings": { "retentionMs": 86400000 } }`. A purge that removes
  a record before the worker handled its `record-trashed` breaks nothing: the owners are still
  marked or cascaded by that event, then removed by the `record-removed` that follows it
  (entity-t1053, entity-t1054).
- What records show of their targets is not filtered: the relations of writes, views, lookups,
  refs and report columns.

## Record markers

The fields of the record markers of `@leyyo/security` (`@Owner`, `@Parent`, `@Classification`,
`@Boundary`), read through the registry of `@leyyo/core`, are guarded on the writes of a caller
(an HTTP, GraphQL, WebSocket or gRPC call, or an authenticated one, as `fieldGuard.authorizeWrite`
decides it); jobs and events without a token write them as the system.

- `update`, `replace` and `upsert` refuse another value of a marked field without the permission
  `set-marker` (`glo:` or the entity's FQN) with `FieldNotWritableError`; a permitted change is
  logged (`warn`). Otherwise a caller who may update a shared record could make themselves its
  owner, lower its classification or move its boundaries.
- `insert` fills an empty `@Owner` with the caller's user (`entityContext.user()`); another owner
  needs `set-marker`.
- A `@Parent` a caller sets or changes must be a record the caller may see: one of the relation's
  target, else of an entity that `@ContainsRecord` this one, read with the query filter of the call
  (a hidden parent is `RelationNotFoundError`, like a missing one).
- Every relation a caller sets or changes is read the same way: a target the query filter of the
  call hides is `RelationNotFoundError`, like a missing one, so a write never tells whether a
  record the caller cannot see exists (its id, its code, its name; entity-t678). A target the record already
  held is not read again, so a `replace` that sends the record back as it is still passes. Jobs
  and events without a token relate as the system. A `@Remote` target is read by its owner, which
  applies its own filter.
- The lookups a view fills follow the query filter of their target too: a related record the
  filter of the call hides is named by its id only, `{ id, name: '?{id}' }`, as a gone one, with
  none of its display fields and nothing its ref keeps (`country`). The lookup cache stays per
  isolation; what the caller may see is asked per call, with one query of the ids only per target
  entity for the whole view or list (`id in [...]` under the filter). Targets without a filter,
  jobs and events without a token (the system) and `@Remote` targets skip it; enum values have no
  query filter.

## Search

Fields marked `@Search('high' | 'middle')` go into a search document per record; an attached hook
keeps them (`entities.hook(searchIndexHook(searches.get('main')))` over `@leyyo/search`, or a
transport; `{ models: [Bike] }` gives entities hooks of their own, `{ override: true }` a default
that wins over them) and answers `list({ query })` and the lookup search with ids. Documents go through the
outbox (`entity.record-written`, `{entity}.record-trashed`, ...) and `new EntitySearchFeeder()`,
which the application starts like `EntityWorker`; `repo.reindex()` sends them all again. A search
document never holds an `@Encrypted` or `@Secret` field (also with `@Search`), nor a `@Pii` field
that is not a `@Search` field; the `@Pii` and `@Secret` fields of the DTOs inside a field are left
out at any depth (found by the declared types), the embedded ref of a remote relation keeps none of
its class's, and a related record whose lookup name is such a field is named by its id
(entity-t672, entity-t673, entity-t674). The design is in
[`docs/search.md`](../../docs/search.md).

- A record that left search leaves a tombstone in `{index}_tombstone`, so a late document does not
  bring it back. `hook.purgeTombstones(before)` of the hook of `searchIndexHook` deletes those
  older than a time, of every entity (entity-t975); `EntityTrash` of `@leyyo/entity-trash` calls
  it at intervals.
- `searchIndexHook(engine, { writeTurn })` runs every write of a record in a turn: `writeTurn(key,
write)` is called with a key of the index and the record and resolves when the write did
  (entity-t976). `searchWriteTurn()` of `@leyyo/entity-trash/lock` gives the turn on a lock of
  `@leyyo/lock`, so two processes never write one record at the same moment; without it the writes
  of a record take turns in the process only.

## Editor support

With `@leyyo/cli-ts` in the project (`leyyo editor` sets it up), `@leyyo/entity` brings its editor
features through `"leyyo": { "editor": { "entry": "./dist/editor/index.js" } }` (the `./editor`
export); they read the source only, never run it (entity-t127, entity-t130). All findings are warnings.

| Where                                                                 | What                                                                                                                                                                                                        |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@Unique({ with })`, `@Derived(…, { from })`, `@Exchange({ at })`     | completion of the entity's fields; `leyyo.entity.field` for a name that is no field                                                                                                                         |
| `list(request, { select })`, `report(...)`, `update(…, …, { unset })` | completion (only `@Filterable` fields in `where` and report groups, `@Sortable` in `orderBy`, the target's fields after `brand.`); `leyyo.entity.field`, `leyyo.entity.filterable`, `leyyo.entity.sortable` |
| `findBy` / `getBy`                                                    | completion of the `@Unique` fields; `leyyo.entity.unique` for another field                                                                                                                                 |
| the keys given to `insert`, `update`, `replace`, `upsert`             | `leyyo.entity.field`                                                                                                                                                                                        |
| `'<entity FQN>:<action>'` strings                                     | completion of the actions of the entity's texts (`src/assets/i18n`, group `actions`) and `set-immutable`, `set-marker`; `leyyo.entity.action` for another one, when the entity has actions                  |
| validators on an entity field                                         | `leyyo.entity.field-rule`: a validator of `@leyyo/core` or `@leyyo/rule-validator` that refuses every value of the `@Field` type (`@MinLength(3)` on `leyyo.core.Integer`)                                  |

The repository of a call is a `Repo<Entity>` or a class extending `Repo` that names its entity in
`super(Entity, …)`. A name that is no field gets the fix "Change to '…'" when one field is close to
it. An entity with a base class that cannot be read is not checked for unknown names.

## Record stores

The repositories run on the record stores of `@leyyo/record` (leyyo/record-mono): attaching a
store, its connection scope, its health check (`record-store-<name>`) and its drivers are
described there. `EntityRepoHost` checks the repositories (encrypted fields, file hooks) before
`RecordStoreHost` opens the stores. The package has no metrics of its own: the stores measure
through the areas they are built on (`@leyyo/document`, `@leyyo/sql`, ...).
