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

   ░██                             ░██
   ░██                             ░██
░████████░██░████░██████  ░███████ ░████████
   ░██   ░███         ░██░██       ░██    ░██
   ░██   ░██     ░███████ ░███████ ░██    ░██
   ░██   ░██    ░██   ░██       ░██░██    ░██
    ░████░██     ░█████░██░███████ ░██    ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 trash
🟩 search
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/entity-trash

The purge of the entities of `@leyyo/entity` as a loop of its own: it removes for good the records
marked deleted (soft delete) that waited their time, deletes the tombstones of the records that left search once they are
old enough, and gives the search writes of one record a turn among several processes.

```bash
npm install @leyyo/core @leyyo/entity @leyyo/entity-trash
```

## Use

```ts
import { entities, entityLoops, EntityWorker, searchIndexHook } from '@leyyo/entity';
import { EntityTrash } from '@leyyo/entity-trash';
import { searches } from '@leyyo/search';

const search = searchIndexHook(searches.get('main'));
entities.hook(search);
entityLoops.add(new EntityWorker({ purgesTrash: false })); // the trash is this loop's now
entityLoops.add(new EntityTrash({ tombstones: [search] }));
```

`EntityLoopHost` of `@leyyo/entity` starts the loop when the application is ready and stops it at
the drain. At the start and every `TrashSettings.intervalMs` (a minute) a round does two things:

| Step       | What goes                                                                                | How old                                                                             |
| ---------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| records    | the records marked deleted (`repo.purgeTrash()` of every repository)                     | `trashRetentionMs` of the entity, else `TrashSettings.retentionMs` (5 minutes)      |
| tombstones | the tombstones of the records that left search (`purgeTombstones` of every keeper given) | `SearchTombstoneSettings.retentionDays` (7 days), counted from when the record left |

- `purgesRecords: false` leaves the records to another loop (an `EntityWorker` with its own
  purge, the default of a worker). Two loops, or the loops of two pods, may both purge: the second
  finds nothing to do.
- `tombstones` takes the hooks of `searchIndexHook`, or any object with
  `purgeTombstones(before, { signal })` (`SearchTombstones` of `@leyyo/entity`): the hook of a
  search server of the application. A keeper that fails is logged and the others still run.
- `trash.purge()` runs a round now and answers `{ records, tombstones }`; `trash.tick(deadline)`
  runs one when the interval passed since the last tick, for a platform cron
  (`entityLoops.tick`), and none while the loop runs. A round that meets its deadline ends between
  two records or pages, also inside one repository; the next one goes on (entity-t1206).
- Under `isolateBackgroundWorkHost` of `@leyyo/core` (an edge or function host) `start()` runs no
  round and plans no wait: the rounds come only at the ticks (`scheduledRounds.run` of the
  platform's cron), at the interval of `TrashSettings` (entity-t1007).
- `stop()` ends a running round between two records or pages; the rest waits for the next round.

## Tombstones

`searchIndexHook` keeps a tombstone for every record that left search (trashed or removed), with
the revision it left at, so a document of that record that comes late does not bring it back.
Nothing deleted them: an index grew by one small document per removed record, for ever.

A tombstone only has to outlive the late documents of its record: the longest time an event of
the record may still be delivered again (the retries of the broker, a dead letter topic played
again by hand). That is why it has an age of its own, `SearchTombstoneSettings.retentionDays`,
and does not follow the wait of the purge: a record removed for good today still needs its
tombstone for a while, long after the 5 minutes it was marked deleted,
and an entity declared with `softDelete: false` has no trash at all but leaves tombstones too.

```json
{ "leyyo.entity.trash.SearchTombstoneSettings": { "retentionDays": 7 } }
```

Set it above the longest redelivery of your broker; `0` deletes every tombstone at the next
round, which is right only where no event is ever delivered again.

## The turn of a search write

The writes of one record run one after another inside a process. Two processes (two pods of the
feeder, a relay next to a consumer) can still read the stored revision at the same moment and
write one after the other, the older document last: `@leyyo/search` has no conditional write.
`searchWriteTurn()` of the subpath `@leyyo/entity-trash/lock` gives each write its turn on a lock
of `@leyyo/lock`, per record:

```bash
npm install @leyyo/lock @leyyo/lock-records
```

```ts
import { searchWriteTurn } from '@leyyo/entity-trash/lock';

LockRecords.create().configure({ store: 'main' }).attach();
const search = searchIndexHook(searches.get('main'), { writeTurn: searchWriteTurn() });
```

- The hook reads the stored revision and writes inside the turn, so an older document never lands
  after a newer one, whichever process wrote it.
- The lock is `entity-search:{index}:{document id}` in the lock store `main`
  (`searchWriteTurn({ store: 'audit' })` for another), held for the write and renewed while it
  runs (`leaseMs`, 30 s).
- A write that waits longer than `waitMs` (10 s) fails with `LockHeldError` of `@leyyo/lock`, so
  its event is tried again by the broker or the relay.
- A search engine takes no fence: a write that outlives a lost lease is not stopped. Keep the
  lease well above the time a write takes.
- It costs two calls to the lock store per write. A service with one feeder pod per entity, or
  one whose engine orders writes itself, does not need it.
- `@leyyo/lock` is an optional peer: only the subpath imports it, so an application without the
  turn loads nothing of it.

## Tests

`npm test` in this workspace: the rounds on the memory record store and the memory search engine
(entity-t977 to entity-t980), the turn on the memory lock store with two hooks as two processes
(entity-t981, entity-t982).
