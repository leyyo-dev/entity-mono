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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/entity-http

The standard routes of a Leyyo entity as an HTTP contract of `@leyyo/common-http`: views, lists,
filters, pairs, portions, create, replace, patch, delete and clone, served from the entity's
repository.

```bash
npm install @leyyo/core @leyyo/common-http @leyyo/entity @leyyo/entity-http
```

```ts
@HttpApi('/products')
export class ProductApi extends EntityApi(Product) {}

@Controller()
export class ProductController extends EntityController(ProductApi, Product) {}

@Remote({ baseUrl: () => config.get(ShopConfig).url })
export class ProductRemote extends ProductApi {}
```

| Route                       | Method       | Does                                              |
| --------------------------- | ------------ | ------------------------------------------------- |
| `GET /pairs?limit&offset`   | `pairs`      | a page of pairs                                   |
| `POST /pairs`               | `pairsOf`    | the pairs of the ids in the body                  |
| `GET /pairs/:id`            | `pair`       | one pair                                          |
| `POST /portions`            | `portionsOf` | the portions of the ids in the body; for services |
| `GET /portions/:id`         | `portion`    | one portion; for services                         |
| `POST /filter?limit&offset` | `filter`     | a page of views that match the filter in the body |
| `GET ?limit&offset`         | `list`       | a page of views                                   |
| `POST`                      | `create`     | inserts; 201                                      |
| `GET /:id`                  | `one`        | one view                                          |
| `PUT /:id?revision`         | `replace`    | replaces the declared fields                      |
| `PATCH /:id?revision`       | `patch`      | changes the given fields                          |
| `DELETE /:id`               | `remove`     | to the trash, or for good without one; 204        |
| `POST /:id/clone`           | `clone`      | the clonable fields plus the body; 201            |

- The input DTOs come from the entity class, so its `@Field`s are checked before the repository
  sees them; relations and enums need `@Field('object')` (or `'object[]'`) too.
- Own routes go on the subclass; override a method to change a standard route.
- `POST /pairs` and `POST /portions` answer `{ items, pagination: {} }`, in the order of the ids,
  without the missing ones. A portion is the record as other entities embed it: `{ id }` and the
  fields of its portion (`inPortion`).
- The portion routes are meant for services, not for front ends. Like the pair routes they carry
  no security yet; the check of a service token comes with the IAM phase.
- A remote (`ProductRemote extends ProductApi`) has `pairsOf`, `pair`, `portionsOf` and `portion`
  too, so another service reads the entity's pairs and portions through it.
