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
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 entity
🟩 repository

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/entity

Entities of the Leyyo platform for Node.js: definitions, repositories, portions, isolation,
trash and cache-aside. Work in progress; see the design in leyyo/entity-mono's `docs/design.md`.

```bash
npm install @leyyo/core @leyyo/entity
```

## Search

Fields marked `@Search('high' | 'middle')` go into a search document per record; an attached hook
keeps them (`entities.hook(searchIndexHook(searches.get('main')))` over `@leyyo/search`, or a
transport; `{ models: [Product] }` gives entities hooks of their own, `{ override: true }` a default
that wins over them) and answers `list({ query })` and the pair search with ids. Documents go through the
outbox (`entity.record-written`) and `EntitySearchFeeder({ broker })`, which the application starts
like `EntityWorker`; `repo.reindex()` sends them all again. The design is in
[`docs/search.md`](../../docs/search.md).
