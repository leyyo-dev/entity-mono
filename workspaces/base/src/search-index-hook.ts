import { createHash } from 'node:crypto';
import type { SearchBase, SearchCondition, SearchIndexSpec } from '@leyyo/search';
import type {
  EntityDocumentKey,
  EntityHook,
  EntityIdSearch,
  EntityIdSearchResult,
  EntitySearchDocument,
} from './search.ts';

/** Options of `searchIndexHook`. */
export interface SearchIndexHookOptions {
  /**
   * The index of the documents, snake_case; `entity_search` by default. The pair search uses a
   * second one, `{index}_suggest`, with the `high` and `middle` texts only.
   */
  readonly index?: string;
}

/** A search engine answers at most this many documents per page, and this far into a result. */
const PAGE = 250;
const WINDOW = 1000;

/** Keys of a document whose texts are not searched: ids, links and system fields. */
const SKIPPED = new Set(['id', 'urn', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'url']);

/**
 * An ISO 8601 time; dates are not searched as text.
 * @see ISO 8601
 */
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

const MAIN_SPEC: SearchIndexSpec = {
  fields: {
    entity: 'keyword',
    iso: { type: 'keyword', isArray: true },
    rid: 'keyword',
    revision: 'number',
    high: { type: 'text', isArray: true },
    middle: { type: 'text', isArray: true },
    low: { type: 'text', isArray: true },
  },
};

const SUGGEST_SPEC: SearchIndexSpec = {
  fields: {
    entity: 'keyword',
    iso: { type: 'keyword', isArray: true },
    rid: 'keyword',
    revision: 'number',
    high: { type: 'text', isArray: true },
    middle: { type: 'text', isArray: true },
  },
};

/** The isolation values as keywords: `tenant=t1`. */
const isoOf = (isolation: Readonly<Record<string, string>> | undefined): string[] =>
  Object.entries(isolation ?? {}).map(([k, v]) => `${k}=${v}`);

/** The id of a record's document: a digest of its entity, isolation and id, safe for every engine. */
const docIdOf = (key: EntityDocumentKey): string =>
  createHash('sha256')
    .update(`${key.entity}\u0000${isoOf(key.isolation).sort().join('&')}\u0000${key.id}`)
    .digest('hex')
    .slice(0, 40);

/** The texts of a value: a text, the languages of an I18n text, the texts of an array. */
function textsOf(value: unknown): string[] {
  if (typeof value === 'string') {
    return value === '' || DATE.test(value) ? [] : [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(textsOf);
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value).filter((v): v is string => typeof v === 'string' && v !== '');
  }
  return [];
}

/** The texts at a path (`brand.name`), arrays followed on the way. */
function textsAt(value: unknown, path: readonly string[]): string[] {
  const [head, ...rest] = path;
  if (head === undefined) {
    return textsOf(value);
  }
  if (Array.isArray(value)) {
    return value.flatMap((v) => textsAt(v, path));
  }
  if (value !== null && typeof value === 'object') {
    return textsAt((value as Record<string, unknown>)[head], rest);
  }
  return [];
}

/** Every text of a document, its skipped keys left out. */
function allTexts(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(allTexts);
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => (SKIPPED.has(k) ? [] : allTexts(v)));
  }
  return textsOf(value);
}

/**
 * The entity hook of a search index of the process (`docs/search.md`, "Local"): keeps the search
 * documents of the records in an engine of `@leyyo/search` (any driver: memory, Meilisearch,
 * OpenSearch, ...) and answers searches of ids from it. The indexes are made when missing; a
 * document of an older revision never replaces a newer one; every search is limited to the
 * caller's isolation.
 *
 * ```ts
 * entities.hook(searchIndexHook(searches.get('main')));
 * ```
 */
export function searchIndexHook(
  engine: SearchBase,
  options: SearchIndexHookOptions = {},
): EntityHook {
  const main = options.index ?? 'entity_search';
  const suggest = `${main}_suggest`;
  let ready: Promise<void> | undefined;
  const ensure = (): Promise<void> => {
    ready ??= Promise.all([
      engine.ensureIndex(main, MAIN_SPEC),
      engine.ensureIndex(suggest, SUGGEST_SPEC),
    ]).then(
      () => undefined,
      (e: unknown) => {
        // A failed attempt is tried again by the next call.
        ready = undefined;
        throw e;
      },
    );
    return ready;
  };
  return {
    async documentUpserted(document: EntitySearchDocument): Promise<void> {
      await ensure();
      const id = docIdOf(document);
      const [stored] = await engine.get(main, [id]);
      if (typeof stored?.['revision'] === 'number' && stored['revision'] > document.revision) {
        return;
      }
      const base = {
        id,
        entity: document.entity,
        iso: isoOf(document.isolation),
        rid: document.id,
        revision: document.revision,
        high: document.high.flatMap((p) => textsAt(document.data, p.split('.'))),
        middle: document.middle.flatMap((p) => textsAt(document.data, p.split('.'))),
      };
      await Promise.all([
        engine.upsert(main, [{ ...base, low: allTexts(document.data) }]),
        engine.upsert(suggest, [base]),
      ]);
    },

    async documentDeleted(key: EntityDocumentKey): Promise<void> {
      await ensure();
      const id = docIdOf(key);
      await Promise.all([engine.delete(main, [id]), engine.delete(suggest, [id])]);
    },

    async searchIds(request: EntityIdSearch): Promise<EntityIdSearchResult> {
      await ensure();
      const iso = isoOf(request.isolation);
      const where: SearchCondition[] = [
        { name: 'entity', op: 'eq', values: [request.entity] },
        ...(iso.length === 0 ? [] : [{ name: 'iso', op: 'includes' as const, values: iso }]),
      ];
      const index = request.scope === 'suggest' ? suggest : main;
      const limit = Math.min(Math.max(1, request.limit), WINDOW);
      const ids: string[] = [];
      let total = 0;
      while (ids.length < limit) {
        const page = await engine.search(index, {
          query: request.query,
          where,
          limit: Math.min(PAGE, limit - ids.length),
          offset: ids.length,
        });
        total = page.total;
        ids.push(...page.items.map((d) => String(d['rid'] as string | number)));
        if (page.items.length === 0 || ids.length >= total) {
          break;
        }
      }
      return { ids, more: total > ids.length };
    },
  };
}
