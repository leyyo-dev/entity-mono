import { fieldGuard } from '@leyyo/core';
import { createHash } from 'node:crypto';
import type { SearchBase, SearchCondition, SearchDocument, SearchIndexSpec } from '@leyyo/search';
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
   * The index of the documents, snake_case; `entity_search` by default. The lookup search uses a
   * second one, `{index}_suggest`, with the `high` and `middle` texts only; the searches of a
   * caller who may not see every field a third one, `{index}_fields`, with the texts by field.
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
    // How many documents of `{index}_fields` the record has.
    parts: 'number',
  },
};

/**
 * The texts of a record by field, one document per field: what a caller who may not see every
 * field searches, the documents of the hidden paths left out (`EntityIdSearch.hidden`).
 */
const FIELDS_SPEC: SearchIndexSpec = {
  fields: {
    entity: 'keyword',
    iso: { type: 'keyword', isArray: true },
    rid: 'keyword',
    // The path of the texts and the paths above it: `brand`, `brand.name`.
    paths: { type: 'keyword', isArray: true },
    level: 'keyword',
    text: { type: 'text', isArray: true },
  },
};

/**
 * The tombstones of records that left search: the revision they left with and when (epoch ms), so
 * a late document of the same record does not bring it back.
 */
const TOMBSTONE_SPEC: SearchIndexSpec = {
  fields: {
    entity: 'keyword',
    revision: 'number',
    at: 'number',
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

/** The texts of one field of a search document, with the paths that hide them. */
interface FieldTexts {
  readonly paths: readonly string[];
  readonly level: 'high' | 'middle' | 'low';
  readonly text: readonly string[];
}

/**
 * The texts of a search document by field, in the order of its keys: a text field as itself
 * (`name`), an object or a list of objects (a relation's search lookup, a DTO, an I18n text) key
 * by key (`brand.name`), with every text below it. A field is `high` or `middle` when a path of
 * that level is it, its field or lies below it.
 */
function fieldTexts(document: EntitySearchDocument): FieldTexts[] {
  const levelOf = (isAt: (path: string) => boolean): FieldTexts['level'] =>
    document.high.some(isAt) ? 'high' : document.middle.some(isAt) ? 'middle' : 'low';
  const out: FieldTexts[] = [];
  for (const [key, value] of Object.entries(document.data)) {
    if (SKIPPED.has(key)) {
      continue;
    }
    const objects = (Array.isArray(value) ? (value as unknown[]) : [value]).filter(
      (v): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v),
    );
    const own = (Array.isArray(value) ? (value as unknown[]) : [value]).filter(
      (v) => !objects.includes(v as Record<string, unknown>),
    );
    const text = allTexts(own);
    if (text.length > 0) {
      out.push({ paths: [key], level: levelOf((p) => p === key), text });
    }
    for (const sub of new Set(objects.flatMap((o) => Object.keys(o)))) {
      const below = SKIPPED.has(sub) ? [] : allTexts(objects.map((o) => o[sub]));
      if (below.length > 0) {
        const path = `${key}.${sub}`;
        // The field itself too: an I18n text is searched as `name`, its languages lie below it.
        const level = levelOf((p) => p === key || p === path || p.startsWith(`${path}.`));
        out.push({ paths: [key, path], level, text: below });
      }
    }
  }
  return out;
}

/** The time of a document's `updatedAt` in epoch ms, or `undefined` when it has none. */
function updatedAtOf(document: EntitySearchDocument): number | undefined {
  const value = document.data['updatedAt'];
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? undefined : time;
}

/**
 * Whether a tombstone refuses a document: the record left search at that revision or a newer one,
 * and the document was written before it left. A record inserted again with its id starts at
 * revision 1 again; its later `updatedAt` lets it in.
 */
function isBuried(document: EntitySearchDocument, tombstone: SearchDocument | undefined): boolean {
  const revision = tombstone?.['revision'];
  if (typeof revision !== 'number' || revision < document.revision) {
    return false;
  }
  const at = tombstone?.['at'];
  const updatedAt = updatedAtOf(document);
  return typeof at !== 'number' || updatedAt === undefined || updatedAt <= at;
}

/**
 * The entity hook of a search index of the process (`docs/search.md`, "Local"): keeps the search
 * documents of the records in an engine of `@leyyo/search` (any driver: memory, Meilisearch,
 * OpenSearch, ...) and answers searches of ids from it. The indexes are made when missing; a
 * document of an older revision never replaces a newer one; every search is limited to the
 * caller's isolation, and the search of a caller who may not see every field (`hidden` of the
 * request) to the texts of the fields it sees (`{index}_fields`, written while a security
 * package is installed; `repo.reindex()` fills it for the records written before).
 *
 * The writes of one record run one after another in the process, so two documents of a record in
 * flight never overtake each other. A record that left search leaves a tombstone with its revision
 * in `{index}_tombstone`, so a late document of that revision or an older one does not bring it
 * back. `@leyyo/search` has no conditional write, so two processes writing the same record at the
 * same moment can still land out of order (`docs/search.md`, section 4).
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
  const tombstones = `${main}_tombstone`;
  const byField = `${main}_fields`;
  const partIds = (id: string, from: number, to: number): string[] =>
    Array.from({ length: Math.max(0, to - from) }, (_, i) => `${id}_${String(from + i)}`);
  const partsOf = (stored: SearchDocument | undefined): number =>
    typeof stored?.['parts'] === 'number' ? stored['parts'] : 0;
  // The tail of the writes of each document id, so they run one after another.
  const writes = new Map<string, Promise<void>>();
  const inTurn = async (id: string, write: () => Promise<void>): Promise<void> => {
    const mine = (writes.get(id) ?? Promise.resolve()).then(write);
    const tail = mine.then(
      () => undefined,
      () => undefined,
    );
    writes.set(id, tail);
    try {
      await mine;
    } finally {
      if (writes.get(id) === tail) {
        writes.delete(id);
      }
    }
  };
  let ready: Promise<void> | undefined;
  const ensure = (): Promise<void> => {
    ready ??= Promise.all([
      engine.ensureIndex(main, MAIN_SPEC),
      engine.ensureIndex(suggest, SUGGEST_SPEC),
      engine.ensureIndex(tombstones, TOMBSTONE_SPEC),
      engine.ensureIndex(byField, FIELDS_SPEC),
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
  const upsert = async (id: string, document: EntitySearchDocument): Promise<void> => {
    const [[stored], [tombstone]] = await Promise.all([
      engine.get(main, [id]),
      engine.get(tombstones, [id]),
    ]);
    if (typeof stored?.['revision'] === 'number' && stored['revision'] > document.revision) {
      return;
    }
    if (isBuried(document, tombstone)) {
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
    // The texts by field only where field rules can hide one (a security package is installed):
    // a record written without them is not found by a caller who may not see every field.
    const fields = fieldGuard.hasHook ? fieldTexts(document) : [];
    const keys = { entity: base.entity, iso: base.iso, rid: base.rid };
    const stale = partIds(id, fields.length, partsOf(stored));
    await Promise.all([
      engine.upsert(main, [{ ...base, low: allTexts(document.data), parts: fields.length }]),
      engine.upsert(suggest, [base]),
      ...(fields.length === 0
        ? []
        : [
            engine.upsert(
              byField,
              fields.map((f, i) => ({ ...keys, ...f, id: `${id}_${String(i)}` })),
            ),
          ]),
      ...(stale.length === 0 ? [] : [engine.delete(byField, stale)]),
    ]);
  };
  const remove = async (id: string, key: EntityDocumentKey): Promise<void> => {
    if (key.revision !== undefined) {
      // The tombstone first: a document that comes while the record leaves is refused.
      await engine.upsert(tombstones, [
        { id, entity: key.entity, revision: key.revision, at: Date.now() },
      ]);
    }
    const [stored] = await engine.get(main, [id]);
    const parts = partIds(id, 0, partsOf(stored));
    await Promise.all([
      engine.delete(main, [id]),
      engine.delete(suggest, [id]),
      ...(parts.length === 0 ? [] : [engine.delete(byField, parts)]),
    ]);
  };
  /**
   * The ids a caller who may not see every field finds: by the texts of the fields outside the
   * hidden paths, each field searched on its own, so every word of the text stands in one field.
   */
  const searchVisible = async (request: EntityIdSearch): Promise<EntityIdSearchResult> => {
    const iso = isoOf(request.isolation);
    const where: SearchCondition[] = [
      { name: 'entity', op: 'eq', values: [request.entity] },
      ...(iso.length === 0 ? [] : [{ name: 'iso', op: 'includes' as const, values: iso }]),
      { name: 'paths', op: 'not-intersects', values: [...(request.hidden ?? [])] },
      ...(request.scope === 'suggest'
        ? [{ name: 'level', op: 'in' as const, values: ['high', 'middle'] }]
        : []),
    ];
    const limit = Math.min(Math.max(1, request.limit), WINDOW);
    const ids = new Set<string>();
    let read = 0;
    let total = 0;
    while (ids.size < limit && read < WINDOW) {
      const page = await engine.search(byField, {
        query: request.query,
        where,
        limit: Math.min(PAGE, WINDOW - read),
        offset: read,
      });
      total = page.total;
      read += page.items.length;
      for (const d of page.items) {
        const rid = d['rid'];
        if (ids.size < limit && (typeof rid === 'string' || typeof rid === 'number')) {
          ids.add(String(rid));
        }
      }
      if (page.items.length === 0 || read >= total) {
        break;
      }
    }
    return { ids: [...ids], more: total > read, isNarrowed: true };
  };
  return {
    async documentUpserted(document: EntitySearchDocument): Promise<void> {
      await ensure();
      const id = docIdOf(document);
      await inTurn(id, () => upsert(id, document));
    },

    async documentDeleted(key: EntityDocumentKey): Promise<void> {
      await ensure();
      const id = docIdOf(key);
      await inTurn(id, () => remove(id, key));
    },

    async searchIds(request: EntityIdSearch): Promise<EntityIdSearchResult> {
      await ensure();
      if (request.hidden !== undefined && request.hidden.length > 0) {
        return searchVisible(request);
      }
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
