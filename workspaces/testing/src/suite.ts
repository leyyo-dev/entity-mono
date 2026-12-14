import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import {
  Field,
  UnprocessableContentError,
  ValidationError,
  type BaseError,
  type FieldIssues,
} from '@leyyo/core';
import {
  Entity,
  ENTITY_TOPICS,
  entityFiles,
  FileRelation,
  InvalidRefError,
  RelationNotFoundError,
  Repo,
  type EntityDocument,
  type EntityFileHook,
  type FilesEventData,
} from '@leyyo/entity';
import type { StoreCollection, StoreWhere } from '@leyyo/record';

// Creating and removing the place of a run on a real server takes long (a scope, a database).
const SETUP_MS = 120_000;

/** A record of the repository section: a code that the hook checks. */
@Entity('leyyo.entity.testing.SuiteBasket', { softDelete: false })
class SuiteBasket {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  code?: string;
  @Field('number | undefined')
  qty?: number;
}

/** The error the hook of the repository section reports for a code other than `ok`. */
class SuiteCodeError extends UnprocessableContentError {}

/**
 * A repository on the collection of the suite whose hooks report field errors (`FieldIssues`):
 * the repository refuses the write with one 422 before it touches the store, on every store.
 */
class SuiteBasketRepo extends Repo {
  constructor(col: StoreCollection) {
    super(SuiteBasket, {
      store: col.store.name,
      collection: col.name,
      trashCollection: col.name,
      outboxCollection: col.name,
      leyyoOwned: true,
    });
  }

  protected override beforeInsert(doc: EntityDocument, issues: FieldIssues): Promise<void> {
    this._check(doc, issues);
    return Promise.resolve();
  }

  protected override beforeUpdate(
    next: EntityDocument,
    _current: EntityDocument,
    issues: FieldIssues,
  ): Promise<void> {
    this._check(next, issues);
    return Promise.resolve();
  }

  private _check(doc: EntityDocument, issues: FieldIssues): void {
    if (doc['code'] !== undefined && doc['code'] !== 'ok') {
      issues.add('$.code', new SuiteCodeError({ code: doc['code'] }));
    }
  }
}

/** A record of the file section: a single file, a list and a wrapped file. */
@Entity('leyyo.entity.testing.SuiteAlbum', { softDelete: false })
class SuiteAlbum {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object | undefined')
  @FileRelation()
  cover?: unknown;
  @Field('object[] | undefined')
  @FileRelation({ isMany: true })
  photos?: unknown;
  @Field('object | undefined')
  @FileRelation({ isWrapped: true })
  banner?: unknown;
}

/** A repository of albums on the collection of the suite; its events go there too. */
class SuiteAlbumRepo extends Repo {
  constructor(col: StoreCollection) {
    super(SuiteAlbum, {
      store: col.store.name,
      collection: col.name,
      trashCollection: col.name,
      outboxCollection: col.name,
      leyyoOwned: true,
    });
  }
}

/** The files of the suite's hook, by id: what a file service would answer. */
const SUITE_FILES: Readonly<Record<string, { name: string; mimeType: string; sizeBytes: number }>> =
  {
    f1: { name: 'one.png', mimeType: 'image/png', sizeBytes: 1 },
    f2: { name: 'two.png', mimeType: 'image/png', sizeBytes: 2 },
    f3: { name: 'three.pdf', mimeType: 'application/pdf', sizeBytes: 3 },
  };

/** The file hook of the suite: it gives the lookups of `SUITE_FILES`; claims are the outbox's. */
const suiteHook: EntityFileHook = {
  name: 'main',
  lookups: (ids) =>
    Promise.resolve(
      ids.flatMap((id) => {
        const file = SUITE_FILES[id];
        return file === undefined ? [] : [{ id, ...file, url: `suite://${id}` }];
      }),
    ),
  claim: () => Promise.resolve(),
  release: () => Promise.resolve(),
};

/** An empty, queryable collection for the suite, with how to remove it afterwards. */
/** An empty, queryable collection of a record store, with how to remove it afterwards. */
export interface EntityRepoSuiteTarget {
  readonly collection: StoreCollection;
  readonly dispose?: () => Promise<void>;
}

/** Opens the store and gives an empty collection whose name is unique per call. */
export type EntityRepoSuiteFactory = (name: string) => Promise<EntityRepoSuiteTarget>;

/**
 * The behaviour of repositories that depends on the record store under them (the hooks of a
 * write, file relations): `entityRepoSuite(async (name) => ({ collection, dispose }))` on the
 * memory store and on every server whose keys are set. The collection must answer queries; the
 * suite closes the store at the end, after `dispose`.
 */
export function entityRepoSuite(create: EntityRepoSuiteFactory): void {
  let target: EntityRepoSuiteTarget | undefined;
  let col: StoreCollection;

  const keys = async (...where: StoreWhere[]): Promise<string[]> =>
    (await col.find({ where, isConsistent: true })).map((r) => r.key).sort();

  beforeAll(async () => {
    target = await create(`suite_${String(process.pid)}_${String(Date.now())}`);
    col = target.collection;
  }, SETUP_MS);

  afterAll(async () => {
    if (target === undefined) {
      return;
    }
    await target.dispose?.();
    await col.store.close();
  }, SETUP_MS);

  describe(`repository hooks`, () => {
    let repo: SuiteBasketRepo;
    beforeAll(() => {
      repo = new SuiteBasketRepo(col);
    });
    const paths = (e: unknown): unknown[] => {
      assert.ok(e instanceof ValidationError);
      return e.leaves.map((i: BaseError) => i.params['path']).sort();
    };
    const errorOf = (call: Promise<unknown>): Promise<unknown> =>
      call.then(
        () => undefined,
        (e: unknown) => e,
      );

    test(`[entity-t615] field errors of beforeInsert and the input pipeline are one 422; nothing is written`, async () => {
      const before = await keys();
      const error = await errorOf(repo.insert({ code: 'bad', qty: 'many' }));
      testMatch.same(paths(error), ['$.code', '$.qty']);
      testMatch.same(await keys(), before);
    });

    test(`[entity-t616] field errors of beforeUpdate keep the record as it is stored`, async () => {
      const basket = await repo.insert({ code: 'ok', qty: 1 });
      const id = String(basket['id']);
      testMatch.same(paths(await errorOf(repo.update(id, { code: 'bad' }))), ['$.code']);
      testMatch.like(await repo.get(id), { code: 'ok', qty: 1, _revision: 1 });
      testMatch.like(await repo.update(id, { qty: 2 }), { code: 'ok', qty: 2, _revision: 2 });
      await repo.remove(id);
    });
  });

  describe(`file relations`, () => {
    let repo: SuiteAlbumRepo;
    beforeAll(() => {
      entityFiles.$testUse({ find: (name) => (name === 'main' ? suiteHook : undefined) });
      repo = new SuiteAlbumRepo(col);
    });
    afterAll(() => {
      entityFiles.$testUse(undefined);
    });
    /** The `entity.files-changed` events of a record, oldest first. */
    const filesOf = async (id: string): Promise<FilesEventData[]> =>
      (
        await col.find({
          where: [{ path: 'topic', op: 'eq', values: [ENTITY_TOPICS.filesChanged] }],
          isConsistent: true,
        })
      )
        .map((r) => r.value as unknown as { data: FilesEventData; revision: number })
        .filter((e) => e.data.id === id)
        .sort((a, b) => a.revision - b.revision)
        .map((e) => e.data);

    test(`[entity-t621] a file field stores the ref of its file; a wrapped one keeps its custom values; an unknown file fails the write`, async () => {
      const album = await repo.insert({
        cover: { id: 'f1', name: 'sent.png', url: 'x' },
        photos: [{ id: 'f2' }, { id: 'f2' }, { id: 'f3' }],
        banner: { lookup: { id: 'f3', name: 'b' }, custom: { caption: 'Front' } },
      });
      const id = String(album['id']);
      const stored = await col.get(id);
      testMatch.like(stored?.value, {
        cover: { id: 'f1' },
        photos: [{ id: 'f2' }, { id: 'f3' }],
        banner: { lookup: { id: 'f3' }, custom: { caption: 'Front' } },
      });
      assert.equal((stored?.value['cover'] as EntityDocument)['name'], undefined);
      await assert.rejects(repo.insert({ cover: { id: 'missing' } }), RelationNotFoundError);
      await assert.rejects(repo.insert({ photos: [{ name: 'x' }] }), InvalidRefError);
      await assert.rejects(repo.insert({ banner: { id: 'f1' } }), InvalidRefError);
      await repo.remove(id);
    });

    test(`[entity-t622] a write leaves one files-changed event: the files it gained to claim, the ones it lost to release; a removal releases all`, async () => {
      const album = await repo.insert({ cover: { id: 'f1' }, photos: [{ id: 'f2' }] });
      const id = String(album['id']);
      await repo.update(id, { cover: { id: 'f3' } });
      // Nothing changed in the files: no event.
      await repo.update(id, { photos: [{ id: 'f2' }] });
      await repo.update(id, { photos: null });
      await repo.remove(id);
      const events = await filesOf(id);
      testMatch.same(
        events.map((e) => e.changes),
        [
          [{ hook: 'main', claim: ['f1', 'f2'], release: [] }],
          [{ hook: 'main', claim: ['f3'], release: ['f1'] }],
          [{ hook: 'main', claim: [], release: ['f2'] }],
          [{ hook: 'main', claim: [], release: [], isReleaseAll: true }],
        ],
      );
      testMatch.like(events[0], {
        entity: 'leyyo.entity.testing.SuiteAlbum',
        id,
        owner: { urn: 'leyyo.entity.testing.SuiteAlbum', id },
      });
    });

    test(`[entity-t623] reads give the lookups of the files; a wrapped file its lookup and custom; a file the hook lacks is named by its id`, async () => {
      const album = await repo.insert({
        cover: { id: 'f1' },
        photos: [{ id: 'f2' }, { id: 'f3' }],
        banner: { lookup: { id: 'f3' }, custom: { caption: 'Front' } },
      });
      const id = String(album['id']);
      const [view] = await repo.views([await repo.get(id)]);
      testMatch.like(view, {
        cover: {
          id: 'f1',
          name: 'one.png',
          mimeType: 'image/png',
          sizeBytes: 1,
          url: 'suite://f1',
        },
        photos: [
          { id: 'f2', name: 'two.png' },
          { id: 'f3', name: 'three.pdf' },
        ],
        banner: { lookup: { id: 'f3', mimeType: 'application/pdf' }, custom: { caption: 'Front' } },
      });
      // A file the service lost since.
      const stale = { ...((await repo.get(id)) as EntityDocument), cover: { id: 'gone' } };
      testMatch.like((await repo.views([stale]))[0], { cover: { id: 'gone', name: '?gone' } });
      await repo.remove(id);
    });
  });
}
