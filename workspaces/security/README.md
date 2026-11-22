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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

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
  on `DELETE`, `'create'` on `POST`): `update`, `replace`, `upsert`, `setInternal`, `trash`,
  `recover` and `remove` of the call find only those records (another one is
  `RecordNotFoundError`, 404, like a missing one), and `insert` and `update` refuse a record that
  would not match as it is stored (`RecordOutOfReachError`, 403): outside the caller's boundaries
  or classifications. Needs `@leyyo/entity` with the `write` use of its query filter (4.1.104 and
  later). Jobs and events without a token are not filtered.
- The fields of the record markers (`@Owner`, `@Parent`, `@Classification`, `@Boundary`) are
  guarded by `@leyyo/entity` itself: a caller changes them only with the permission `set-marker`
  (`glo:` or the entity's FQN); an insert takes the caller as its owner when it gives none, and a
  `@Parent` must be a record the caller may see.
- Only record classes with record markers (`@Owner`, `@Parent`, `@Classification`, `@Boundary`,
  `@Contains`) are filtered; what records show of their targets (views, pairs, portions) is not.
- `install()` also gives `entitySchema` of `@leyyo/entity` the four token lists of the record ACL
  (`allowTokens`, `denyTokens`, `inheritLineage`, `lineage` of `RecordAccessConfig`, `_auth.*` by
  default), so `leyyo run entity.schema` makes a list index per list on every record collection
  (`ix_<collection>_auth_allow_tokens`, ...), which the `intersects` conditions of the record rules
  use. Install after the config is loaded, so a path set in `SECURITY_RECORD_*` is the one indexed.
- At start, an `@AuthorizeQuery` or `@AuthorizeRecord` without `securityEntity.install()` or a
  subject source fails, so a filter is never silently missing.
