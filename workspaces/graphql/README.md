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
queries, mutations, relations typed as their pairs, and a batch field per relation that loads the
related records.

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
| `pairsOf` | `productPairsOf(ids)`                                  | the pairs of the ids, in their order   |
| `pair`    | `productPair(id)`                                      | one pair                               |
| `create`  | `createProduct(...)`                                   | inserts                                |
| `replace` | `replaceProduct(id, revision, ...)`                    | replaces the declared fields           |
| `patch`   | `patchProduct(id, revision, ...)`                      | changes the given fields               |
| `remove`  | `removeProduct(id)`                                    | to the trash, or for good without one  |
| `clone`   | `cloneProduct(id, ...)`                                | the clonable fields and the given ones |

- A relation is typed as the pair the views fill it with: `brand: BrandPair`, a relation of many
  `[BrandPair!]`. Every pair type implements `interface Pair { id name icon color bgColor url }`
  and adds the relations and enums of the entity's portion, typed with their own pair types
  (`model: BikeModelPair` with `brand: BrandPair`). A related record without a source is
  `{ id, name: "?{id}" }`, the same whether it never existed, was deleted or cannot be read.
- An enum is typed as the pair of its list: `category: BikeCategoryPair` for the list
  `velo.catalog.BikeCategory`, `[BikeCategoryPair!]` for many; `id: ID!` is the key (not a GraphQL
  enum), `name` its text. The list needs an FQN (`defineLiteral(BikeCategoryItems, ...)`), else
  `EntityResolver` throws `leyyo.entity.graphql.unnamed-enum`; `pairTypes.ofEnum(BikeCategoryItems)`
  gives its DTO class. One fragment renders any pair:

  ```graphql
  fragment short on Pair {
    id
    name
    icon
    color
  }
  {
    bikes {
      items {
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

- The pairs cost no read of their own: the views read each target entity once for the whole
  page, through the pair cache, the local repository or the remote's `pairsOf`. Six bikes of three
  brands with their models: the page (`find`, `count`), one `getMany` of the models and one
  `pairsOf` call for the three brands.
- `productPairsOf(ids)` takes at most 1000 ids and leaves out records that are gone or hidden, as
  `POST /products/pairs`; in the pair queries the nested relations of a pair are `null`.
- `pairTypes.of(Brand)` gives the DTO class of `BrandPair`, for own fields.
- A relation `brand` also gets `brandRecord`, the view of the brand, loaded with one `getMany`
  for every product of the operation; a relation of many gives a list. It needs a local
  repository of the target.
- Portions never reach GraphQL; only the pairs the views fill them with.
- The arguments of the mutations come from the entity class, so its `@Field`s are checked before
  the repository sees them; relations and enums need `@Field('object')` (or `'object[]'`) too,
  so a relation goes in as `{ id }`.
- The names come from the entity class (`Product` → `product`, `products`); give others with
  `EntityResolver(Product, { name, plural })`.
- Own fields go on the subclass; override a method to change a standard field.
