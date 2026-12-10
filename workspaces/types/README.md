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

   ░██
   ░██
░████████░██    ░██░████████  ░███████  ░███████
   ░██   ░██    ░██░██    ░██░██    ░██░██
   ░██   ░██    ░██░██    ░██░█████████ ░███████
   ░██   ░██   ░███░███   ░██░██              ░██
    ░████ ░█████░██░██░█████  ░███████  ░███████
                ░██░██
          ░███████ ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 types
🟩 stable

🟦 typescript

🟥 x-js-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/entity-types

Entity types of the Leyyo platform, for Node.js and front ends alike. Types and the lists
of its literals only: no other runtime code and no dependencies.

| Type               | What it is                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------- |
| `EntityId`         | the id of an entity: a string, a number or a `bigint` (sent as string)                               |
| `BaseRef`          | a ref: a relation or enum value stored in another record: `{ id }`                                   |
| `BaseLookup`       | a lookup: the short form for combos and auto-suggest: `{ id, name }`                                 |
| `DisplayLookup`    | a lookup with `icon`, `color`, `bgColor`, `url` for menus, combos and badges                         |
| `SysUser`          | who wrote a record, stored: `{ user, client, actor, kind, source }`, ids                             |
| `SysUserView`      | who wrote a record, in responses: `user`, `client`, `actor` as lookups                               |
| `RecordIdentity`   | a record's identity: `{ entity, id, isolation? }` (FQN, isolated only)                               |
| `RecordRef`        | a polymorphic relation as stored: `{ entity, id }`                                                   |
| `LookupWrap<T, E>` | a lookup with the values of its use in one record: `{ lookup: T, custom?: E }`                       |
| `TrashItem<T>`     | a record in the trash (`GET .../trash`): `{ trashId, deletedAt, deletedBy?, isCascaded, record: T }` |

## The `x-leyyo` object of a field

`@leyyo/entity` writes two properties into the `x-leyyo` object of a field's JSON Schema (next to
`widget` of `@leyyo/doc-types`), typed here as `EntityKeywordObject` (entity-t811):

- `relation: SchemaRelation` on a relation field: `{ target, kind, role }`, the target's FQN, its
  `RelationKind` and its `RelationRole`.
- `filter: SchemaFilter` on a field a list may filter (`@Filterable`):
  `{ ops?, isFavorite?, isRegex? }`, the `FilterOp`s of its type; a field without it is not
  filterable.
- `list: SchemaList` on a field of `@InList` or `@Sortable`: `{ isDefault?, isSortable? }`.
