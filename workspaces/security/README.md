<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                                ░██   ░██
                                                      ░██
 ░███████  ░███████  ░███████ ░██    ░██░██░████░██░████████░██    ░██
░██       ░██    ░██░██    ░██░██    ░██░███    ░██   ░██   ░██    ░██
 ░███████ ░█████████░██       ░██    ░██░██     ░██   ░██   ░██    ░██
       ░██░██       ░██    ░██░██   ░███░██     ░██   ░██   ░██   ░███
 ░███████  ░███████  ░███████  ░█████░██░██     ░██    ░████ ░█████░██
                                                                   ░██
                                                             ░███████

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
🟩 security
🟩 authorization
🟩 entity
🟩 acl
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/security-entity

Applies the record rules of `@leyyo/security` to the repositories of `@leyyo/entity`: the
conditions of `recordAccess` become the query filter of the repositories, so a list is filtered in
its query and stays correctly paged (`limit`, `offset`, `total`).

It lives in leyyo/entity-mono since 2026-11-16 (before in leyyo/security-mono), under the same
name; nothing changes for its users.

```bash
npm install @leyyo/core @leyyo/entity @leyyo/security @leyyo/security-entity
```

## Setup

```ts
import { securityEntity } from '@leyyo/security-entity';

securityEntity.install();
```

The caller as the record rules see it comes from `recordSubject({ action, cls, markers })` of the
security provider the application attaches (see `@leyyo/security`), usually the provider of the
product's IAM client, from the IAM snapshot of the user:

```ts
class AcmeSecurityProvider extends JwtSecurityProvider {
  // ...its static create (see the README of @leyyo/security)
  override recordSubject({ action, cls }: RecordQuestion): Promise<RecordSubject> {
    return iamClient.subject(action, cls);
  }
}
```

## Use

```ts
@Api()
@Authenticate()
@LoadPermissions()
class VoucherApi {
  @Get('/vouchers')
  @AuthorizeQuery('see')
  list(): Promise<ListResponse<Voucher>> {
    return this.vouchers.list(); // only the vouchers the caller may see
  }

  @Get('/vouchers/:id')
  @AuthorizeRecord('see')
  get(id: string): Promise<Voucher> {
    return this.vouchers.get(id); // RecordNotFoundError (404) for a hidden one
  }
}
```

- `@AuthorizeQuery(action)`: `list` and `report` of the call add the conditions to their query.
- `@AuthorizeRecord(action)`: `find`, `get`, `getMany`, `findBy`, `getBy` and `exists` of the call
  find only the records that match them.
- `@AuthorizeRecord(action)` on a write route (`@AuthorizeRecord('update')` on `PATCH`, `'delete'`
  on `DELETE`, `'create'` on `POST`): `update`, `replace`, `upsert`, `setInternal`, `trash`
  and `remove` of the call find only those records (another one is
  `RecordNotFoundError`, 404, like a missing one), and `insert` and `update` refuse a record that
  would not match as it is stored (`RecordOutOfReachError`, 403): outside the caller's boundaries
  or classifications. Needs `@leyyo/entity` with the `write` use of its query filter (4.1.104 and
  later). Jobs and events without a token are not filtered.
- The fields of the record markers (`@Owner`, `@Parent`, `@Classification`, `@Boundary`) are
  guarded by `@leyyo/entity` itself: a caller changes them only with the permission `set-marker`
  (`glo:` or the entity's FQN); an insert takes the caller as its owner when it gives none, and a
  `@Parent` must be a record the caller may see.
- Only record classes with record markers (`@Owner`, `@Parent`, `@Classification`, `@Boundary`,
  `@ContainsRecord`) are filtered; what records show of their targets (views, lookups, refs) is not.
- `install()` also gives `entitySchema` of `@leyyo/entity` the four token lists of the record ACL
  (`allowTokens`, `denyTokens`, `inheritLineage`, `lineage` of `RecordAccessConfig`, `_auth.*` by
  default), so `leyyo run entity.schema` makes a list index per list on every record collection
  (`ix_<collection>_auth_allow_tokens`, ...), which the `intersects` conditions of the record rules
  use. Install after the config is loaded, so a path set in `SECURITY_RECORD_*` is the one indexed.
- At start, an `@AuthorizeQuery` or `@AuthorizeRecord` without `securityEntity.install()` or a
  subject source fails, so a filter is never silently missing (security-t95, security-t190).

## Record ACLs, parents and moves

`recordAcls` writes the ACL of a record (`_auth`), the lists the record rules read: the tokens
that may act on it (`allowTokens`, empty is open), the tokens that may never act (`denyTokens`; entity-t484),
and its place under other records (`parent`, `lineage`, `inheritLineage`). Which record classes
may hold which comes from `@ContainsRecord` of `@leyyo/security` (`recordTree`, any depth; a class may
contain itself). The application decides who may call it and how its tokens are made; its own
fields (what the tokens are made of) go in `fields`.

```ts
recordRefs.use((repo, id) => `do.${id}`); // once, when ids are unique across entities
await recordAcls.set(tasks, 't1', {
  owner: 'us.ada',
  allowTokens: ['ro.editor~us.bob', 'ro.viewer~*'],
  parent: { repo: projects, id: 'p1' }, // its allows come down unless inherit: false
});
await recordAcls.of(tasks, 't1'); // the ACL, or undefined (open)
```

- What a write leaves out stays as it was: `{ parent }` alone moves the record and keeps its
  owner, its tokens and its fields (a move never opens a record; entity-t675). `owner: null`, `allowTokens: []`,
  `denyTokens: []` and `fields: {}` remove them; given `fields` replace the old ones as a whole.
- Every write names the revision it read, so a concurrent writer is never overwritten; the ACL is
  made again, up to three tries (`RevisionConflictError` after that; entity-t568, entity-t569).
- A parent without an ACL gets an empty, open one. A parent below the record is
  `RecordAclCycleError` (422).
- Another parent, or another `inherit`, is a move: the records below get the new lineage, top down,
  until a pass changes none. Up to `SECURITY_RECORD_ACL_MOVE_SYNC_MAX` (1000) in the call, a
  larger subtree in the background, as deferred work of `backgroundWork` (`@leyyo/core`): an edge
  call hands it to its `waitUntil`, and the stop of the application waits for it (at most a hook's
  time; what is left is logged). `recordAcls.resume()` (the task `leyyo run
security.record-acl-moves`) finishes moves a stopped process left. Both read the records page
  by page with the page token of the list, so a subtree of any size is rewritten whole, also
  while records below are removed or moved meanwhile (entity-t1030).
  **Behaviour change (2026-12-25):** a record that cannot be read (a payload that does not open, an
  `upgrades` function that throws) keeps no other from its new lineage: the move writes every
  record it can, stays `isMoving` and throws; `resume()` finishes every other move, then throws
  the error of the one it could not, or a `MultipleError` for several (entity-t1153). A move while the record or
  its new parent moves is `RecordAclMoveError` (409).
- A record is named by `{entity FQN}:{id}` in a lineage, or as `recordRefs.use(...)` says; the
  parents a security provider gives (`allowParents`, `denyParents`) use the same names.

`recordParents.of({ key, cls, tokens })` gives a security provider those parents: on the classes
that may hold `cls`, the records whose allow or deny overlaps the caller's tokens, read past the
query filter. Answers are kept in the process for `SECURITY_RECORD_ACL_PARENTS_TTL_MS` (30 s, at
most `SECURITY_RECORD_ACL_PARENTS_CACHE_MAX` callers), one read per key at a time, and dropped by
every ACL write of the process. The kept answer belongs to the key, the classes that may hold
`cls` and the tokens together: `recordParents` adds the two itself, so `key` names only the caller
and the action, and a class with other parents never gets another class's answer (entity-t669,
entity-t670, entity-t671). More allowing parents than `SECURITY_RECORD_ACL_PARENTS_MAX`
(1000) are cut; more denying ones answer `'none'`, the caller reads no record.

```ts
recordSubject: async ({ action, cls }) => {
  const tokens = tokensOf(caller, action); // the application's own form
  // The caller and the action only; recordParents adds the classes above `cls` and the tokens.
  const key = JSON.stringify([caller.org, caller.user, action]);
  const parents = await recordParents.of({ key, cls, tokens });
  return parents === 'none' ? 'none' : { user: caller.user, tokens, ...parents };
},
```

An ACL write drops the kept parents only on its own pod; another pod would see the old ACL for up
to 30 s. With more than one pod, give the parents a broadcast at startup: every ACL write publishes
on the topic, and every pod hears it through the hub of `@leyyo/core` (area `security`) and drops
its answers. Answers are then kept `SECURITY_RECORD_ACL_PARENTS_BROADCAST_TTL_MS` (10 min; one
without parents at most 5 min, the `cas` rule); a failed publish is logged, and the other pods keep
theirs until they expire. The publish is deferred work of `@leyyo/core` (`backgroundWork.defer`): the
write does not wait for it, an edge call hands it to its `waitUntil`, and the application's stop
waits for it (entity-t1072).

```ts
hub.useTopics(brokerHubTopics(broker));
recordParents.broadcast({
  topic: 'security.record-acl-written',
  publish: (topic, data) => brokers.get().publish(topic, { data }),
});
```

`securityEntity.install()` also registers the index of the unfinished moves (`_auth.isMoving`,
partial) for `entity.schema`.
