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

                                     ░██                 ░██
                                     ░██                 ░██
 ░████████░██░████░██████  ░████████ ░████████  ░████████░██
░██    ░██░███         ░██ ░██    ░██░██    ░██░██    ░██░██
░██    ░██░██     ░███████ ░██    ░██░██    ░██░██    ░██░██
░██   ░███░██    ░██   ░██ ░███   ░██░██    ░██░██   ░███░██
 ░█████░██░██     ░█████░██░██░█████ ░██    ░██ ░█████░██░██
       ░██                 ░██                        ░██
 ░███████                  ░██                        ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 graphql

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/entity-graphql

The standard GraphQL fields of a Leyyo entity, served from its repository with `@leyyo/graphql`:
queries, mutations and a batch field per relation that loads the related records.

```bash
npm install @leyyo/core @leyyo/common-http @leyyo/entity @leyyo/graphql @leyyo/entity-graphql
```

```ts
@GraphqlResolver(Product)
export class ProductResolver extends EntityResolver(Product) {}
```

| Method    | Field                                                  | Does                                   |
| --------- | ------------------------------------------------------ | -------------------------------------- |
| `one`     | `product(id)`                                          | one view                               |
| `list`    | `products(limit, offset)`                              | a page of views                        |
| `filter`  | `productsFilter(query, where, orderBy, limit, offset)` | a page of the views that match         |
| `pairs`   | `productPairs(query, limit, offset)`                   | a page of pairs                        |
| `create`  | `createProduct(...)`                                   | inserts                                |
| `replace` | `replaceProduct(id, revision, ...)`                    | replaces the declared fields           |
| `patch`   | `patchProduct(id, revision, ...)`                      | changes the given fields               |
| `remove`  | `removeProduct(id)`                                    | to the trash, or for good without one  |
| `clone`   | `cloneProduct(id, ...)`                                | the clonable fields and the given ones |

- A relation `country` (`{ id }` as stored) gets `countryRecord`, the view of the country, loaded
  with one `getMany` for every product of the operation; a relation of many gives a list.
- The arguments of the mutations come from the entity class, so its `@Field`s are checked before
  the repository sees them; relations and enums need `@Field('object')` (or `'object[]'`) too.
- The names come from the entity class (`Product` → `product`, `products`); give others with
  `EntityResolver(Product, { name, plural })`.
- Own fields go on the subclass; override a method to change a standard field.
