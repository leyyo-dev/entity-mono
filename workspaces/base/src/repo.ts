import { randomUUID } from 'node:crypto';
import {
  DeveloperError,
  fieldsOf,
  getFqn,
  logger,
  settings,
  stereotypes,
  type AnyClass,
} from '@leyyo/core';
import { texts } from '@leyyo/common-i18n';
import { cache, CacheUnavailableError, type CacheBase } from '@leyyo/cache';
import {
  ENTITY_DEFAULT_NAME,
  StoreChangedError,
  StoreExistsError,
  StoreMissingError,
  entityStores,
  type StoreCollection,
  type StoreCondition,
  type StoreHaving,
  type StoreOrder,
  type StoreRecord,
  type EntityStore,
  type StoreTransaction,
  type StoreValue,
  type StoreWhere,
} from './store/index.ts';
import {
  PairKeyItems,
  type ExchangePortion,
  type FilterRequest,
  type ListResponse,
  type Pair,
  type ReportRequest,
  type ReportRow,
  type SysUser,
} from '@leyyo/entity-types';
import type { CascadeAction } from './cascade-action.ts';
import { entityContext } from './context.ts';
import { datePartsTool } from './date-parts.ts';
import { reportYaml } from './report-yaml.ts';
import './stereotypes.ts';
import type { EntityDocument } from './decorators.ts';
import {
  ExchangeRateMissingError,
  FilterFieldError,
  InvalidExchangeError,
  InvalidPortionError,
  IsolationMissingError,
  RecordNotFoundError,
  RelationNotFoundError,
  ReportSyntaxError,
  RevisionConflictError,
  UniqueConflictError,
  UnknownFieldError,
} from './errors.ts';
import type { EntityGraph, GraphPath } from './graph.ts';
import {
  entityMeta,
  type EntityDefinition,
  type EntityField,
  type PortionNode,
  type PortionShape,
} from './meta.ts';
import { entities, type EntitySearchDocument } from './search.ts';
import { ENTITY_TOPICS, type OutboxEvent } from './outbox.ts';
import { repositories, type RepositoriesImpl } from './repositories.ts';
import { TrashSettings } from './trash.settings.ts';

/** The isolation values of a record, by name; empty for a global entity. */
export type EntityIsolation = Readonly<Record<string, string>>;

/** How a bulk job of the entity workers runs. */
export interface BulkOptions {
  /** Records per batch; 500 by default. */
  readonly batchSize?: number;
  /** The wait between batches, in milliseconds, so a large job stays light; none by default. */
  readonly pauseMs?: number;
}

/** Where a repository keeps its records. */
export interface RepoOptions {
  /** The entity store, by name; `main` when missing. */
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
  /**
   * What a search text looks at: `all` texts (a list, the default) or the `high` and `middle`
   * fields only (`suggest`, the pair search).
   */
  readonly scope?: 'all' | 'suggest';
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
/** An enum portion of a view, with the values its texts are found by. */
interface EnumSlot {
  readonly keys: readonly string[];
  readonly portion: EntityDocument;
}

/** A portion found in a view, waiting for its source's pair. */
interface Slot {
  readonly target: AnyClass;
  readonly portion: EntityDocument;
}

/** A column of a report: a field read from the records of a grouped relation. */
interface ReportColumn {
  readonly name: string;
  /** The grouped relation it is read below. */
  readonly group: string;
  readonly target: AnyClass;
  /** The fields from the related record on: relations, then the field. */
  readonly rest: readonly string[];
}

/** One step of a path to a portion: the field, and whether it holds a list. */
interface PathHop {
  readonly field: string;
  readonly isMany: boolean;
}

/** What a bulk job did with one record: changed it, left it for good, or met a concurrent write. */
type BulkStep = 'done' | 'skip' | 'retry';

/** An exchange field as stored. */
type StoredExchange = ExchangePortion & { readonly values: Record<string, number> };

/** A record `recover` brought back: its id, its new revision and its unique keys. */
type RestoredRecord = [string, number, UniqueEntry[]];

const SYSTEM = ['id', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'];
const ALWAYS_LISTABLE = ['id', 'createdAt', 'updatedAt'];
const NEGATIVE = '!';
const TTL = 600;
const NEGATIVE_TTL = 300;
const LIMIT = { min: 1, max: 100, default: 20 };
/** The most ids a search answers (`g:pag.2.7`). */
const SEARCH_IDS_MAX = 1000;
/** The longest search text sent. */
const SEARCH_QUERY_MAX = 200;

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
  private _checkedStore: EntityStore | undefined;
  // The keys a running transaction inserts, with the field each one claims.
  private readonly _claims = new WeakMap<StoreTransaction, Map<string, string>>();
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
    stereotypes.$leyyo.mark(this.constructor, 'repository');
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
    const iso = this._iso();
    const where = this._baseWhere(iso);
    const query = (request.query ?? '').trim();
    for (const c of request.where ?? []) {
      this._checkListField(c.name, 'filter');
      where.push({
        path: c.name,
        op: c.op,
        ...(c.values === undefined ? {} : { values: c.values }),
      });
    }
    const orderBy: StoreOrder[] = (request.orderBy ?? []).map((o) => {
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
    if (query !== '') {
      const ids = await this._searchIds(iso, query, window.scope ?? 'all');
      if (ids.length === 0) {
        return { items: [], pagination: { limit, offset, total: 0 } };
      }
      where.push({ path: 'id', op: 'in', values: ids });
      if (orderBy.length === 0) {
        // The order of the search (relevance): every match is read, at most the search's 1000.
        const found = await col.find({ where, limit: ids.length, isConsistent });
        const byId = new Map(found.map((r) => [scalar(r.value['id']), r.value]));
        const ordered = ids.flatMap((id) => {
          const value = byId.get(id);
          return value === undefined ? [] : [value];
        });
        return {
          items: ordered.slice(offset, offset + limit).map((v) => this._upgrade(v)),
          pagination: { limit, offset, total: ordered.length },
        };
      }
    }
    const [records, total] = await Promise.all([
      col.find({ where, orderBy, limit, offset, isConsistent }),
      col.count(where, { isConsistent }),
    ]);
    return {
      items: records.map((r) => this._upgrade(r.value)),
      pagination: { limit, offset, total },
    };
  }

  /**
   * A report of the records: grouped by `groupBy` fields with `values` per group (see
   * `ReportRequest`), from a request or from YAML (`reportYaml`). Grouping and filtering take
   * filterable fields; a relation or an enum is grouped by its id and named in the rows like in
   * views. Isolation and "not trashed" are always added. The rows are paged like a list; a YAML's
   * `limit` and `offset` come before the window's.
   * @throws {ReportSyntaxError} For YAML that is not a report, or one of another entity.
   * @throws {FilterFieldError} For a field that does not allow it.
   */
  async report(
    input: string | ReportRequest,
    window: ListWindow = {},
  ): Promise<ListResponse<ReportRow>> {
    const def = this.definition;
    let request: ReportRequest;
    let paging: ListWindow = window;
    if (typeof input === 'string') {
      const query = reportYaml.parse(input);
      if (query.from !== undefined && query.from !== def.fqn) {
        throw new ReportSyntaxError({ problem: `from ${query.from} is not ${def.fqn}` });
      }
      request = query.request;
      paging = {
        ...window,
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        ...(query.offset === undefined ? {} : { offset: query.offset }),
      };
    } else {
      request = input;
    }
    const shape = this._ownShape();
    const nodeAt = (path: string): PortionNode | undefined => {
      let current: PortionShape = shape;
      let node: PortionNode | undefined;
      for (const segment of path.split('.')) {
        node = current[segment];
        if (node === undefined) {
          return undefined;
        }
        current = node.shape;
      }
      return node;
    };
    // A field below a grouped relation that the relation's portion does not hold is a column:
    // read from the related records, not grouped.
    const asked = request.groupBy ?? [];
    const columnOf = (name: string, isAsked = false): ReportColumn | undefined => {
      // A field of groupBy that the portion holds is a group; one asked as a column is read anyway.
      if (!isAsked && nodeAt(name) !== undefined) {
        return undefined;
      }
      const parts = name.split('.');
      for (let i = parts.length - 1; i > 0; i--) {
        const group = parts.slice(0, i).join('.');
        const target = nodeAt(group)?.target;
        if (target !== undefined && asked.includes(group)) {
          return { name, group, target, rest: parts.slice(i) };
        }
      }
      return undefined;
    };
    const columns = [
      ...(request.columns ?? []).map((n) => ({ n, isAsked: true })),
      ...asked.filter((n) => columnOf(n) !== undefined).map((n) => ({ n, isAsked: false })),
    ].map(({ n: name, isAsked }) => {
      const column = columnOf(name, isAsked);
      if (column === undefined || !this._isColumn(column.target, column.rest)) {
        throw new FilterFieldError({ entity: def.fqn, field: name, use: 'select' });
      }
      return column;
    });
    const groups = asked
      .filter((n) => columnOf(n) === undefined)
      .map((name) => {
        this._checkListField(name, 'group');
        const node = nodeAt(name);
        return { name, node, path: node === undefined ? name : `${name}.id` };
      });
    const values = (request.values ?? []).map((v) => {
      if (v.name !== undefined) {
        this._checkListField(v.name, 'filter');
      }
      return { as: v.as, fn: v.fn, ...(v.name === undefined ? {} : { path: v.name }) };
    });
    const aliases = new Set(values.map((v) => v.as));
    const where: StoreWhere[] = this._baseWhere(this._iso());
    const having: StoreHaving[] = [];
    for (const c of [...(request.where ?? []), ...(request.having ?? [])]) {
      const rest = c.values === undefined ? {} : { values: c.values };
      if (aliases.has(c.name)) {
        having.push({ as: c.name, op: c.op, ...rest });
      } else if ((request.having ?? []).includes(c)) {
        throw new FilterFieldError({ entity: def.fqn, field: c.name, use: 'having' });
      } else {
        this._checkListField(c.name, 'filter');
        where.push({ path: c.name, op: c.op, ...rest });
      }
    }
    const orderBy = (request.orderBy ?? []).map((o) => {
      const group = groups.find((g) => g.name === o.name);
      if (group === undefined && !aliases.has(o.name)) {
        throw new FilterFieldError({ entity: def.fqn, field: o.name, use: 'sort' });
      }
      return { by: group?.path ?? o.name, direction: o.direction };
    });
    const limit = Math.min(
      LIMIT.max,
      Math.max(LIMIT.min, Math.trunc(paging.limit ?? LIMIT.default)),
    );
    const offset = Math.max(0, Math.trunc(paging.offset ?? 0));
    const result = await this._collection().aggregate({
      where,
      groupBy: groups.map((g) => g.path),
      values,
      having,
      orderBy,
      limit,
      offset,
      isConsistent: paging.isConsistent === true,
    });
    const slots: Slot[] = [];
    const enums: EnumSlot[] = [];
    const items = result.groups.map((group) => {
      const row: ReportRow = {};
      groups.forEach((g, i) => {
        const key = group.keys[i] ?? null;
        if (g.node === undefined || key === null) {
          row[g.name] = key;
          return;
        }
        // A relation or an enum is a portion of its id, named like in views.
        const portion: EntityDocument = { id: key };
        row[g.name] = portion;
        if (g.node.kind === 'enum') {
          if (g.node.keys !== undefined) {
            enums.push({ keys: g.node.keys, portion });
          }
        } else if (g.node.target !== undefined) {
          slots.push({ target: g.node.target, portion });
        }
      });
      for (const v of values) {
        row[v.as] = group.values[v.as] ?? null;
      }
      return row;
    });
    await this._columns(items, columns);
    await this._fill(slots, enums);
    return { items, pagination: { limit, offset, total: result.total } };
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
    await this._exchange(doc, undefined, Object.keys(doc));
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
    this._writeParts(doc);
    const id = String(doc['id']);
    const key = this._docKey(iso, id);
    const uniques = this._uniques(doc, iso);
    const col = this._collection();
    const written = this._isSearched()
      ? this._event(ENTITY_TOPICS.recordWritten, iso, doc, {})
      : undefined;
    if (uniques.length === 0 && written === undefined) {
      await col.insert(key, doc).catch((e: unknown) => this._conflict(e, 'id'));
    } else {
      await this._transaction(async (tx) => {
        await this._claim(tx, col, key, doc, 'id');
        for (const u of uniques) {
          await this._claim(tx, col, u.key, { id }, u.field);
        }
        await this._emit(tx, written);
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
    await this._exchange(next, current, changed);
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
    this._writeParts(next);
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
    const written = this._isSearched()
      ? this._event(ENTITY_TOPICS.recordWritten, iso, next, {})
      : undefined;
    if (
      removed.length === 0 &&
      added.length === 0 &&
      event === undefined &&
      written === undefined
    ) {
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
          await this._claim(tx, col, u.key, { id: String(id) }, u.field);
        }
        await this._emit(tx, event);
        await this._emit(tx, written);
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
    if (!this.definition.hasSoftDelete) {
      throw new DeveloperError('leyyo.entity.no-soft-delete', 'The entity has no trash', {
        entity: this.definition.fqn,
      });
    }
    const trashId = randomUUID();
    if (!(await this._trashIn(this._iso(), String(id), trashId, true))) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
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
    const trashCol = this._trashCollection();
    const trashKey = this._docKey(iso, trashId);
    let count = 0;
    const restored: RestoredRecord[] = [];
    await this._transaction(async (tx) => {
      const trashRecord = await tx.get(trashCol, trashKey);
      if (trashRecord?.value['entity'] !== this.definition.fqn) {
        throw new RecordNotFoundError({ entity: 'trash', id: trashId });
      }
      for (const id of trashRecord.value['ids'] as string[]) {
        const done = await this._recoverOne(tx, iso, id, trashId);
        if (done !== undefined) {
          restored.push(done);
          count++;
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
    if (!(await this._removeIn(this._iso(), String(id)))) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
  }

  // endregion
  // region bulk jobs

  /** The live record of the id in the given isolation, for jobs that run outside a request. */
  async readIn(isolation: EntityIsolation, id: string): Promise<T | undefined> {
    return this._load(
      this.definition.isolation.map((n) => isolation[n] ?? ''),
      id,
    );
  }

  /**
   * A bulk job of `EntityWorker`: writes the source's current portion into the owners of this
   * entity that embed it at `path` and differ from it in `field`, batch by batch, until none
   * differs. A path may go through lists (`many` relations): the portions of the source in them are
   * written, the other elements stay. Returns how many owners changed.
   */
  async refreshPortions(
    path: GraphPath,
    field: string,
    source: EntityDocument,
    isolation: EntityIsolation,
    options: BulkOptions = {},
  ): Promise<number> {
    const shape = this._shapeAt(path);
    if (shape === undefined || !(field in shape)) {
      return 0;
    }
    const sourceId = scalar(source['id']);
    const portion = this._pick(source, shape);
    const hops = path.hops.map((h) => ({ field: h.field, isMany: h.isMany }));
    const where = (inner: (at: (p: string) => string) => StoreWhere[]): StoreWhere[] => [
      ...this._isoConditions(isolation),
      ...this._nest(hops, (at) => [{ path: at('id'), op: 'eq', values: [sourceId] }, ...inner(at)]),
    ];
    const write = (r: StoreRecord): Promise<BulkStep> =>
      this._rewrite(r, hops, sourceId, (current) => {
        const next = { ...portion };
        if (current['_trashId'] !== undefined) {
          // A mark belongs to the owner; the new portion keeps it.
          next['_trashId'] = current['_trashId'];
        }
        return next;
      });
    const value = portion[field];
    if (value === undefined) {
      return this._bulk(
        where((at) => [{ path: at(field), op: 'not-undefined' }]),
        options,
        write,
      );
    }
    if (isObject(value) && (typeof value['id'] === 'string' || typeof value['id'] === 'number')) {
      // Each pass ends when its condition matches nothing: an owner it wrote never matches again.
      const id = value['id'];
      return (
        (await this._bulk(
          where((at) => [{ path: at(`${field}.id`), op: 'not-eq', values: [id] }]),
          options,
          write,
        )) +
        (await this._bulk(
          where((at) => [{ path: at(`${field}.id`), op: 'undefined' }]),
          options,
          write,
        ))
      );
    }
    // A list of ids has no condition that a written owner makes false: page through all owners;
    // an owner whose portions are already equal is left as it is.
    return this._page(
      where(() => []),
      options,
      write,
    );
  }

  /**
   * Whether stored records are older than the entity's `schema`, and if so writes an
   * `entity.schema-outdated` event to the outbox, so one worker upgrades them
   * (`upgradeStored`). `EntityWorker` calls it for every repository when it starts. Returns
   * whether it wrote the event.
   */
  async requestUpgrade(): Promise<boolean> {
    const { schema, fqn } = this.definition;
    if (schema === undefined || schema <= 1) {
      return false;
    }
    const col = this._collection();
    const isOutdated = await Promise.all(
      // Once per start: consistent, so records written just before are counted too.
      this._outdated(schema).map(
        async (where) => (await col.count(where, { isConsistent: true })) > 0,
      ),
    );
    if (!isOutdated.includes(true)) {
      return false;
    }
    const event: OutboxEvent = {
      id: randomUUID(),
      topic: ENTITY_TOPICS.schemaOutdated,
      // One key per entity: its events go to one consumer, one after another.
      key: fqn,
      data: { entity: fqn, schema },
      dataVersion: 1,
      createdAt: new Date().toISOString(),
    };
    await this._outboxCollection().insert(event.id, event as unknown as EntityDocument);
    return true;
  }

  /**
   * A bulk job of `EntityWorker`: brings every stored record older than the entity's `schema` up
   * to it with the `upgrades` of the entity, in every isolation, trashed ones included. Each
   * record is replaced in a transaction of its own, under its CAS, with its unique keys moved
   * when an upgrade changed a unique value; `updatedAt` stays. A record whose new unique value is
   * taken is logged and left as it is (reads still upgrade it lazily). Returns how many changed.
   */
  async upgradeStored(options: BulkOptions = {}): Promise<number> {
    const { schema } = this.definition;
    if (schema === undefined || schema <= 1) {
      return 0;
    }
    let count = 0;
    for (const where of this._outdated(schema)) {
      count += await this._bulk(where, options, (r) => this._upgradeOne(r, schema));
    }
    return count;
  }

  /**
   * Asks the workers to fill a new exchange currency into stored amounts: when a record of the
   * entity has an exchange field without the value of a currency of `entityContext.exchange()`,
   * across every isolation, writes an `entity.exchange-outdated` event to the outbox. Returns
   * whether it did. `EntityWorker.start` calls it for every repository.
   * @throws {DeveloperError} `leyyo.entity.no-exchange-source`.
   */
  async requestExchange(): Promise<boolean> {
    const { fqn } = this.definition;
    if (this._exchangeFields().length === 0) {
      return false;
    }
    const col = this._collection();
    let isOutdated = false;
    for (const where of this._exchangeMissing()) {
      if ((await col.count(where, { isConsistent: true })) > 0) {
        isOutdated = true;
        break;
      }
    }
    if (!isOutdated) {
      return false;
    }
    const event: OutboxEvent = {
      id: randomUUID(),
      topic: ENTITY_TOPICS.exchangeOutdated,
      key: fqn,
      data: { entity: fqn },
      dataVersion: 1,
      createdAt: new Date().toISOString(),
    };
    await this._outboxCollection().insert(event.id, event as unknown as EntityDocument);
    return true;
  }

  /**
   * A bulk job of `EntityWorker`: fills the currencies an exchange amount lacks, at the rates of
   * its `rateAt`, in every isolation, trashed records included; the values it has stay. A record
   * whose rates are missing is logged and left. `updatedAt` stays. Returns how many changed.
   */
  async fillExchange(options: BulkOptions = {}): Promise<number> {
    let count = 0;
    for (const where of this._exchangeMissing()) {
      count += await this._bulk(where, options, (r) => this._fillOne(r));
    }
    return count;
  }

  /**
   * Removes for good the records trashed before `before` (by default the retention of the
   * entity, else of `TrashSettings`), in every isolation, with their trash records; records
   * cascaded with them follow through `entity.record-removed`. A record recovered or trashed again
   * since stays. `EntityWorker` runs it at intervals. Returns how many trash records it purged.
   */
  async purgeTrash(before?: Date | string, options: BulkOptions = {}): Promise<number> {
    const def = this.definition;
    if (!def.hasSoftDelete) {
      return 0;
    }
    const days = def.trashRetentionDays ?? settings.get(TrashSettings).retentionDays;
    const cutoff =
      before === undefined
        ? new Date(Date.now() - days * 86_400_000).toISOString()
        : new Date(before).toISOString();
    const col = this._trashCollection();
    let count = 0;
    for (;;) {
      const records = await col.find({
        where: [
          { path: 'entity', op: 'eq', values: [def.fqn] },
          { path: 'createdAt', op: 'lt', values: [cutoff] },
        ],
        orderBy: [{ path: 'createdAt', direction: 'asc' }],
        limit: options.batchSize ?? 500,
        isConsistent: true,
      });
      if (records.length === 0) {
        return count;
      }
      for (const r of records) {
        const iso = this._isoOf(r.value);
        const trashId = scalar(r.value['id']);
        for (const id of r.value['ids'] as string[]) {
          await this._removeIn(iso, id, trashId);
        }
        await col.remove(r.key).catch((e: unknown) => {
          // Another worker purged it meanwhile.
          if (!(e instanceof StoreMissingError)) {
            throw e;
          }
        });
        count++;
      }
      await this._pause(options);
    }
  }

  /**
   * A bulk job of `EntityWorker` for a relation with `onDelete: 'mark'`: gives the portion at
   * `field` of every owner the source's trash id, or takes it away again (`isMarked` false, after a
   * recover); in a list (a `many` relation) only the portions of the source. Returns how many
   * owners changed.
   */
  async markOwners(
    field: string,
    sourceId: string,
    isolation: EntityIsolation,
    trashId: string,
    isMarked: boolean,
    options: BulkOptions = {},
  ): Promise<number> {
    const hops = [{ field, isMany: this.definition.fields.get(field)?.relation?.isMany === true }];
    return this._bulk(
      [
        ...this._isoConditions(isolation),
        ...this._nest(hops, (at) => [
          { path: at('id'), op: 'eq', values: [sourceId] },
          isMarked
            ? { path: at('_trashId'), op: 'undefined' }
            : { path: at('_trashId'), op: 'eq', values: [trashId] },
        ]),
      ],
      options,
      (r) =>
        this._rewrite(r, hops, sourceId, (current) => {
          const next = { ...current };
          if (isMarked) {
            next['_trashId'] = trashId;
          } else if (next['_trashId'] === trashId) {
            delete next['_trashId'];
          }
          return next;
        }),
    );
  }

  /**
   * A bulk job of `EntityWorker` for a relation with `onDelete: 'cascade'`: the owners whose
   * `field` is the source go to the trash with the source's trash id, come back with it, or are
   * deleted for good with it. Each owner writes its own events, so a cascade goes on down the
   * graph. An owner that cannot come back (a unique value taken meanwhile) stays in the trash and
   * is logged. Returns how many owners changed.
   */
  async cascadeOwners(
    field: string,
    sourceId: string,
    isolation: EntityIsolation,
    action: CascadeAction,
    trashId: string | undefined,
    options: BulkOptions = {},
  ): Promise<number> {
    const where: StoreCondition[] = [
      { path: `${field}.id`, op: 'eq', values: [sourceId] },
      ...this._isoConditions(isolation),
    ];
    if (action === 'remove') {
      return this._bulk(where, options, async (r) =>
        (await this._removeIn(this._isoOf(r.value), scalar(r.value['id']))) ? 'done' : 'skip',
      );
    }
    if (trashId === undefined) {
      return 0;
    }
    if (action === 'trash') {
      where.push({ path: '_trashId', op: 'undefined' });
      return this._bulk(where, options, async (r) =>
        (await this._trashIn(this._isoOf(r.value), scalar(r.value['id']), trashId, false))
          ? 'done'
          : 'skip',
      );
    }
    where.push({ path: '_trashId', op: 'eq', values: [trashId] });
    return this._bulk(where, options, async (r) => {
      const iso = this._isoOf(r.value);
      const id = scalar(r.value['id']);
      let done: RestoredRecord | undefined;
      try {
        await this._transaction(async (tx) => {
          done = await this._recoverOne(tx, iso, id, trashId);
        });
      } catch (e) {
        if (e instanceof UniqueConflictError) {
          log.warn('a cascaded record stays in the trash', {
            entity: this.definition.fqn,
            id,
            trashId,
          });
          return 'skip';
        }
        throw e;
      }
      if (done === undefined) {
        return 'skip';
      }
      await this._invalidate(iso, ...done);
      return 'done';
    });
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
    const enums: EnumSlot[] = [];
    const shape = this._ownShape();
    for (const view of views) {
      this._collect(view, shape, slots, enums);
    }
    await this._fill(slots, enums);
    return views;
  }

  /**
   * Whether `rest` names a field of `target` through single relations: every step but the last a
   * relation, the last any declared field.
   */
  private _isColumn(target: AnyClass, rest: readonly string[]): boolean {
    let current: AnyClass = target;
    for (const [i, segment] of rest.entries()) {
      const field: EntityField | undefined = entityMeta.of(current).fields.get(segment);
      if (field === undefined || field.relation?.isMany === true) {
        return false;
      }
      if (i < rest.length - 1) {
        const next = field.relation?.target;
        if (next === undefined) {
          return false;
        }
        current = next;
      }
    }
    return true;
  }

  /**
   * Fills the columns of report rows from the related records: one `getMany` per column and step.
   * A relation at the end gives its pair, an I18n field its text in the caller's language, a
   * missing record `null`.
   */
  private async _columns(rows: ReportRow[], columns: readonly ReportColumn[]): Promise<void> {
    for (const column of columns) {
      let refs = rows.map((row) => {
        const portion = row[column.group];
        return isObject(portion) ? scalar(portion['id']) : undefined;
      });
      let target: AnyClass = column.target;
      let values: unknown[] = rows.map(() => null);
      for (const [i, segment] of [...column.rest, ''].entries()) {
        const repo = registry.find(target);
        const ids = [...new Set(refs.filter((r): r is string => r !== undefined))];
        const found = repo === undefined || ids.length === 0 ? [] : await repo.getMany(ids);
        const byId = new Map(found.flatMap((d) => (d === undefined ? [] : [[String(d['id']), d]])));
        const docs = refs.map((r) => (r === undefined ? undefined : byId.get(r)));
        if (segment === '') {
          // The last field was a relation: its pair.
          values = docs.map((d) => (d === undefined || repo === undefined ? null : repo.pair(d)));
          break;
        }
        const field = entityMeta.of(target).fields.get(segment);
        const next = field?.relation?.target;
        if (i === column.rest.length - 1 && next === undefined) {
          values = docs.map((d) => {
            const value = d?.[segment];
            if (value === undefined || repo === undefined) {
              return null;
            }
            return field?.flags.isI18n === true ? (repo._text(value) ?? null) : value;
          });
          break;
        }
        refs = docs.map((d) => {
          const portion = d?.[segment];
          return isObject(portion) ? scalar(portion['id']) : undefined;
        });
        target = next ?? target;
      }
      rows.forEach((row, index) => {
        row[column.name] = values[index] ?? null;
      });
    }
  }

  /** Names the portions: an enum value by its text, a relation by its source's pair. */
  private async _fill(slots: readonly Slot[], enums: readonly EnumSlot[]): Promise<void> {
    const language = entityContext.language();
    for (const { keys, portion } of enums) {
      const id = scalar(portion['id']);
      const fqn = getFqn(keys);
      // A list defined with defineLiteral has its texts under its FQN; else the value is the name.
      const label =
        fqn === undefined
          ? undefined
          : texts.find(fqn, id, language === undefined ? {} : { language });
      portion['name'] = label ?? id;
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

  /**
   * The search document of a record (`docs/search.md`): its key, revision and levels, and its
   * own fields (I18n texts in every language) with relations as search pairs, `{ id, name, code? }`
   * read from their targets in the record's isolation.
   */
  async searchDocument(doc: T): Promise<EntitySearchDocument> {
    const def = this.definition;
    const isolation = this._isolationOf(this._isoOf(doc));
    const data: EntityDocument = {};
    for (const [key, value] of Object.entries(doc)) {
      if (!key.startsWith('_') && !def.isolation.includes(key)) {
        data[key] = value;
      }
    }
    for (const field of def.fields.values()) {
      const target =
        field.relation === undefined ? undefined : registry.find(field.relation.target);
      const value = data[field.name];
      if (target === undefined || value === undefined || value === null) {
        continue;
      }
      const toPair = async (ref: unknown): Promise<unknown> => {
        if (!isObject(ref)) {
          return ref;
        }
        return (await target.searchPair(isolation, scalar(ref['id']))) ?? { id: ref['id'] };
      };
      data[field.name] = Array.isArray(value)
        ? await Promise.all(value.map(toPair))
        : await toPair(value);
    }
    return {
      entity: def.fqn,
      id: scalar(doc['id']),
      isolation,
      revision: doc['_revision'] as number,
      high: def.search.high,
      middle: def.search.middle,
      data,
    };
  }

  /**
   * The search pair of a live record: `{ id, name, code? }`, `name` as stored (an I18n text keeps
   * every language); `undefined` when there is none.
   */
  async searchPair(
    isolation: EntityIsolation,
    id: string,
  ): Promise<{ id: string; name: unknown; code?: string } | undefined> {
    const doc = await this.readIn(isolation, id);
    if (doc === undefined) {
      return undefined;
    }
    const values = doc as EntityDocument;
    const { fields, computed } = this.definition.pair;
    const compute = computed.name;
    const field = fields.name ?? (this.definition.fields.has('name') ? 'name' : undefined);
    const name = compute !== undefined ? compute(values) : field === undefined ? id : values[field];
    const code = values['code'];
    return { id, name: name ?? id, ...(typeof code === 'string' ? { code } : {}) };
  }

  /**
   * Sends the search document of every live record of the entity again, in every isolation, to the
   * hooks that take documents (a new index, changed levels); returns how many.
   * @throws {DeveloperError} `leyyo.entity.not-searched` for an entity without `@Search` fields.
   */
  async reindex(options: BulkOptions = {}): Promise<number> {
    const { high, middle } = this.definition.search;
    if (high.length === 0 && middle.length === 0) {
      throw new DeveloperError('leyyo.entity.not-searched', 'The entity has no @Search fields', {
        entity: this.definition.fqn,
      });
    }
    const live: StoreWhere[] = [
      { path: '_revision', op: 'not-undefined' },
      { path: '_trashId', op: 'undefined' },
    ];
    return this._page(live, options, async (r) => {
      await entities.$leyyo.upserted(await this.searchDocument(this._upgrade(r.value)));
      return 'done';
    });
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
  /** The relations and enums of the entity, each with the portion shape below it. */
  private _ownShape(): PortionShape {
    const shape: Record<string, PortionNode> = {};
    for (const f of this.definition.fields.values()) {
      if (f.relation !== undefined) {
        const { target, mode, isMany } = f.relation;
        shape[f.name] = {
          kind: 'relation',
          target,
          mode,
          isMany,
          shape: entityMeta.portion(target),
        };
      } else if (f.enum !== undefined) {
        const { mode, isMany, keys } = f.enum;
        shape[f.name] = { kind: 'enum', mode, isMany, keys, shape: {} };
      }
    }
    return shape;
  }

  /** Every relation and enum portion under `holder` along the shape, nested ones included. */
  private _collect(
    holder: EntityDocument,
    shape: PortionShape,
    slots: Slot[],
    enums: EnumSlot[],
  ): void {
    for (const [name, node] of Object.entries(shape)) {
      const value = holder[name];
      const items = Array.isArray(value) ? (value as unknown[]) : [value];
      for (const item of items) {
        if (!isObject(item) || item['id'] === undefined) {
          continue;
        }
        if (node.kind === 'enum') {
          if (node.keys !== undefined) {
            enums.push({ keys: node.keys, portion: item });
          }
          continue;
        }
        if (node.target !== undefined) {
          slots.push({ target: node.target, portion: item });
        }
        this._collect(item, node.shape, slots, enums);
      }
    }
  }

  /**
   * Moves a live record to the trash in a transaction of its own; `isFirst` writes the trash record
   * (a cascaded record shares its source's). Returns false when there is no live record.
   */
  private async _trashIn(
    iso: readonly string[],
    id: string,
    trashId: string,
    isFirst: boolean,
  ): Promise<boolean> {
    const def = this.definition;
    const col = this._collection();
    const now = new Date().toISOString();
    const user = this._user();
    let found: { readonly revision: number; readonly uniques: UniqueEntry[] } | undefined;
    await this._transaction(async (tx) => {
      const read = await tx.get(col, this._docKey(iso, id));
      if (read === undefined || read.value['_trashId'] !== undefined) {
        return;
      }
      const current = this._upgrade(read.value) as EntityDocument;
      const revision = (current['_revision'] as number) + 1;
      const uniques = this._uniques(current, iso);
      found = { revision, uniques };
      const next: EntityDocument = {
        ...current,
        _trashId: trashId,
        updatedAt: now,
        updatedBy: user,
        _revision: revision,
      };
      this._writeParts(next);
      await tx.replace(col, read, next);
      await this._removeKeys(tx, uniques);
      if (isFirst) {
        const record: EntityDocument = {
          id: trashId,
          entity: def.fqn,
          ids: [id],
          count: 1,
          createdAt: now,
          createdBy: user,
        };
        def.isolation.forEach((name, i) => (record[name] = { id: iso[i] }));
        await tx.insert(this._trashCollection(), this._docKey(iso, trashId), record);
      }
      if (this._deleteMatters() || this._isSearched()) {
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
    if (found === undefined) {
      return false;
    }
    await this._invalidate(iso, id, found.revision, found.uniques);
    return true;
  }

  /** Brings one record of the trash id back, inside the caller's transaction. */
  private async _recoverOne(
    tx: StoreTransaction,
    iso: readonly string[],
    id: string,
    trashId: string,
  ): Promise<RestoredRecord | undefined> {
    const col = this._collection();
    const read = await tx.get(col, this._docKey(iso, id));
    if (read?.value['_trashId'] !== trashId) {
      return undefined;
    }
    const next: EntityDocument = { ...this._upgrade(read.value) };
    delete next['_trashId'];
    const revision = (next['_revision'] as number) + 1;
    Object.assign(next, {
      updatedAt: new Date().toISOString(),
      updatedBy: this._user(),
      _revision: revision,
    });
    this._writeParts(next);
    await tx.replace(col, read, next);
    const uniques = this._uniques(next, iso);
    for (const u of uniques) {
      await this._claim(tx, col, u.key, { id }, u.field);
    }
    if (this._deleteMatters() || this._isSearched()) {
      await this._emit(tx, this._event(ENTITY_TOPICS.recordRecovered, iso, next, { trashId }));
    }
    return [id, revision, uniques];
  }

  /**
   * Deletes a record for good, trashed or not, or only while it is in the trash `trashId`; returns
   * false when there is none.
   */
  private async _removeIn(iso: readonly string[], id: string, trashId?: string): Promise<boolean> {
    const col = this._collection();
    let found: { readonly revision: number; readonly uniques: UniqueEntry[] } | undefined;
    await this._transaction(async (tx) => {
      const read = await tx.get(col, this._docKey(iso, id));
      if (read === undefined || (trashId !== undefined && read.value['_trashId'] !== trashId)) {
        return;
      }
      const revision = (read.value['_revision'] as number) + 1;
      const uniques = read.value['_trashId'] === undefined ? this._uniques(read.value, iso) : [];
      found = { revision, uniques };
      await this._removeKeys(tx, uniques);
      await tx.remove(col, read);
      if (this._deleteMatters() || this._isSearched()) {
        await this._emit(
          tx,
          this._event(ENTITY_TOPICS.recordRemoved, iso, { ...read.value, _revision: revision }, {}),
        );
      }
    });
    if (found === undefined) {
      return false;
    }
    await this._invalidate(iso, id, found.revision, found.uniques);
    return true;
  }

  private _exchangeFields(): EntityField[] {
    return [...this.definition.fields.values()].filter((f) => f.exchange !== undefined);
  }

  /** The records with an exchange amount that lacks a currency: one condition list per pair. */
  private _exchangeMissing(): StoreWhere[][] {
    const fields = this._exchangeFields();
    if (fields.length === 0) {
      return [];
    }
    const { currencies } = entityContext.exchange();
    return fields.flatMap((f) =>
      currencies.map((c): StoreWhere[] => [
        { path: `${f.name}.amount`, op: 'not-undefined' },
        { path: `${f.name}.values.${c}`, op: 'undefined' },
      ]),
    );
  }

  /** Fills the missing currencies of one record's exchange amounts, under its CAS. */
  private async _fillOne(r: StoreRecord): Promise<BulkStep> {
    const { currencies } = entityContext.exchange();
    const next: EntityDocument = { ...r.value };
    let isChanged = false;
    for (const field of this._exchangeFields()) {
      const stored = next[field.name] as StoredExchange | undefined;
      const missing = currencies.filter((c) => stored?.values[c] === undefined);
      if (stored === undefined || missing.length === 0) {
        continue;
      }
      try {
        const values = await this._exchangeValues(
          stored.currency.id,
          stored.amount,
          stored.rateAt,
          missing,
        );
        next[field.name] = { ...stored, values: { ...stored.values, ...values } };
        isChanged = true;
      } catch (e) {
        if (!(e instanceof ExchangeRateMissingError)) {
          throw e;
        }
        log.warn('an exchange amount stays without some currencies: no rates', {
          entity: this.definition.fqn,
          id: scalar(r.value['id']),
          day: stored.rateAt,
          currencies: missing,
        });
      }
    }
    if (!isChanged) {
      return 'skip';
    }
    const revision = (r.value['_revision'] as number) + 1;
    next['_revision'] = revision;
    try {
      await this._collection().replace(r.key, next, r.cas === undefined ? {} : { cas: r.cas });
    } catch (e) {
      if (e instanceof StoreChangedError || e instanceof StoreMissingError) {
        return 'retry';
      }
      throw e;
    }
    await this._invalidate(this._isoOf(r.value), scalar(r.value['id']), revision, []);
    return 'done';
  }

  /** The records older than `schema`: an older `_schema`, or none (version 1). */
  private _outdated(schema: number): StoreWhere[][] {
    const records: StoreWhere = { path: '_revision', op: 'not-undefined' };
    return [
      [records, { path: '_schema', op: 'lt', values: [schema] }],
      [records, { path: '_schema', op: 'undefined' }],
    ];
  }

  private async _upgradeOne(r: StoreRecord, schema: number): Promise<BulkStep> {
    const col = this._collection();
    const iso = this._isoOf(r.value);
    const id = scalar(r.value['id']);
    let found: { readonly revision: number; readonly uniques: UniqueEntry[] } | undefined;
    try {
      await this._transaction(async (tx) => {
        const read = await tx.get(col, r.key);
        const version = (read?.value['_schema'] as number | undefined) ?? 1;
        if (read === undefined || version >= schema) {
          return;
        }
        const revision = (read.value['_revision'] as number) + 1;
        const next: EntityDocument = { ...this._upgrade(read.value), _revision: revision };
        // A trashed record holds no unique keys.
        const isLive = read.value['_trashId'] === undefined;
        const before = isLive ? this._uniques(read.value, iso) : [];
        const after = isLive ? this._uniques(next, iso) : [];
        const removed = before.filter((b) => !after.some((a) => a.key === b.key));
        const added = after.filter((a) => !before.some((b) => b.key === a.key));
        await tx.replace(col, read, next);
        await this._removeKeys(tx, removed);
        for (const u of added) {
          await this._claim(tx, col, u.key, { id }, u.field);
        }
        found = { revision, uniques: [...removed, ...added] };
      });
    } catch (e) {
      if (e instanceof UniqueConflictError) {
        log.warn('a record keeps its old schema: an upgraded unique value is taken', {
          entity: this.definition.fqn,
          id,
        });
        return 'skip';
      }
      if (e instanceof StoreChangedError) {
        return 'retry';
      }
      throw e;
    }
    if (found === undefined) {
      return 'skip';
    }
    await this._invalidate(iso, id, found.revision, found.uniques);
    return 'done';
  }

  /**
   * The conditions that reach a portion along `hops`: a hop through a list becomes an `any` of
   * the list, so the conditions of `inner` hold for one element. `inner` gets the path of a field
   * of the portion, from where its conditions are.
   */
  private _nest(
    hops: readonly PathHop[],
    inner: (at: (p: string) => string) => StoreWhere[],
  ): StoreWhere[] {
    const prefix: string[] = [];
    for (const [index, hop] of hops.entries()) {
      prefix.push(hop.field);
      if (hop.isMany) {
        return [{ any: prefix.join('.'), where: this._nest(hops.slice(index + 1), inner) }];
      }
    }
    const base = prefix.join('.');
    return inner((p) => (base === '' ? p : `${base}.${p}`));
  }

  /**
   * Changes every portion of the source along `hops` in an owner, the elements of lists on the way
   * included, and patches the owner's first field under its CAS; `skip` when nothing changed.
   */
  private _rewrite(
    r: StoreRecord,
    hops: readonly PathHop[],
    sourceId: string,
    change: (portion: EntityDocument) => EntityDocument,
  ): Promise<BulkStep> {
    const walk = (value: unknown, rest: readonly PathHop[]): unknown => {
      const [hop, ...tail] = rest;
      if (hop === undefined) {
        return isObject(value) && scalar(value['id']) === sourceId ? change(value) : value;
      }
      if (!isObject(value)) {
        return value;
      }
      const inner = value[hop.field];
      const next =
        hop.isMany && Array.isArray(inner)
          ? inner.map((item: unknown) => walk(item, tail))
          : hop.isMany
            ? inner
            : walk(inner, tail);
      return { ...value, [hop.field]: next };
    };
    const first = hops[0]?.field;
    if (first === undefined) {
      return Promise.resolve('skip');
    }
    const next = (walk(r.value, hops) as EntityDocument)[first];
    return JSON.stringify(next) === JSON.stringify(r.value[first])
      ? Promise.resolve('skip')
      : this._patchOwner(r, { [first]: next }, []);
  }

  /**
   * Runs a batch job whose condition the job itself makes false: reads a batch, handles each
   * record, and repeats until nothing matches. Records handled as `skip` are left out of later
   * batches; a batch that only meets concurrent writes is read again, a few times at most.
   */
  private async _bulk(
    where: readonly StoreWhere[],
    options: BulkOptions,
    handle: (r: StoreRecord) => Promise<BulkStep>,
  ): Promise<number> {
    const size = options.batchSize ?? 500;
    const skipped = new Set<string>();
    let count = 0;
    let stalls = 0;
    for (;;) {
      const records = (
        await this._collection().find({ where, limit: size + skipped.size, isConsistent: true })
      ).filter((r) => !skipped.has(r.key));
      if (records.length === 0) {
        return count;
      }
      let done = 0;
      for (const r of records) {
        const step = await handle(r);
        if (step === 'done') {
          done++;
        } else if (step === 'skip') {
          skipped.add(r.key);
        }
      }
      count += done;
      stalls = done === 0 && records.some((r) => !skipped.has(r.key)) ? stalls + 1 : 0;
      if (stalls > 5) {
        throw new RevisionConflictError({ entity: this.definition.fqn, id: records[0]?.key ?? '' });
      }
      await this._pause(options);
    }
  }

  /** Runs a batch job by paging through every match in a fixed order; for conditions it can't close. */
  private async _page(
    where: readonly StoreWhere[],
    options: BulkOptions,
    handle: (r: StoreRecord) => Promise<BulkStep>,
  ): Promise<number> {
    const size = options.batchSize ?? 500;
    const orderBy: StoreOrder[] = [
      ...this.definition.isolation.map((n): StoreOrder => ({
        path: `${n}.id`,
        direction: 'asc',
      })),
      { path: 'id', direction: 'asc' },
    ];
    let count = 0;
    for (let offset = 0; ; offset += size) {
      const records = await this._collection().find({
        where,
        orderBy,
        limit: size,
        offset,
        isConsistent: true,
      });
      for (const r of records) {
        if ((await handle(r)) === 'done') {
          count++;
        }
      }
      if (records.length < size) {
        return count;
      }
      await this._pause(options);
    }
  }

  private async _pause(options: BulkOptions): Promise<void> {
    if ((options.pauseMs ?? 0) > 0) {
      await new Promise((resolve) => setTimeout(resolve, options.pauseMs));
    }
  }

  /** Patches an owner under its CAS, raising its revision; `retry` when it changed meanwhile. */
  private async _patchOwner(
    r: StoreRecord,
    set: Readonly<Record<string, unknown>>,
    unset: readonly string[],
  ): Promise<BulkStep> {
    const revision = (r.value['_revision'] as number) + 1;
    try {
      await this._collection().patch(
        r.key,
        { set: { ...set, _revision: revision }, unset },
        r.cas === undefined ? {} : { cas: r.cas },
      );
    } catch (e) {
      if (e instanceof StoreChangedError) {
        return 'retry';
      }
      if (e instanceof StoreMissingError) {
        return 'skip';
      }
      throw e;
    }
    await this._invalidate(this._isoOf(r.value), scalar(r.value['id']), revision, []);
    return 'done';
  }

  /** The conditions that keep a job inside the source's isolation; none for a global source. */
  private _isoConditions(isolation: EntityIsolation): StoreCondition[] {
    return Object.entries(isolation).map(([name, value]) => ({
      path: `${name}.id`,
      op: 'eq',
      values: [value],
    }));
  }

  /** The isolation values of a stored record, in the order of the entity's names. */
  private _isoOf(doc: EntityDocument): string[] {
    return this.definition.isolation.map((name) => scalar(doc[name]));
  }

  /** The shape of the portion this entity stores at a path; `undefined` past a cut cycle. */
  private _shapeAt(path: GraphPath): PortionShape | undefined {
    const [first, ...rest] = path.hops;
    if (first === undefined) {
      return undefined;
    }
    let shape: PortionShape | undefined = entityMeta.portion(first.target);
    for (const hop of rest) {
      shape = shape?.[hop.field]?.shape;
    }
    return shape;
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

  /**
   * The ids a search text matches, best first, from the hook that answers searches.
   * @throws {FilterFieldError} for an entity without `@Search` fields; {DeveloperError}
   * `leyyo.entity.no-search` when no hook answers.
   */
  private async _searchIds(
    iso: readonly string[],
    query: string,
    scope: 'all' | 'suggest',
  ): Promise<string[]> {
    const def = this.definition;
    if (def.search.high.length === 0 && def.search.middle.length === 0) {
      throw new FilterFieldError({ entity: def.fqn, field: 'query', use: 'search' });
    }
    const result = await entities.$leyyo.searchIds({
      entity: def.fqn,
      isolation: this._isolationOf(iso),
      query: query.slice(0, SEARCH_QUERY_MAX),
      scope,
      limit: SEARCH_IDS_MAX,
    });
    return [...result.ids];
  }

  /** The isolation values by name. */
  private _isolationOf(iso: readonly string[]): Record<string, string> {
    return Object.fromEntries(this.definition.isolation.map((n, i) => [n, iso[i] ?? '']));
  }

  /**
   * Whether the records' search documents are kept: the entity has `@Search` fields and a hook
   * takes documents (`entities.hook(...)`); then every write leaves an event in the outbox.
   */
  private _isSearched(): boolean {
    const { high, middle } = this.definition.search;
    return (
      (high.length > 0 || middle.length > 0) && entities.$leyyo.hasDocuments(this.definition.fqn)
    );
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
  private async _emit(tx: StoreTransaction, event: OutboxEvent | undefined): Promise<void> {
    if (event !== undefined) {
      await tx.insert(this._outboxCollection(), event.id, event as unknown as EntityDocument);
    }
  }

  private _outboxCollection(): StoreCollection {
    return this._store().collection(this._options.outboxCollection ?? 'outbox');
  }

  private _found(doc: T | undefined, id: string | number): T {
    if (doc === undefined) {
      throw new RecordNotFoundError({ entity: this.definition.fqn, id });
    }
    return doc;
  }

  /**
   * The document store; checked once per store that it has transactions, since records are
   * written with their unique keys, trash records and outbox events in one.
   * @throws {DeveloperError} `leyyo.entity.no-transactions` when the store has none.
   */
  private _store(): EntityStore {
    const store = entityStores.get(this._options.store ?? ENTITY_DEFAULT_NAME);
    if (store !== this._checkedStore) {
      if (!store.capabilities.hasTransactions) {
        throw new DeveloperError(
          'leyyo.entity.no-transactions',
          'The entity store of a repository has no transactions',
          { entity: this.definition.fqn, store: store.name, driver: store.tech },
        );
      }
      this._checkedStore = store;
    }
    return store;
  }

  private _collection(): StoreCollection {
    this._verify();
    return this._store().collection(this._options.collection);
  }

  private _trashCollection(): StoreCollection {
    return this._store().collection(this._options.trashCollection ?? 'trashes');
  }

  private _cache(): CacheBase | undefined {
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
    const def = this.definition;
    return (
      name.startsWith('_') ||
      SYSTEM.includes(name) ||
      def.isolation.includes(name) ||
      // Date parts are written by the repository.
      (name.endsWith('Parts') && def.dateParts.includes(name.slice(0, -'Parts'.length)))
    );
  }

  /** Writes the parts of every date that keeps them, or removes them when the date is gone. */
  private _writeParts(doc: EntityDocument): void {
    for (const name of this.definition.dateParts) {
      const parts = datePartsTool.of(doc[name]);
      if (parts === undefined) {
        Reflect.deleteProperty(doc, `${name}Parts`);
      } else {
        doc[`${name}Parts`] = parts;
      }
    }
  }

  /**
   * Writes the exchange fields among `changed`: `values` and `rateAt` at the rates of the day of
   * `at` (or of today), kept from `current` while the amount, the currency and that day stay.
   * @throws {InvalidExchangeError}, {ExchangeRateMissingError}.
   */
  private async _exchange(
    doc: EntityDocument,
    current: EntityDocument | undefined,
    changed: readonly string[],
  ): Promise<void> {
    for (const field of this.definition.fields.values()) {
      const at = field.exchange?.at;
      if (
        field.exchange === undefined ||
        !(changed.includes(field.name) || (at !== undefined && changed.includes(at)))
      ) {
        continue;
      }
      const value = doc[field.name];
      if (value === undefined || value === null) {
        continue;
      }
      const source = entityContext.exchange();
      const { currency, amount } = this._exchangeInput(field.name, value, source.currencies);
      const day = datePartsTool.dayOf(at === undefined ? undefined : doc[at]) ?? this._today();
      const before = current?.[field.name] as StoredExchange | undefined;
      if (
        before?.amount === amount &&
        before.currency.id === currency &&
        (at === undefined || before.rateAt === day)
      ) {
        doc[field.name] = before;
        continue;
      }
      doc[field.name] = {
        currency: { id: currency },
        amount,
        rateAt: day,
        values: await this._exchangeValues(currency, amount, day, source.currencies),
      } satisfies StoredExchange;
    }
  }

  /**
   * The currency and amount of an exchange input.
   * @throws {InvalidExchangeError}.
   */
  private _exchangeInput(
    field: string,
    value: unknown,
    currencies: readonly string[],
  ): { readonly currency: string; readonly amount: number } {
    const currency = isObject(value) && isObject(value['currency']) ? value['currency']['id'] : '';
    const amount = isObject(value) ? value['amount'] : undefined;
    if (
      typeof currency !== 'string' ||
      !currencies.includes(currency) ||
      typeof amount !== 'number' ||
      !Number.isFinite(amount)
    ) {
      throw new InvalidExchangeError({ entity: this.definition.fqn, field });
    }
    return { currency, amount };
  }

  /**
   * The amount in each of `targets` at the rates of `day`, rounded to 2 decimals.
   * @throws {ExchangeRateMissingError}.
   */
  private async _exchangeValues(
    currency: string,
    amount: number,
    day: string,
    targets: readonly string[],
  ): Promise<Record<string, number>> {
    const others = targets.filter((c) => c !== currency);
    const rates = others.length === 0 ? {} : await entityContext.exchange().rates(day, currency);
    const values: Record<string, number> = {};
    for (const target of targets) {
      const rate = target === currency ? 1 : rates?.[target];
      if (rate === undefined || !Number.isFinite(rate)) {
        throw new ExchangeRateMissingError({ day, currency: target });
      }
      values[target] = Math.round(amount * rate * 100) / 100;
    }
    return values;
  }

  private _today(): string {
    return new Date().toISOString().slice(0, 10);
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

  private async _removeKeys(tx: StoreTransaction, uniques: readonly UniqueEntry[]): Promise<void> {
    const col = this._collection();
    for (const u of uniques) {
      const read = await tx.get(col, u.key);
      if (read !== undefined) {
        await tx.remove(col, read);
      }
    }
  }

  /**
   * Runs the work in a transaction. A store that buffers its writes (DynamoDB) reports a taken key
   * only when it commits, after `_claim` returned; that conflict is mapped to its field here.
   */
  private async _transaction(work: (tx: StoreTransaction) => Promise<void>): Promise<void> {
    let claims = new Map<string, string>();
    try {
      await this._store().transaction(async (tx) => {
        claims = new Map();
        this._claims.set(tx, claims);
        await work(tx);
      });
    } catch (e) {
      const field = e instanceof StoreExistsError ? claims.get(String(e.params['key'])) : undefined;
      if (field !== undefined) {
        this._conflict(e, field);
      }
      throw e;
    }
  }

  /** Inserts a key that a field claims (the record's own key claims `id`) inside a transaction. */
  private async _claim(
    tx: StoreTransaction,
    col: StoreCollection,
    key: string,
    value: StoreValue,
    field: string,
  ): Promise<void> {
    this._claims.get(tx)?.set(key, field);
    await tx.insert(col, key, value).catch((e: unknown) => this._conflict(e, field));
  }

  private _conflict(e: unknown, field: string): never {
    if (e instanceof StoreExistsError) {
      throw new UniqueConflictError({ entity: this.definition.fqn, field });
    }
    throw e;
  }

  private _changed(e: unknown, id: string | number): never {
    if (e instanceof StoreChangedError) {
      throw new RevisionConflictError({ entity: this.definition.fqn, id });
    }
    throw e;
  }

  private _baseWhere(iso: readonly string[]): StoreCondition[] {
    const where: StoreCondition[] = this.definition.isolation.map((name, i) => ({
      path: `${name}.id`,
      op: 'eq',
      values: [iso[i] ?? ''],
    }));
    // Only records have a revision; unique key documents and counters share the collection.
    where.push({ path: '_revision', op: 'not-undefined' }, { path: '_trashId', op: 'undefined' });
    return where;
  }

  /** Grouping takes filterable fields, like filtering. */
  private _checkListField(field: string, use: 'filter' | 'sort' | 'group'): void {
    let path = field;
    let root = path.split('.')[0] ?? path;
    // The parts of a date (`saleDateParts.month`) are listed like the date.
    const date = root.slice(0, -'Parts'.length);
    if (root.endsWith('Parts') && this.definition.dateParts.includes(date)) {
      root = date;
      path = date;
    }
    const flags = this.definition.fields.get(root)?.flags;
    const ok =
      ALWAYS_LISTABLE.includes(path) ||
      (use === 'sort' ? flags?.isSortable : flags?.isFilterable) === true;
    if (!ok) {
      throw new FilterFieldError({ entity: this.definition.fqn, field, use });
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
