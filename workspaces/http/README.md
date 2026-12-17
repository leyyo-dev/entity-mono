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

░██         ░██      ░██
░██         ░██      ░██
░████████░████████░████████░████████
░██    ░██  ░██      ░██   ░██    ░██
░██    ░██  ░██      ░██   ░██    ░██
░██    ░██  ░██      ░██   ░███   ░██
░██    ░██   ░████    ░████░██░█████
                           ░██
                           ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 http
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/entity-http

The standard routes of a Leyyo entity as an HTTP contract of `@leyyo/common-http`: views, lists,
filters, lookups, refs, create, replace, patch, delete, recover and clone, served from the
entity's repository.

```bash
npm install @leyyo/core @leyyo/common-http @leyyo/entity @leyyo/entity-http @leyyo/security
```

```ts
@HttpApi('/bikes')
export class BikeApi extends EntityApi(Bike) {}

@Controller()
export class BikeController extends EntityController(BikeApi, Bike) {}

@Remote({ baseUrl: () => config.get(ShopConfig).url })
export class BikeRemote extends BikeApi {}
```

| Route                                                      | Method        | Does                                                                                                                                           |
| ---------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /lookups?limit&offset`                                | `lookups`     | a page of lookups                                                                                                                              |
| `POST /lookups`                                            | `lookupsOf`   | the lookups of the ids in the body                                                                                                             |
| `GET /lookups/:id`                                         | `lookup`      | one lookup                                                                                                                                     |
| `GET /lookup-nodes?parentId&limit&offset`                  | `lookupNodes` | one level of a tree: the children of `parentId`, the roots without it; only for a tree                                                         |
| `POST /refs`                                               | `refsOf`      | the refs of the ids in the body; for services                                                                                                  |
| `POST /refs/find`                                          | `refsByCode`  | the refs of the codes in the body; for services                                                                                                |
| `GET /refs/:id`                                            | `ref`         | one ref; for services                                                                                                                          |
| `POST /filter?limit&offset&pageToken&count&fields&actions` | `filter`      | a page of views that match the filter in the body                                                                                              |
| `GET /trash?limit&offset&fields`                           | `trash`       | a page of the trash, the last deleted first; needs `<entity FQN>:trash`; with a trash                                                          |
| `GET ?limit&offset&pageToken&count&fields&actions`         | `list`        | a page of views                                                                                                                                |
| `POST`                                                     | `create`      | inserts; 201                                                                                                                                   |
| `GET /:id?fields&actions`                                  | `one`         | one view with its `ETag`; 304 for an `If-None-Match` that names it                                                                             |
| `PUT /:id?revision`                                        | `replace`     | replaces the declared fields; `If-Match`                                                                                                       |
| `PATCH /:id?revision`                                      | `patch`       | changes the given fields (a JSON Merge Patch with `application/merge-patch+json`, a JSON Patch with `application/json-patch+json`); `If-Match` |
| `DELETE /:id?revision`                                     | `remove`      | to the trash, or for good without one; 204; `If-Match`                                                                                         |
| `POST /:id/recover`                                        | `recover`     | back from the trash with what its delete moved; 204; only with a trash                                                                         |
| `POST /:id/clone`                                          | `clone`       | the clonable fields plus the body; 201                                                                                                         |
| `GET /:id/raw`                                             | `raw`         | the record as stored, personal and secret values included; needs `<entity FQN>:raw`                                                            |

Every view carries the system fields (`createdAt`, `createdBy`, `updatedAt`, `updatedBy` with
`user`, `client` and `actor` as lookups, `_revision`). The system parameters (the leyyo rule `pag`):

- `fields=name,customer.city,createdBy` sends only those paths and `id`; `*` the whole record.
  Without it a list sends the `@InList` fields of the entity (the whole record when it marks none)
  and `GET /:id` the whole record. A path the entity has not, an index or a hidden field is 422.
- `Prefer: view=card` picks a view of the entity on the list and filter routes (entity-765): the
  fields and the default order of `@EntityView('card', { fields, orderBy })`, or of the view of that
  name the settings or the hub give (`entityViews` of `@leyyo/entity`). The answer says
  `Preference-Applied: view=card`; `orderBy` of the call wins over the view's, and `fields` of the
  call leaves the view out. An unknown view is a hint not taken (RFC 7240): the list answers as
  without it. Every list answer carries `Vary: Prefer`. `GET /:id` takes no view.
- `actions=true` adds `_actions` to each record: `update` (with `replace` or `patch` served),
  `delete` (with `remove`), the actions of own routes with `@AuthorizeRecord(...)` and the verbs of
  `@Entity({ actions })`, as far as the caller holds them on the type, the record matches their
  record rules and `actionsOf` of the repository keeps them. `create` and `clone` are never in it:
  they come from the type permissions (entity-t547). On `GET` and `POST /filter` it also adds
  `actions` to the list itself, next to `pagination` (`actions` of `HttpList`, entity-816):
  `['create']` when the contract serves `create` and the caller holds `create` on the type
  (`permissionCheck`, the source `_actions` takes the type permissions from), `[]` otherwise;
  clone follows create (entity-t852, entity-t853).

- `PATCH /:id` takes three media types (RFC 5789; entity-37, entity-t886 to entity-t890,
  entity-t922 to entity-t926):
  - `application/merge-patch+json`: a JSON Merge Patch (RFC 7396), applied by `Repo.merge` of
    `@leyyo/entity` on the record as stored. `null` clears a field: removed when its type takes
    `undefined` (`note?: string`), stored as `null` when it takes only `null`
    (`memo!: string | null`), a 422 (`TypeMismatchError` at `$.name`) when it takes neither. An
    object merges into the stored one member by member (`null` inside removes a member), an array
    or a scalar replaces the value, a relation is replaced whole (a ref is named by its id). The
    merged record passes every check of a write: types and field rules, the field access rules of
    `@leyyo/security` (clearing is the `clear` operation: `@CanClear`, `@DenyClear`), immutable and
    marked fields, transitions, hooks, refs, `If-Match` and `?revision`.
  - `application/json` (and a call without `Content-Type`): as before, each given field replaces
    its value whole (`Repo.update`). A `null` reaches the record only on a type with `| null`;
    elsewhere the input type drops it and the field stays (security-mono base README, clearing).
  - `application/json-patch+json`: a JSON Patch (RFC 6902), an array of operations (`add`,
    `remove`, `replace`, `move`, `copy`, `test`) whose `path` and `from` are JSON Pointers
    (RFC 6901, `~1` for `/` and `~0` for `~`), applied by `Repo.patch` of `@leyyo/entity` in order
    on the record as stored, all of them or none. The fields the operations changed take the way of
    a merge patch: a removed field is cleared by its type (as a `null` of a merge patch), a changed
    one passes every check of a write (types, field rules, `@leyyo/security`'s field access rules,
    hooks, `If-Match`, `?revision`); a `null` an operation sets is a value, refused (422) on a
    field whose type takes none. The answers:

    | Case                                                                                                                                      | Status | Error                                                      |
    | ----------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------- |
    | more operations than `PatchSettings.maxOperations` (100)                                                                                  | 413    | `JsonPatchTooLongError`                                    |
    | no array, a bad `op`, `path`, `from` or `value`, a pointer segment `__proto__`, `constructor` or `prototype`, a `move` into its own child | 400    | `JsonPatchMalformedError` (`at`: `$[2].path`)              |
    | a pointer into a system, isolation or internal field (`id`, `createdAt`, `_revision`, ...)                                                | 400    | `FieldNotWritableError`, as a merge patch that changes one |
    | a location that does not exist (`remove`, `replace`, `from`, the parent of `add`, an index past the end)                                  | 422    | `JsonPatchTargetMissingError` (`index`, `path`)            |
    | a `test` that finds another value or none                                                                                                 | 409    | `JsonPatchTestFailedError` (`index`, `path`)               |

    A failing `test` is 409: the document is well formed and could be applied, but the record is
    not in the state the client assumed, the "conflicting state" of RFC 5789 2.2 (as a stale
    `?revision` is 409). A malformed document is 400 (RFC 5789 2.2), a missing location 422 (the
    patch cannot be processed on this record). The operations run on the record as the caller
    sees it: fields the field rules hide from the caller are missing there (a `test` or a `copy`
    never reads one). The limit is the setting
    `{ "leyyo.entity.http.PatchSettings": { "maxOperations": 100 } }`, checked before the
    operations are read.

    The input type of the route is an object (below), and the input pipeline of `@leyyo/core`
    refuses an array before the handler runs. The route therefore carries an interceptor
    (`leyyo.entity.http.JsonPatchCall`) around the whole call: the security of the route and the
    media type check run as for every call, and when the input pipeline then refuses the array of
    a JSON Patch, the interceptor reads the id, `?revision` and `If-Match` with their own input
    type and calls the route's handler, which takes the operations from the call. Input checks and
    enrichers and the handler interceptors of the route do not run for a JSON Patch; the
    repository checks the write itself. A remote (`BikeRemote extends BikeApi`) sends no JSON
    Patch: its `patch` sends the input as an object.

  - Anything else (forms, text, XML) is 415, `PatchMediaTypeError`, with
    `Accept-Patch: application/merge-patch+json, application/json-patch+json, application/json`,
    before the input is read.

  The input type of the route is a merge patch of the entity (`MergePatchType` of
  `@leyyo/core`): every field takes `null`, and a nested class is a merge patch of its own, so
  `{ "address": { "city": "X" } }` passes though `street` is required; the merged record is then
  checked whole (a cleared `street` is 422, entity-t898). With `application/json` a `null` on a
  field whose type takes none is dropped, as before, and a nested object replaces the stored one
  whole, so a part of a class with required fields is 422. The API document lists the body in both
  media types, merge patch first (`bodyMediaTypes` of `@RouteDoc`); the JSON Patch, an array of
  another schema, is named in the description of the route only (`bodyMediaTypes` share one
  schema).

- Conditional requests (RFC 9110): every single record a route answers (`GET /:id`, create,
  `PUT`, `PATCH`, clone) carries a strong `ETag` of the record's revision, `"rev-3"`. `GET /:id`
  with an `If-None-Match` that names it (weak comparison, or `*`) is 304 without a body.
  `PUT`, `PATCH` and `DELETE` with `If-Match: "rev-3"` write only while the record is at that
  revision; the repository checks it in the write's own transaction (`revision` of
  `update`, `replace`, `trash` and `remove`), so nothing can slip in between. A record at another
  revision, a missing one (also with `If-Match: *`), a weak tag (`W/"rev-3"`, as `If-Match`
  compares strongly) or a `?revision` that `If-Match` does not name is 412,
  `RevisionPreconditionError`, and nothing is written. Several tags (`"rev-2", "rev-3"`) pass at
  any of them. Without `If-Match` a write behaves as before: unconditional, or `?revision` with
  409 (`RevisionConflictError`) when it is stale. Both name the revision the write lost to
  (`params.revision`) and carry it as the answer's `ETag`, so a client retries with that tag
  without reading the record again (entity-t881). The `_revision` of a `PUT` or `PATCH` body is a
  condition like `?revision`: a client that sends back the record it read at revision 1 gets 409
  when the record is at 2, instead of overwriting it; `?revision` and the body together hold only
  at a revision both name (entity-t882). The tag names the record's state, not the bytes
  of the answer: `fields`, `actions` and the caller's language cut the same record differently
  under one tag. A remote sends the headers through its inputs (`ifMatch`, `ifNoneMatch`). The
  `etag` option of `@leyyo/server` keeps this tag (it hashes only answers without an `ETag`).
- The input DTOs come from the entity class, so its `@Field`s are checked before the repository
  sees them; relations and enums need `@Field('object')` (or `'object[]'`) too.
- Own routes go on the subclass; override a method to change a standard route.
- `POST /:id/recover` takes the record's id: it finds the trash the record is in
  (`repo.findTrashId(id)`) and brings back what the `DELETE` that moved it moved, the records its
  delete cascaded with it included (`repo.recover(trashId)`). A record that is live, missing or
  hidden by the query filter of the call (`write`) is 404 (`RecordNotFoundError`); a recover whose
  unique values were taken since recovers nothing and reports the conflict, as `repo.recover`
  does. An entity without a trash (`softDelete: false`) serves no `recover`, and naming it in
  `routes` is `leyyo.entity.http.invalid-routes`. An application that lists its routes with
  `except` serves `recover` too unless it adds it there.
- An immutable entity (`@Entity({ traits: ['immutable'] })`, entity-825) serves no `PUT`,
  `PATCH`, `DELETE`, trash or recover route, and naming one in `routes` is
  `leyyo.entity.http.invalid-routes`; its records are inserted and read only.
- `GET` and `POST /filter` page by page tokens, as Google's AIP-158 says (the leyyo rule
  `pag.7`, entity-36): every answer that has more records gives `pagination.nextPageToken`,
  counted or not (entity-t941), and `?pageToken=<nextPageToken>` reads the page after it by keyset
  over the sort, never counted (`more` instead of `total`), with no offset; the last page has no
  token. `?count=false` leaves the count out of any list (`pagination: { limit, offset, more }`).
  `pageToken` and `count` are system parameters (`SystemParamItems` of `@leyyo/common-http`). The
  answer is an `HttpList`, whose `HttpPagination` has `nextPageToken`. A token that is not one,
  one of another sort, of other filters or another search, or one with an offset is 400
  (`InvalidPageTokenError`); see "Lists" of `@leyyo/entity` (entity-t935, entity-t936,
  entity-t937). The lookups and the trash page by offset and answer no token (entity-t942). A
  remote of the API passes them as fields of its input (`PageTokenInput`). `POST /report` takes
  `?count=false` too (`pagination: { limit, offset, more }`, entity-t947), but no page token: a
  report pages by offset.
- `GET /trash?limit&offset&fields` lists the trash (`repo.listTrash`), the last deleted first, as
  `{ items, pagination }` of `TrashItem` (`@leyyo/entity-types`): `trashId`, `deletedAt`,
  `deletedBy` (a `SysUserView`, like `updatedBy` of a view), `isCascaded` (it went with another
  record, so `POST /:id/recover` of its id finds nothing: it comes back with that record) and
  `record`, a view cut by `fields` like a list (the `@InList` fields without it). Like `raw` it
  needs the permission `<entity FQN>:trash` (403 `TrashDeniedError` without it, also without a
  security hook); the query filter of the call (`list`) applies. An entity without a trash serves
  no `trash`, and naming it in `routes` is `leyyo.entity.http.invalid-routes` (entity-t787).
- A write without a condition (no `If-Match`, no `?revision`) is taken; the repository reads the
  record again and tries again when another write came first, so concurrent unconditional writes
  all land, the last one winning (`RevisionSettings` of `@leyyo/entity`). A write that names a
  revision still answers 409 or 412 at once. To make the condition required, set
  `@Entity({ requireRevision: true })` (every route of the entity, GraphQL too) or
  `EntityApi(Product, { requireRevision: true })` (the routes of that contract only): `PUT`, `PATCH`
  and `DELETE` without `?revision` or an `If-Match` that names a revision (`*` names none) are then
  428, `RevisionRequiredError` (RFC 6585), and write nothing (entity-t788, entity-t789).
- The entity of an `EntityController` must have its repository when the application starts:
  `EntityControllerHost` (it joins the application with the package) checks it in a verify hook
  (`@OnVerify` of `@leyyo/core`, after every `@OnReady` hook and the loads they defer, so a
  repository made in an application's own `@OnReady` hook counts) and fails the start with
  `leyyo.entity.no-repository`, not the
  first call with a 500. The usual cause is a repository module that nothing imports; import it
  where the application starts (`src/main.ts`).
- An entity may serve a subset of the standard routes, named by their methods (`EntityRoute`):
  `EntityApi(Country, { routes: ['lookups', 'lookupsOf', 'lookup', 'list', 'one'] })` serves only
  those, `EntityApi(Bike, { except: ['remove', 'clone'] })` all but those; not both. The other
  methods stay on the class without a route, so the server answers 404 and a remote calling one
  fails. Another service that embeds the entity needs `lookupsOf`, `refsOf` and
  `refsByCode`.
- The lookups take options of the entity's own (`lookupOptions`): a class extending `LookupQuery`
  (the paging and `query`) whose own `@Query()` fields narrow `GET /lookups` and
  `GET /lookup-nodes`. Each option given is an `eq` on the `@Filterable` field of the entity with
  its name (a relation by its id), an empty one (`?kind=`) asks for the records without a value
  there (`null` or missing), an absent one for no condition; an option that names no filterable
  field fails at the definition (`leyyo.entity.http.invalid-lookup-options`). Another condition
  is an override of `lookups` on the controller.

  ```ts
  class CityLookupOptions extends LookupQuery {
    @Query()
    @Field('leyyo.core.PlainText | undefined')
    country?: string; // GET /cities/lookups?country=TR
  }

  @HttpApi('/cities')
  export class CityApi extends EntityApi(City, { lookupOptions: CityLookupOptions }) {}
  ```

- An entity whose `parent` relation points to itself (`@Relation(() => Category,
{ role: 'parent' })`) loads as a tree: `GET /lookup-nodes` answers one level, the roots without
  `parentId` (or with an empty one), the children of a node with `?parentId=<id>`, each a
  `LookupNode` of `@leyyo/entity-types` (its lookup, `parentId`, `hasChildren`); one report per
  page counts the children. Every other entity has no such route, and naming it in `routes` fails
  (`leyyo.entity.http.invalid-routes`). A `peer` relation to itself (`replacedBy`) makes no tree;
  two `parent` relations to itself, or one that is not `@Filterable`, fail `EntityApi`
  (`leyyo.entity.http.unclear-tree`).
- The API document says it (entity-815, entity-t854): the routes carry `@RouteDoc` of
  `@leyyo/common-http`, which `@leyyo/doc-openapi` writes, so this package does not depend on
  `@leyyo/doc`. `GET /lookup-nodes` has `x-leyyo.lookupTree` with the entity's FQN, by which a
  `tree` widget (`@Widget({ type: 'tree', options: { lookup } })`) finds the lookup it names, and
  each option of `GET /lookups` and `GET /lookup-nodes` says that an empty value asks for the
  records without one. `@Summary` and `@Description` of `@leyyo/doc` on an override win.
- `POST /lookups` and `POST /refs` answer `{ items, pagination: {} }`, in the order of the ids,
  without the missing ones and the ones the query filter hides (`getMany`). They and
  `POST /refs/find` take at most 1000 ids or codes; more is a `ValidationError` of the input.
- The bodies of `POST /filter` and `POST /report` are typed (`where`, `having`: `{ name, op, values }`,
  the `where` of a filter also `{ or: [...] }`, entity-t819;
  `op` one of `FilterOpItems`; `orderBy`: `{ name, direction }`, `asc` or `desc`; `values`:
  `{ as, fn, name }`); the repository checks the rest, each condition against the `@Field` type
  of its field (a number takes no `starts`, a text no number values; see "List filters" of
  `@leyyo/entity`), and answers `InvalidFilterError` (422). A ref is the record as other entities embed it: `{ id }` and the
  fields of its ref (`inRef`).
- `POST /refs/find` takes `{ codes }` (the values of the entity's `@Unique({ isCode: true })`
  field) and answers the refs found, each with its code under the code field's name
  (`{ id, code: 'CORVELLI', ... }`), `pagination: {}`; an entity without a code field answers no
  items. A service that embeds the entity sends here what `POST /refs` did not find as an id,
  since only the owner knows the form of its ids.
- `POST /rollups` with `{ isolation, via, fn, name?, where?, ids }` answers the values of another
  entity's `@Rollup` of this one, one per owner id a live record points to (`{ items: [{ id,
value }], pagination: {} }`): the service that stores or shows the rollup asks it through its
  remote, so the two entities need not be in one service (entity-830, entity-t867). The request
  is checked like a report (`via` a relation of one record; `via`, `name` and `where` fields a
  report may use, else 422). Like the refs it is for services only: the isolation is the
  calling service's word, and the count is a system read.
- The ref routes are for services only, never for front ends (entity-t472). `EntityController` puts
  `@Authenticate()`, `@RequireM2m()` and `@AllowM2m()` of `@leyyo/security` (a peer dependency) on
  `refsOf`, `refsByCode` and `ref`: the call is authenticated with the schemes of
  `authSchemes.defaults` (`jwt` unless the service sets others), a call without a token is 401,
  and only a machine token (a service, no user) passes; a user's token is 403
  (`UserTokenDeniedError`), whatever it is granted. A machine token passes the permission rules
  the service puts on its controller class. So every service that serves an entity installs a
  scheme (e.g. `@leyyo/security-jwt`), and every service that reads the refs sends its own
  machine token: its remote takes a `tokenProvider` of the client-credentials grant
  (`@Remote({ baseUrl, tokenProvider: oidcClientCredentials({ ... }) })` of `@leyyo/http`). The
  other routes keep the security the service gives its controller.
- A remote (`BikeRemote extends BikeApi`) has `lookupsOf`, `lookup`, `refsOf`,
  `refsByCode` and `ref` too, so another service reads the entity's lookups and refs
  through it, and resolves its codes.
