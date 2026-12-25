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

          ░██░██          ░██       ░██
          ░██             ░██       ░██
 ░███████ ░██░██ ░███████ ░██    ░██░████████  ░███████ ░██    ░██ ░███████  ░███████
░██    ░██░██░██░██    ░██░██   ░██ ░██    ░██░██    ░██░██    ░██░██       ░██    ░██
░██       ░██░██░██       ░███████  ░██    ░██░██    ░██░██    ░██ ░███████ ░█████████
░██    ░██░██░██░██    ░██░██   ░██ ░██    ░██░██    ░██░██   ░███       ░██░██
 ░███████ ░██░██ ░███████ ░██    ░██░██    ░██ ░███████  ░█████░██ ░███████  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 clickhouse
🟩 columnar
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/entity-clickhouse

A replica of entity records on ClickHouse, for reports and BI: a record store of
`@leyyo/entity` over a database of `@leyyo/columnar-clickhouse`, and `ClickhouseEntityMirror`,
which copies the records from the store that owns them through the outbox (change data capture,
never a second write of the repository; entity-t430). The design is section 12.1 of entity-mono's
`docs/design.md`.

```bash
npm install @leyyo/core @leyyo/columnar @leyyo/columnar-clickhouse @leyyo/entity @leyyo/entity-clickhouse
```

```ts
ColumnarClickhouse.create('main').configure(COLUMNAR_CLICKHOUSE_CONFIG).attach();
ClickhouseRecordStore.create('analytics').database('main').attach();

// In every pod of the service that owns the entities (Couchbase, ...):
const mirror = new ClickhouseEntityMirror({ store: 'analytics' }); // or { entities: [Sale] }
await mirror.ensureTables(); // a command: the tables and their plain columns
await mirror.start(); // follows the entities, needs their topics from the hub (shared mode)
await mirror.copyAll(); // once, for the records written before the mirror existed
await mirror.stop();
```

- A table per collection, `ReplacingMergeTree(cas, is_deleted) ORDER BY key`: `key`, `value`
  (the record as JSON text), `cas`, `is_deleted`, `doc JSON` (the record as ClickHouse's JSON
  type, a typed subcolumn per path) and the plain columns of `clickhouseColumns.of(definition,
currencies)`: the date parts (`sale_date_year`, `created_at_date_key`, ...) and the exchange
  values (`total_amount`, `total_currency`, `total_rate_at`, `total_usd`, ...), computed from the
  record when a row is written.
- No transactions and no unique indexes: a repository refuses the store. Writes read, check and
  write, right for one writer per key (the mirror). Reads use `FINAL`; every condition, order and
  group runs in ClickHouse with the `JSON*` functions.
- Without a broker the outbox relay hands the events to the mirror:
  `EntityOutbox.create().configure({ handlers: [mirror] }).attach()` of `@leyyo/entity/outbox`.
- `stop()` ends the feed, not the entity's events: the entities are no longer followed, so a write
  leaves no `entity.record-written` and the copy stays as it was until `copyAll()` or the next
  `start()`. While it runs the mirror is a reader of the delete events of the entities it follows
  (`record-trashed`, `record-removed`); after `stop()` they are written only
  for another reader. The mirror takes no copy from a
  `record-created` or `record-updated` it is handed (entity-t432).
- `copyAll()` reads the source by keyset (after the isolation ids and the id of the last record
  copied), never by offset: a record trashed or removed while it runs moves no other one out of
  the copy (entity-t1031, on a fake table).
- Every row carries the time its record was read, by the clock of the source store, and the latest
  one counts: a copy that comes late never hides a newer one, and a removed record stays removed
  also while `copyAll()` runs (entity-t1143, entity-t1146).
- The table has no isolation and no rules of the entity: whoever reads it reads every tenant. So the
  `@Encrypted` and `@Secret` fields, the `@Pii` fields that are no `@Search` fields and the ACL of
  the records (`_auth`) are not copied. `includePrivate` names the ones to copy anyway:
  `new ClickhouseEntityMirror({ store: 'analytics', includePrivate: ['velo.shop.Sale.email'] })`
  (entity-t1145). **Behaviour change (2026-12-25):** they were copied before; the rows written then
  keep them until `copyAll()` ran again and ClickHouse merged the table (`OPTIMIZE TABLE ... FINAL`).
- Its tests run the shared tests of `@leyyo/entity-testing` (without the transaction tests) and
  the mirror's tests when `COLUMNAR_CLICKHOUSE_URL` is set, with the other
  `COLUMNAR_CLICKHOUSE_*` keys of `@leyyo/columnar-clickhouse`'s config (`ly-clickhouse`).
