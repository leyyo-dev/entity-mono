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

| Type             | What it is                                                                 |
| ---------------- | -------------------------------------------------------------------------- |
| `EntityId`       | the id of an entity: a string, a number or a `bigint` (sent as string)     |
| `Portion`        | a relation or enum value embedded in another entity: `{ id }`              |
| `Pair`           | the short form for combos and auto-suggest: `{ id, name }`                 |
| `SysUser`        | who wrote a record, stored: `{ user, client, actor, kind, source }`, ids   |
| `SysUserView`    | who wrote a record, in responses: `user`, `client`, `actor` as pairs       |
| `RecordRef`      | a record's identity: `{ entity, id, isolation? }` (FQN, isolated only)     |
| `RecordPortion`  | a polymorphic relation as stored: `{ entity, id }`                         |
| `PairWrap<T, E>` | a pair with the values of its use in one record: `{ pair: T, custom?: E }` |
