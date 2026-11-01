import { randomUUID } from 'node:crypto';
import { DeveloperError, fieldsOf, logger, type AnyClass } from '@leyyo/core';
import { cache, CacheUnavailableError, type CacheConnection } from '@leyyo/cache';
import {
  DocumentChangedError,
  DocumentExistsError,
  documents,
  type DocumentCollection,
  type DocumentCondition,
  type DocumentOrder,
  type DocumentStore,
  type DocumentTransaction,
} from '@leyyo/document';
import {
  PairKeyItems,
  type FilterRequest,
  type ListResponse,
  type Pair,
  type SysUser,
} from '@leyyo/entity-types';
import { entityContext } from './context.ts';
import type { EntityDocument } from './decorators.ts';
import {
  FilterFieldError,
  InvalidPortionError,
  IsolationMissingError,
  RecordNotFoundError,
  RelationNotFoundError,
  RevisionConflictError,
  UniqueConflictError,
  UnknownFieldError,
} from './errors.ts';
import type { EntityGraph } from './graph.ts';
import { entityMeta, type EntityDefinition, type EntityField, type PortionShape } from './meta.ts';
import { ENTITY_TOPICS, type OutboxEvent } from './outbox.ts';
import { repositories, type RepositoriesImpl } from './repositories.ts';

/** Where a repository keeps its records. */
export interface RepoOptions {
  /** The document store, by name; `default` when missing. */
  readonly store?: string;
  /** The collection of the records. */
  readonly collection: string;
  /** The collection of the trash records; `trashes` when missing. */
  readonly trashCollection?: string;
  /** The collection of outbox events; `outbox` when missing (see `OutboxRelay`). */
  readonly outboxCollection?: string;
  /** The cache connection, by name; no cache when missing. */
  readonly cache?: string;
  /** Short kebab-case name in cache keys and URNs; from the FQN when missing (`OrderLine` → `order-line`). */
  readonly name?: string;
  /** How new ids are made: a UUID (default), a counter per isolation, or given by the caller. */
  readonly ids?: 'uuid' | 'counter' | 'given';
}

/** The window of a list: corrected to 1–100 records and a non-negative offset. */
export interface ListWindow {
  readonly limit?: number;
  readonly offset?: number;
  /** Reads writes made just before; slower. */
  readonly isConsistent?: boolean;
}

/** Options of `update` and `replace`. */
export interface UpdateOptions {
  /** The revision the caller read; a different one fails with `RevisionConflictError`. */
  readonly revision?: number;
  /** Fields to remove. */
  readonly unset?: readonly string[];
}

interface UniqueEntry {
  readonly field: string;
  readonly key: string;
  readonly value: string;
}

/** A relation to follow while filling views. */
interface Edge {
  readonly name: string;
  readonly target: AnyClass;
  readonly shape: PortionShape;
}

/** A portion found in a view, waiting for its source's pair. */
interface Slot {
  readonly target: AnyClass;
  readonly portion: EntityDocument;
}

const SYSTEM = ['id', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];
const ALWAYS_LISTABLE = ['id', 'createdAt', 'updatedAt'];
const NEGATIVE = '!';
const TTL = 600;
const NEGATIVE_TTL = 300;
const LIMIT = { min: 1, max: 100, default: 20 };

const log = logger.named('leyyo.entity.repo');
const registry = repositories as RepositoriesImpl;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The text of a unique value: a portion counts by its id. */
const scalar = (v: unknown): string => {
  const raw = isObject(v) && v['id'] !== undefined ? v['id'] : v;
  if (typeof raw === 'string') {
    return raw;
  }
  return ['number', 'boolean', 'bigint'].includes(typeof raw) ? String(raw) : JSON.stringify(raw);
};

const kebab = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();

/**
 * The repository of an entity: reads through the cache (cache-aside, negative entries, one store
 * read per key at a time), writes with system fields, portions, unique keys and revisions, and keeps
 * every read and write inside the caller's isolation and away from trashed records.
 *
 * ```ts
 * @Injectable()
 * class ProductRepo extends Repo<Product> {
 *   constructor() { super(Product, { collection: 'products', cache: 'main' }); }
 * }
 * ```
 */
export abstract class Repo<T extends EntityDocument = EntityDocument> {
  /** The entity class. */
  readonly cls: AnyClass;
  /** Short name in cache keys and URNs. */
  readonly name: string;
  private readonly _options: RepoOptions;
  private readonly _flights = new Map<string, Promise<T | undefined>>();
  private _isVerified = false;
  private _graphCache: EntityGraph | undefined;

  /**
   * Registers the repository of the entity.
   * @throws {DeveloperError} `leyyo.entity.not-entity`, `leyyo.entity.duplicate-repository`.
   */
  protected constructor(cls: AnyClass, options: RepoOptions) {
    const def = entityMeta.of(cls);
    this.cls = cls;
    this._options = options;
    this.name = options.name ?? kebab(def.fqn.split('.').pop() ?? cls.name);
    registry.add(cls, this);
  }

  /** The definition of the entity. */
  get definition(): EntityDefinition {
    return entityMeta.of(this.cls);
  }

  // region reads

  /** The live record of the id, or `undefined`. */
  async find(id: string | number): Promise<T | undefined> {
    return this._load(this._iso(), String(id));
  }

  /**
   * The live record of the id.
   * @throws {RecordNotFoundError} When there is none.
   */
  async get(id: string | number): Promise<T> {
    return this._found(await this.find(id), id);
  }

  /** The live records of the ids, in their order; `undefined` for each missing one. */
  async getMany(ids: readonly (string | number)[]): Promise<(T | undefined)[]> {
    const iso = this._iso();
    return Promise.all(ids.map((id) => this._load(iso, String(id))));
  }

  /** Whether a live record of the id exists. */
  async exists(id: string | number): Promise<boolean> {
    return (await this.find(id)) !== undefined;
  }

  /**
   * The live record whose unique field has the value, or `undefined`.
   * @throws {DeveloperError} `leyyo.entity.not-unique` for a field that is not unique on its own.
   */
  async findBy(field: string, value: unknown): Promise<T | undefined> {
    const spec = this.definition.fields.get(field)?.unique;
    if (spec === undefined || spec.with.length > 0) {
      throw new DeveloperError(
        'leyyo.entity.not-unique',
        'findBy needs a field unique on its own',
        {
          entity: this.definition.fqn,
          field,
        },
      );
    }
    const iso = this._iso();
    const text = scalar(value);
    const link = this._cacheKey(iso, field, encodeURIComponent(text));
    const linked = await this._cacheGet(link);
    if (linked === NEGATIVE) {
      return undefined;
    }
    if (linked !== undefined) {
      const doc = await this._load(iso, linked);
      if (doc !== undefined && scalar(doc[field]) === text) {
        return doc;
      }
      await this._cacheDelete([link]);
    }
    const keyDoc = await this._collection().get(this._uniqueKey(field, iso, [text]));
    const id = keyDoc === undefined ? undefined : String(keyDoc.value['id']);
    const doc = id === undefined ? undefined : await this._load(iso, id);
    if (doc === undefined || scalar(doc[field]) !== text) {
      await this._cacheSet(link, NEGATIVE, NEGATIVE_TTL);
      return undefined;
    }
    await this._cacheSet(link, String(doc['id']), TTL);
    await this._cacheLink(iso, String(doc['id']), [link]);
    return doc;
  }

  /**
   * The live record whose unique field has the value.
   * @throws {RecordNotFoundError} When there is none.
   */
  async getBy(field: string, value: unknown): Promise<T> {
    return this._found(await this.findBy(field, value), scalar(value));
  }

  /**
   * A page of the live records that match the filter, with the paging really used.
   * @throws {FilterFieldError} For a field that is not filterable or sortable, or a search text.
   */
  async list(request: FilterRequest = {}, window: ListWindow = {}): Promise<ListResponse<T>> {
    const def = this.definition;
    if (request.query !== undefined && request.query !== '') {
      throw new FilterFieldError({ entity: def.fqn, field: 'query', use: 'search' });
    }
    const where = this._baseWhere(this._iso());
    for (const c of request.where ?? []) {
      this._checkListField(c.name, 'filter');
      where.push({
        path: c.name,
        op: c.op,
        ...(c.values === undefined ? {} : { values: c.values }),
      });
    }
    const orderBy: DocumentOrder[] = (request.orderBy ?? []).map((o) => {
      this._checkListField(o.name, 'sort');
      return { path: o.name, direction: o.direction };
    });
    const limit = Math.min(
      LIMIT.max,
      Math.max(LIMIT.min, Math.trunc(window.limit ?? LIMIT.default)),
    );
    const offset = Math.max(0, Math.trunc(window.offset ?? 0));
    const isConsistent = window.isConsistent === true;
    const col = this._collection();
    const [records, total] = await Promise.all([
      col.find({ where, orderBy, limit, offset, isConsistent }),
      col.count(where, { isConsistent }),
    ]);
    return {
      items: records.map((r) => this._upgrade(r.value)),
      pagination: { limit, offset, total },
    };
  }

  // endregion
  // region writes

  /**
   * Writes a new record: an id when it has none, the isolation, derived fields, portions, system
   * fields and unique keys. Returns the stored record.
   * @throws {UniqueConflictError} When the id or a unique value is taken.
   * @throws {UnknownFieldError}, {InvalidPortionError}, {RelationNotFoundError}.
   */
  async insert(input: Partial<T>): Promise<T> {
    const def = this.definition;
    const iso = this._iso();
    const doc = this._clean(input);
    doc['id'] = await this._newId(iso, (input as EntityDocument)['id']);
    def.isolation.forEach((name, i) => (doc[name] = { id: iso[i] }));
    this._derive(doc, undefined, Object.keys(doc));
    await this.beforeInsert?.(doc as T);
    await this._portions(doc, Object.keys(doc));
    const now = new Date().toISOString();
    const user = this._user();
    Object.assign(doc, {
      createdAt: now,
      createdBy: user,
      updatedAt: now,
      updatedBy: user,
      _revision: 1,
    });
    if (def.schema !== undefined) {
      doc['_schema'] = def.schema;
    }
    const id = String(doc['id']);
    const key = this._docKey(iso, id);
    const uniques = this._uniques(doc, iso);
    const col = this._collection();
    if (uniques.length === 0) {
      await col.insert(key, doc).catch((e: unknown) => this._conflict(e, 'id'));
    } else {
      await this._transaction(async (tx) => {
        await tx.insert(col, key, doc).catch((e: unknown) => this._conflict(e, 'id'));
        for (const u of uniques) {
          await tx.insert(col, u.key, { id }).catch((e: unknown) => this._conflict(e, u.field));
        }
      });
    }
    await this._cacheDelete([
      this._cacheKey(iso, 'id', id),
      ...uniques.map((u) => this._cacheKey(iso, u.field, encodeURIComponent(u.value))),
    ]);
    await this.afterInsert?.(doc as T);
    return doc as T;
  }

  /**
   * Changes fields of a live record; derived fields, portions and unique keys follow. Returns the
   * stored record.
   * @throws {RecordNotFoundError}, {RevisionConflictError}, {UniqueConflictError}, {UnknownFieldError},
   * {InvalidPortionError}, {RelationNotFoundError}.
   */
  async update(id: string | number, changes: Partial<T>, options: UpdateOptions = {}): Promise<T> {
    const iso = this._iso();
    const key = this._docKey(iso, String(id));
    const record = await this._collection().get(key);
    if (record === undefined || record.value['_trashId'] !== undefined) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    const current = this._upgrade(record.value) as EntityDocument;
    if (options.revision !== undefined && options.revision !== current['_revision']) {
      throw new RevisionConflictError({ entity: this.definition.fqn, id });
    }
    const patch = this._clean(changes);
    const next: EntityDocument = { ...current, ...patch };
    const unset = (options.unset ?? []).filter((n) => !this._isProtected(n));
    unset.forEach((n) => Reflect.deleteProperty(next, n));
    const changed = [...Object.keys(patch), ...unset];
    this._derive(next, current, changed);
    await this.beforeUpdate?.(next as T, current as T);
    await this._portions(next, changed);
    Object.assign(next, {
      updatedAt: new Date().toISOString(),
      updatedBy: this._user(),
      _revision: (current['_revision'] as number) + 1,
    });
    if (this.definition.schema !== undefined) {
      next['_schema'] = this.definition.schema;
    }
    const before = this._uniques(current, iso);
    const after = this._uniques(next, iso);
    const removed = before.filter((b) => !after.some((a) => a.key === b.key));
    const added = after.filter((a) => !before.some((b) => b.key === a.key));
    const col = this._collection();
    const changedPortion = this._isSource()
      ? Object.keys(entityMeta.portion(this.cls)).filter(
          (f) => JSON.stringify(current[f]) !== JSON.stringify(next[f]),
        )
      : [];
    const event =
      changedPortion.length === 0
        ? undefined
        : this._event(ENTITY_TOPICS.portionChanged, iso, next, { fields: changedPortion });
    if (removed.length === 0 && added.length === 0 && event === undefined) {
      await col
        .replace(key, next, record.cas === undefined ? {} : { cas: record.cas })
        .catch((e: unknown) => this._changed(e, id));
    } else {
      await this._transaction(async (tx) => {
        const read = await tx.get(col, key);
        if (read === undefined || read.value['_revision'] !== current['_revision']) {
          throw new RevisionConflictError({ entity: this.definition.fqn, id });
        }
        await tx.replace(col, read, next);
        await this._removeKeys(tx, removed);
        for (const u of added) {
          await tx
            .insert(col, u.key, { id: String(id) })
            .catch((e: unknown) => this._conflict(e, u.field));
        }
        await this._emit(tx, event);
      });
    }
    await this._invalidate(iso, String(id), next['_revision'] as number, [...before, ...after]);
    await this.afterUpdate?.(next as T, current as T);
    return next as T;
  }

  /**
   * Replaces the declared fields of a live record with the input: declared fields it leaves out are
   * removed; unknown stored fields stay when the entity preserves them.
   */
  async replace(
    id: string | number,
    input: Partial<T>,
    options: Omit<UpdateOptions, 'unset'> = {},
  ): Promise<T> {
    const given = Object.keys(input);
    const unset = this._declared().filter((n) => !given.includes(n) && !this._isProtected(n));
    return this.update(id, input, { ...options, unset });
  }

  /**
   * Moves a live record to the trash; returns the trash id, which `recover` takes. Its unique values
   * become free.
   * @throws {RecordNotFoundError}; {DeveloperError} `leyyo.entity.no-soft-delete`.
   */
  async trash(id: string | number): Promise<string> {
    const def = this.definition;
    if (!def.hasSoftDelete) {
      throw new DeveloperError('leyyo.entity.no-soft-delete', 'The entity has no trash', {
        entity: def.fqn,
      });
    }
    const iso = this._iso();
    const key = this._docKey(iso, String(id));
    const col = this._collection();
    const trashId = randomUUID();
    const now = new Date().toISOString();
    const user = this._user();
    let revision = 0;
    let uniques: UniqueEntry[] = [];
    await this._transaction(async (tx) => {
      const read = await tx.get(col, key);
      if (read === undefined || read.value['_trashId'] !== undefined) {
        throw new RecordNotFoundError({ entity: def.fqn, id });
      }
      const current = this._upgrade(read.value) as EntityDocument;
      revision = (current['_revision'] as number) + 1;
      uniques = this._uniques(current, iso);
      await tx.replace(col, read, {
        ...current,
        _trashId: trashId,
        updatedAt: now,
        updatedBy: user,
        _revision: revision,
      });
      await this._removeKeys(tx, uniques);
      const record: EntityDocument = {
        id: trashId,
        entity: def.fqn,
        ids: [String(id)],
        count: 1,
        createdAt: now,
        createdBy: user,
      };
      def.isolation.forEach((name, i) => (record[name] = { id: iso[i] }));
      await tx.insert(this._trashCollection(), this._docKey(iso, trashId), record);
      if (this._deleteMatters()) {
        await this._emit(
          tx,
          this._event(
            ENTITY_TOPICS.recordTrashed,
            iso,
            { ...current, _revision: revision },
            { trashId },
          ),
        );
      }
    });
    await this._invalidate(iso, String(id), revision, uniques);
    return trashId;
  }

  /**
   * Brings back what one `trash` call moved; records trashed by other calls stay. Returns how many
   * came back.
   * @throws {RecordNotFoundError} For an unknown trash id; {UniqueConflictError} when a unique value
   * was taken meanwhile (nothing comes back then).
   */
  async recover(trashId: string): Promise<number> {
    const iso = this._iso();
    const col = this._collection();
    const trashCol = this._trashCollection();
    const trashKey = this._docKey(iso, trashId);
    let count = 0;
    const restored: [string, number, UniqueEntry[]][] = [];
    await this._transaction(async (tx) => {
      const trashRecord = await tx.get(trashCol, trashKey);
      if (trashRecord?.value['entity'] !== this.definition.fqn) {
        throw new RecordNotFoundError({ entity: 'trash', id: trashId });
      }
      for (const id of trashRecord.value['ids'] as string[]) {
        const read = await tx.get(col, this._docKey(iso, id));
        if (read?.value['_trashId'] !== trashId) {
          continue;
        }
        const next: EntityDocument = { ...this._upgrade(read.value) };
        delete next['_trashId'];
        const revision = (next['_revision'] as number) + 1;
        Object.assign(next, {
          updatedAt: new Date().toISOString(),
          updatedBy: this._user(),
          _revision: revision,
        });
        await tx.replace(col, read, next);
        const uniques = this._uniques(next, iso);
        for (const u of uniques) {
          await tx.insert(col, u.key, { id }).catch((e: unknown) => this._conflict(e, u.field));
        }
        restored.push([id, revision, uniques]);
        count++;
        if (this._deleteMatters()) {
          await this._emit(tx, this._event(ENTITY_TOPICS.recordRecovered, iso, next, { trashId }));
        }
      }
      await tx.remove(trashCol, trashRecord);
    });
    for (const [id, revision, uniques] of restored) {
      await this._invalidate(iso, id, revision, uniques);
    }
    return count;
  }

  /**
   * Deletes a record for good, trashed or not, with its unique keys.
   * @throws {RecordNotFoundError} When there is none.
   */
  async remove(id: string | number): Promise<void> {
    const iso = this._iso();
    const key = this._docKey(iso, String(id));
    const col = this._collection();
    let uniques: UniqueEntry[] = [];
    let revision = 0;
    await this._transaction(async (tx) => {
      const read = await tx.get(col, key);
      if (read === undefined) {
        throw new RecordNotFoundError({ entity: this.definition.fqn, id });
      }
      revision = (read.value['_revision'] as number) + 1;
      if (read.value['_trashId'] === undefined) {
        uniques = this._uniques(read.value, iso);
        await this._removeKeys(tx, uniques);
      }
      await tx.remove(col, read);
      if (this._deleteMatters()) {
        await this._emit(
          tx,
          this._event(ENTITY_TOPICS.recordRemoved, iso, { ...read.value, _revision: revision }, {}),
        );
      }
    });
    await this._invalidate(iso, String(id), revision, uniques);
  }

  // endregion
  // region projections

  /** The record as clients see it: without `_` fields, I18n fields in the caller's language, with its URN. */
  view(doc: T): EntityDocument {
    const out: EntityDocument = {};
    for (const [k, v] of Object.entries(doc)) {
      if (!k.startsWith('_')) {
        out[k] = this.definition.fields.get(k)?.flags.isI18n === true ? this._text(v) : v;
      }
    }
    out['urn'] = this.urn(doc);
    return out;
  }

  /**
   * Views with their portions filled: every portion, nested ones included, gets the pair of its
   * source (`brand: { id, name, country: { id, name } }`), read with one `getMany` per target
   * entity. A source that no longer exists (or is marked deleted) gives `isDeleted: true`.
   */
  async views(docs: readonly T[]): Promise<EntityDocument[]> {
    const views = docs.map((d) => structuredClone(this.view(d)));
    const slots: Slot[] = [];
    for (const view of views) {
      this._collect(view, this._ownEdges(), slots);
    }
    const byTarget = new Map<AnyClass, Slot[]>();
    for (const slot of slots) {
      byTarget.set(slot.target, [...(byTarget.get(slot.target) ?? []), slot]);
    }
    for (const [target, group] of byTarget) {
      const repo = registry.find(target);
      if (repo === undefined) {
        continue;
      }
      const ids = [...new Set(group.map((g) => scalar(g.portion['id'])))];
      const found = await repo.getMany(ids);
      const pairs = new Map(
        found.flatMap((d) => {
          if (d === undefined) {
            return [];
          }
          const pair = repo.pair(d);
          return [[pair.id, pair] as const];
        }),
      );
      for (const { portion } of group) {
        const pair = pairs.get(scalar(portion['id']));
        const isMarked = portion['_trashId'] !== undefined;
        Reflect.deleteProperty(portion, '_trashId');
        if (pair === undefined || isMarked) {
          portion['isDeleted'] = true;
        } else {
          for (const key of PairKeyItems) {
            if (pair[key] !== undefined) {
              portion[key] = pair[key];
            }
          }
        }
      }
    }
    return views;
  }

  /** One view with its portions filled; see `views`. */
  async viewOf(doc: T): Promise<EntityDocument> {
    const [view] = await this.views([doc]);
    return view ?? this.view(doc);
  }

  /**
   * The pair for combos and auto-suggest: `{ id, name, icon, color, bgColor, url }`, each key from
   * its field or function; texts in the caller's language; the name falls back to the id, the other
   * keys are left out when empty.
   */
  pair(doc: T): Pair {
    const id = String(doc['id']);
    const { fields, computed } = this.definition.pair;
    const pair: Pair = { id, name: id };
    for (const key of PairKeyItems) {
      const compute = computed[key];
      const field = fields[key];
      const value =
        compute !== undefined
          ? compute(doc)
          : field === undefined
            ? undefined
            : this._text(doc[field]);
      if (value !== undefined && value !== '') {
        pair[key] = value;
      }
    }
    return pair;
  }

  /** The record as other entities embed it: `{ id }` and the fields of its portion. */
  portion(doc: T): EntityDocument {
    return this._pick(doc, entityMeta.portion(this.cls));
  }

  /** The pairs of the ids, in their order; missing ones are left out. */
  async pairs(ids: readonly (string | number)[]): Promise<Pair[]> {
    return (await this.getMany(ids)).flatMap((d) => (d === undefined ? [] : [this.pair(d)]));
  }

  /** `<name>:<isolation values>:<id>`, the record's name across services. */
  urn(doc: T): string {
    const iso = this.definition.isolation.map((n) => scalar(doc[n]));
    return [this.name, ...iso, String(doc['id'])].join(':');
  }

  // endregion
  // region hooks

  /** Runs before an insert, after derived fields; may change the record or throw to refuse it. */
  protected beforeInsert?(doc: T): Promise<void>;

  /** Runs after an insert was written. */
  protected afterInsert?(doc: T): Promise<void>;

  /** Runs before an update or replace, after derived fields; may change `next` or throw. */
  protected beforeUpdate?(next: T, current: T): Promise<void>;

  /** Runs after an update or replace was written. */
  protected afterUpdate?(next: T, current: T): Promise<void>;

  // endregion
  // region internals

  /** The relation fields of the entity, with their targets and the shapes they store. */
  private _ownEdges(): Edge[] {
    return [...this.definition.fields.values()].flatMap((f) =>
      f.relation === undefined
        ? []
        : [
            {
              name: f.name,
              target: f.relation.target,
              shape: entityMeta.portion(f.relation.target),
            },
          ],
    );
  }

  /** Every portion under `holder` along the edges, nested ones included. */
  private _collect(holder: EntityDocument, edges: readonly Edge[], slots: Slot[]): void {
    for (const edge of edges) {
      const value = holder[edge.name];
      const items = Array.isArray(value) ? (value as unknown[]) : [value];
      for (const item of items) {
        if (!isObject(item) || item['id'] === undefined) {
          continue;
        }
        slots.push({ target: edge.target, portion: item });
        const nested = Object.entries(edge.shape).flatMap(([name, node]) =>
          node.kind === 'relation' && node.target !== undefined
            ? [{ name, target: node.target, shape: node.shape }]
            : [],
        );
        this._collect(item, nested, slots);
      }
    }
  }

  /** The dependency graph of every entity defined so far; built once, at the first write. */
  private _graph(): EntityGraph {
    this._graphCache ??= entityMeta.graph();
    return this._graphCache;
  }

  /** Whether another entity follows this one's portion (a `current` path to it). */
  private _isSource(): boolean {
    return this._graph().currentPathsTo(this.cls).length > 0;
  }

  /** Whether a relation to this entity marks or cascades when a record is deleted. */
  private _deleteMatters(): boolean {
    return this._graph()
      .edgesTo(this.cls)
      .some((e) => e.onDelete !== 'keep');
  }

  /** An outbox event about a record. */
  private _event(
    topic: string,
    iso: readonly string[],
    doc: EntityDocument,
    extra: { readonly trashId?: string; readonly fields?: readonly string[] },
  ): OutboxEvent {
    const isolation = Object.fromEntries(
      this.definition.isolation.map((n, i) => [n, iso[i] ?? '']),
    );
    const urn = this.urn(doc as T);
    return {
      id: randomUUID(),
      topic,
      key: urn,
      data: {
        urn,
        entity: this.definition.fqn,
        id: scalar(doc['id']),
        revision: doc['_revision'] as number,
        isolation,
        ...extra,
      },
      dataVersion: 1,
      createdAt: new Date().toISOString(),
    };
  }

  /** Writes the event to the outbox in the transaction of its record. */
  private async _emit(tx: DocumentTransaction, event: OutboxEvent | undefined): Promise<void> {
    if (event !== undefined) {
      await tx.insert(this._outboxCollection(), event.id, event as unknown as EntityDocument);
    }
  }

  private _outboxCollection(): DocumentCollection {
    return this._store().collection(this._options.outboxCollection ?? 'outbox');
  }

  private _found(doc: T | undefined, id: string | number): T {
    if (doc === undefined) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    return doc;
  }

  private _store(): DocumentStore {
    return documents.get(this._options.store ?? 'default');
  }

  private _collection(): DocumentCollection {
    this._verify();
    return this._store().collection(this._options.collection);
  }

  private _trashCollection(): DocumentCollection {
    return this._store().collection(this._options.trashCollection ?? 'trashes');
  }

  private _cache(): CacheConnection | undefined {
    return this._options.cache === undefined ? undefined : cache.get(this._options.cache);
  }

  private _verify(): void {
    if (!this._isVerified) {
      entityMeta.verify([this.cls]);
      this._isVerified = true;
    }
  }

  /** The caller's isolation values, in the order of the entity's names; fails closed. */
  private _iso(): string[] {
    const def = this.definition;
    return def.isolation.map((name) => {
      const value = entityContext.isolation(name);
      if (value === undefined || value === '') {
        throw new IsolationMissingError({ entity: def.fqn, isolation: name });
      }
      return value;
    });
  }

  private _user(): SysUser {
    return [entityContext.user() ?? null];
  }

  private _docKey(iso: readonly string[], id: string): string {
    if (id === '' || id.includes('::')) {
      throw new DeveloperError('leyyo.entity.invalid-id', 'An id is not empty and has no ::', {
        id,
      });
    }
    return [...iso, id].join('::');
  }

  private _uniqueKey(field: string, iso: readonly string[], values: readonly string[]): string {
    return ['unique', field, ...iso, ...values.map(encodeURIComponent)].join('::');
  }

  private _cacheKey(iso: readonly string[], kind: string, value: string): string {
    const schema = String(this.definition.schema ?? 1);
    return [this.name, schema, iso.length === 0 ? '-' : iso.join('.'), kind, value].join(':');
  }

  private async _newId(iso: readonly string[], given: unknown): Promise<string | number> {
    const mode = this._options.ids ?? 'uuid';
    if (given !== undefined && given !== null && given !== '') {
      if (mode !== 'given') {
        throw new UnknownFieldError({ entity: this.definition.fqn, fields: ['id'] });
      }
      return typeof given === 'number' ? given : scalar(given);
    }
    if (mode === 'given') {
      throw new UnknownFieldError({ entity: this.definition.fqn, fields: ['id'] });
    }
    return mode === 'uuid'
      ? randomUUID()
      : this._collection().increment(['counter', ...iso].join('::'));
  }

  /** The names the entity declares: `@Field`s, entity decorators and isolations. */
  private _declared(): string[] {
    const def = this.definition;
    return [
      ...new Set([
        ...fieldsOf(this.cls).map((f) => f.name),
        ...def.fields.keys(),
        ...def.isolation,
      ]),
    ];
  }

  private _isProtected(name: string): boolean {
    return (
      name.startsWith('_') || SYSTEM.includes(name) || this.definition.isolation.includes(name)
    );
  }

  /** The input without repository fields, after the entity's policy for unknown fields. */
  private _clean(input: EntityDocument): EntityDocument {
    const def = this.definition;
    const declared = [...this._declared(), 'ext'];
    const doc: EntityDocument = {};
    const unknown: string[] = [];
    for (const [k, v] of Object.entries(input)) {
      if (this._isProtected(k)) {
        continue;
      }
      if (!declared.includes(k)) {
        if (def.unknownFields === 'strip') {
          continue;
        }
        unknown.push(k);
      }
      doc[k] = structuredClone(v);
    }
    if (unknown.length > 0 && def.unknownFields === 'reject') {
      throw new UnknownFieldError({ entity: def.fqn, fields: unknown });
    }
    return doc;
  }

  private _derive(
    doc: EntityDocument,
    current: EntityDocument | undefined,
    changed: readonly string[],
  ): void {
    for (const field of this.definition.fields.values()) {
      const derived = field.derived;
      if (derived === undefined) {
        continue;
      }
      const isNew = current === undefined;
      const sourceChanged = derived.from.some((n) => changed.includes(n));
      const run =
        (derived.when === 'insert' && isNew) ||
        (derived.when === 'always' && (isNew || sourceChanged)) ||
        (derived.when === 'if-empty' && (doc[field.name] === undefined || doc[field.name] === ''));
      if (run) {
        doc[field.name] = derived.compute(doc);
      } else if (current !== undefined && derived.when === 'insert') {
        doc[field.name] = current[field.name];
      }
    }
  }

  /** Turns the relation and enum fields among `names` into their portions. */
  private async _portions(doc: EntityDocument, names: readonly string[]): Promise<void> {
    for (const field of this.definition.fields.values()) {
      const value = doc[field.name];
      if (!names.includes(field.name) || value === undefined || value === null) {
        continue;
      }
      if (field.enum !== undefined || field.relation !== undefined) {
        doc[field.name] = await this._portion(field, value);
      }
    }
  }

  private async _portion(field: EntityField, value: unknown): Promise<unknown> {
    const isMany = field.relation?.isMany ?? field.enum?.isMany ?? false;
    const items = isMany ? value : [value];
    const bad = (): never => {
      throw new InvalidPortionError({ entity: this.definition.fqn, field: field.name });
    };
    if (!Array.isArray(items)) {
      return bad();
    }
    const out: EntityDocument[] = [];
    for (const item of items as unknown[]) {
      if (
        !isObject(item) ||
        !['string', 'number'].includes(typeof item['id']) ||
        item['id'] === ''
      ) {
        return bad();
      }
      const id = item['id'] as string | number;
      if (field.enum !== undefined) {
        if (!field.enum.keys.includes(String(id))) {
          return bad();
        }
        out.push({ id });
        continue;
      }
      const targetClass = field.relation?.target;
      if (targetClass === undefined) {
        return bad();
      }
      const target = registry.of(targetClass);
      const found = await target.find(id);
      if (found === undefined) {
        throw new RelationNotFoundError({ entity: this.definition.fqn, field: field.name, id });
      }
      out.push(target.portion(found));
    }
    return isMany ? out : out[0];
  }

  private _pick(value: EntityDocument, shape: PortionShape): EntityDocument {
    const out: EntityDocument = { id: value['id'] };
    for (const [name, node] of Object.entries(shape)) {
      const nested = value[name];
      if (Array.isArray(nested)) {
        out[name] = nested.filter(isObject).map((n) => this._pick(n, node.shape));
      } else if (isObject(nested)) {
        out[name] = this._pick(nested, node.shape);
      }
    }
    return out;
  }

  private _uniques(doc: EntityDocument, iso: readonly string[]): UniqueEntry[] {
    const out: UniqueEntry[] = [];
    for (const field of this.definition.fields.values()) {
      const value = doc[field.name];
      if (field.unique === undefined || value === undefined || value === null || value === '') {
        continue;
      }
      const withValues = field.unique.with.map((n) => scalar(doc[n]));
      const text = scalar(value);
      out.push({
        field: field.name,
        value: text,
        key: this._uniqueKey(field.name, iso, [text, ...withValues]),
      });
    }
    return out;
  }

  private async _removeKeys(
    tx: DocumentTransaction,
    uniques: readonly UniqueEntry[],
  ): Promise<void> {
    const col = this._collection();
    for (const u of uniques) {
      const read = await tx.get(col, u.key);
      if (read !== undefined) {
        await tx.remove(col, read);
      }
    }
  }

  private async _transaction(work: (tx: DocumentTransaction) => Promise<void>): Promise<void> {
    await this._store().transaction(work);
  }

  private _conflict(e: unknown, field: string): never {
    if (e instanceof DocumentExistsError) {
      throw new UniqueConflictError({ entity: this.definition.fqn, field });
    }
    throw e;
  }

  private _changed(e: unknown, id: string | number): never {
    if (e instanceof DocumentChangedError) {
      throw new RevisionConflictError({ entity: this.definition.fqn, id });
    }
    throw e;
  }

  private _baseWhere(iso: readonly string[]): DocumentCondition[] {
    const where: DocumentCondition[] = this.definition.isolation.map((name, i) => ({
      path: `${name}.id`,
      op: 'eq',
      values: [iso[i] ?? ''],
    }));
    // Only records have a revision; unique key documents and counters share the collection.
    where.push({ path: '_revision', op: 'not-undefined' }, { path: '_trashId', op: 'undefined' });
    return where;
  }

  private _checkListField(path: string, use: 'filter' | 'sort'): void {
    const root = path.split('.')[0] ?? path;
    const flags = this.definition.fields.get(root)?.flags;
    const ok =
      ALWAYS_LISTABLE.includes(path) ||
      (use === 'filter' ? flags?.isFilterable : flags?.isSortable) === true;
    if (!ok) {
      throw new FilterFieldError({ entity: this.definition.fqn, field: path, use });
    }
  }

  /** Upgrades an older document to the entity's schema version. */
  private _upgrade(doc: EntityDocument): T {
    const { schema, upgrades, fqn } = this.definition;
    const version = (doc['_schema'] as number | undefined) ?? 1;
    if (schema === undefined || version === schema) {
      return doc as T;
    }
    if (version > schema) {
      throw new DeveloperError(
        'leyyo.entity.newer-schema',
        'The record has a newer schema than this code',
        {
          entity: fqn,
          version,
          schema,
        },
      );
    }
    const out = structuredClone(doc);
    for (let v = version + 1; v <= schema; v++) {
      upgrades?.[v]?.(out);
    }
    out['_schema'] = schema;
    return out as T;
  }

  private _text(value: unknown): string | undefined {
    if (typeof value === 'string') {
      return value;
    }
    if (!isObject(value)) {
      return undefined;
    }
    const language = entityContext.language();
    const found =
      (language === undefined ? undefined : value[language]) ??
      value['en'] ??
      Object.values(value)[0];
    return typeof found === 'string' ? found : undefined;
  }

  /** Reads a record of the isolation: cache, else the store once per key at a time. */
  private async _load(iso: readonly string[], id: string): Promise<T | undefined> {
    const key = this._cacheKey(iso, 'id', id);
    const cached = await this._cacheGet(key);
    if (cached === NEGATIVE) {
      return undefined;
    }
    if (cached !== undefined) {
      return JSON.parse(cached) as T;
    }
    const running = this._flights.get(key);
    if (running !== undefined) {
      return running;
    }
    const flight = (async (): Promise<T | undefined> => {
      const record = await this._collection().get(this._docKey(iso, id));
      if (record === undefined || record.value['_trashId'] !== undefined) {
        await this._cacheSet(key, NEGATIVE, NEGATIVE_TTL);
        return undefined;
      }
      const doc = this._upgrade(record.value);
      await this._cacheGuarded(key, JSON.stringify(doc), doc['_revision'] as number);
      return doc;
    })();
    this._flights.set(key, flight);
    try {
      return await flight;
    } finally {
      this._flights.delete(key);
    }
  }

  /** After a write: the record's key remembers the new revision; its links and negatives go. */
  private async _invalidate(
    iso: readonly string[],
    id: string,
    revision: number,
    uniques: readonly UniqueEntry[],
  ): Promise<void> {
    const conn = this._cache();
    if (conn === undefined) {
      return;
    }
    const linkSet = this._cacheKey(iso, 'keys', id);
    await this._cacheCall(async () => {
      const links = await conn.members(linkSet);
      await conn.retire(this._cacheKey(iso, 'id', id), revision, TTL);
      await conn.delete([
        ...links,
        linkSet,
        ...uniques.map((u) => this._cacheKey(iso, u.field, encodeURIComponent(u.value))),
      ]);
    });
  }

  private async _cacheGet(key: string): Promise<string | undefined> {
    const conn = this._cache();
    return conn === undefined ? undefined : this._cacheCall(() => conn.get(key));
  }

  private async _cacheSet(key: string, value: string, ttl: number): Promise<void> {
    const conn = this._cache();
    if (conn !== undefined) {
      await this._cacheCall(() => conn.set(key, value, ttl));
    }
  }

  private async _cacheGuarded(key: string, value: string, revision: number): Promise<void> {
    const conn = this._cache();
    if (conn !== undefined) {
      await this._cacheCall(() => conn.setIfNewer(key, value, revision, TTL));
    }
  }

  private async _cacheLink(
    iso: readonly string[],
    id: string,
    keys: readonly string[],
  ): Promise<void> {
    const conn = this._cache();
    if (conn !== undefined) {
      await this._cacheCall(() => conn.addToSet(this._cacheKey(iso, 'keys', id), keys, TTL));
    }
  }

  private async _cacheDelete(keys: readonly string[]): Promise<void> {
    const conn = this._cache();
    if (conn !== undefined) {
      await this._cacheCall(() => conn.delete(keys));
    }
  }

  /** Runs a cache call; an unavailable cache only costs a store read. */
  private async _cacheCall<R>(call: () => Promise<R>): Promise<R | undefined> {
    try {
      return await call();
    } catch (e) {
      if (e instanceof CacheUnavailableError) {
        log.warn('cache is unavailable, reading the store', e, { entity: this.definition.fqn });
        return undefined;
      }
      throw e;
    }
  }

  // endregion
}
