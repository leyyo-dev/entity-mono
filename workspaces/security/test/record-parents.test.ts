import { afterAll, afterEach, beforeAll, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { backgroundWork, config, Field, hub } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Entity, entityContext, queryFilters, Repo, repositories } from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { ContainsRecord } from '@leyyo/security';
import { recordAcls, recordParents, recordRefs, recordTree } from '@leyyo/security-entity';

@Entity('test.parents.Doc', { mode: 'current' })
class Doc {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.parents.Folder', { mode: 'current' })
@ContainsRecord(() => Doc)
class Folder {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.parents.Note', { mode: 'current' })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.parents.Page', { mode: 'current' })
class Page {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.parents.Shelf', { mode: 'current' })
@ContainsRecord(() => Page)
class Shelf {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.parents.Leaf', { mode: 'current' })
class Leaf {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.parents.Bin', { mode: 'current' })
@ContainsRecord(() => Leaf)
class Bin {
  @Field('leyyo.core.PlainText')
  id!: string;
}

let folders: Repo<Folder>;
const ada = ['ro.editor~us.ada', 'ro.editor~*'];
const ask = (key = 'acme ada see') => recordParents.of({ key, cls: Doc, tokens: ada });

/** Loads the config with these keys. */
const load = (keys: Record<string, string> = {}): void => {
  config.$testReset();
  config.load({ sources: [testTool.source(keys)] });
};

beforeAll(async () => {
  load();
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'us.writer', language: () => 'en' });
  recordRefs.use((_repo, id) => `do.${id}`);
  folders = new (class extends Repo<Folder> {
    constructor() {
      super(Folder, { collection: 'folders', ids: 'given' });
    }
  })();
  new (class extends Repo<Doc> {
    constructor() {
      super(Doc, { collection: 'docs', ids: 'given' });
    }
  })();
  new (class extends Repo<Note> {
    constructor() {
      super(Note, { collection: 'notes', ids: 'given' });
    }
  })();
  const shelves = new (class extends Repo<Shelf> {
    constructor() {
      super(Shelf, { collection: 'shelves', ids: 'given' });
    }
  })();
  const bins = new (class extends Repo<Bin> {
    constructor() {
      super(Bin, { collection: 'bins', ids: 'given' });
    }
  })();
  for (const cls of [Page, Leaf]) {
    new (class extends Repo<object> {
      constructor() {
        super(cls, { collection: cls.name.toLowerCase(), ids: 'given' });
      }
    })();
  }
  await shelves.insert({ id: 's1' });
  await shelves.insert({ id: 's2' });
  await bins.insert({ id: 'b1' });
  await recordAcls.set(shelves, 's1', { allowTokens: ['ro.editor~*'] });
  await recordAcls.set(shelves, 's2', { denyTokens: ['ro.editor~*'] });
  await recordAcls.set(bins, 'b1', { allowTokens: ['ro.viewer~us.ada'] });
  for (const id of ['f1', 'f2', 'f3']) {
    await folders.insert({ id });
  }
  await recordAcls.set(folders, 'f1', { allowTokens: ['ro.editor~us.ada'] });
  await recordAcls.set(folders, 'f2', { denyTokens: ['ro.editor~us.ada'] });
  await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'], denyTokens: [] });
});

afterEach(() => {
  vi.restoreAllMocks();
  recordParents.forget();
});

type Deliver = (topic: string, key: string | undefined, data: unknown) => Promise<void>;

/** Sets the broadcast on a hub whose topic source records its handlers; undone after the test. */
const broadcast = async (published: unknown[] = []): Promise<Deliver[]> => {
  const heard: Deliver[] = [];
  hub.useTopics({
    subscribe: (_topics, handler) => {
      heard.push(handler);
      return Promise.resolve(() => Promise.resolve());
    },
  });
  onTestFinished(async () => {
    recordParents.$testReset();
    await hub.stop();
    hub.$testReset();
  });
  recordParents.broadcast({
    topic: 'security.record-acl-written',
    publish: (topic, data) => {
      published.push({ topic, data });
      return Promise.resolve();
    },
  });
  await hub.start();
  await hub.whenSynced();
  return heard;
};

/** Changes the ACL of a folder past `recordAcls`, so no pod is told. */
const quietly = async (id: string, change: { allowTokens?: string[]; denyTokens?: string[] }) => {
  await folders.setInternal(id, '_auth', { ...(await recordAcls.of(folders, id)), ...change });
};

afterAll(() => {
  queryFilters.$testReset();
  recordRefs.$testReset();
  config.$testReset();
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('recordTree and recordParents', () => {
  test('[entity-t575] the tree follows @ContainsRecord both ways; a class nothing contains reads no parent', async () => {
    testMatch.same(recordTree.ancestorsOf(Doc), [Folder]);
    testMatch.same(recordTree.descendantsOf(Folder), [Doc]);
    testMatch.same(recordTree.ancestorsOf(Note), []);
    testMatch.same(await recordParents.of({ key: 'k', cls: Note, tokens: ada }), {
      allowParents: [],
      denyParents: [],
    });
  });

  test('[entity-t576] finds the parents that allow and deny the caller, also those the filter hides', async () => {
    queryFilters.use((q) => (q.cls === Folder ? 'none' : undefined));
    try {
      testMatch.same(await ask(), { allowParents: ['do.f1'], denyParents: ['do.f2'] });
    } finally {
      queryFilters.$testReset();
    }
  });

  test('[entity-t577] keeps an answer for its TTL; a write of the process drops it', async () => {
    testMatch.like(await ask(), { denyParents: ['do.f2'] });
    await folders.setInternal('f3', '_auth', {
      ...(await recordAcls.of(folders, 'f3')),
      denyTokens: ['ro.editor~*'],
    });
    testMatch.like(await ask(), { denyParents: ['do.f2'] });
    await recordAcls.set(folders, 'f3', { denyTokens: ['ro.editor~*'] });
    testMatch.like(await ask(), { denyParents: ['do.f2', 'do.f3'] });
  });

  test('[entity-t578] more allowing parents than the limit are cut; more denying ones read nothing', async () => {
    load({ SECURITY_RECORD_ACL_PARENTS_MAX: '1' });
    await recordAcls.set(folders, 'f3', {
      allowTokens: ['ro.editor~*'],
      denyTokens: ['ro.editor~*'],
    });
    try {
      assert.equal(await ask('acme ada x'), 'none');
      // Tokens left out stay (entity-t675); `[]` removes them.
      await recordAcls.set(folders, 'f3', { allowTokens: ['ro.editor~*'], denyTokens: [] });
      testMatch.same(await ask('acme ada y'), { allowParents: ['do.f1'], denyParents: ['do.f2'] });
    } finally {
      load();
      await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'], denyTokens: [] });
    }
  });

  test('[entity-t1141] denying parents past one page of a list are all read', async () => {
    const many = Array.from({ length: 130 }, (_, i) => `z${String(i).padStart(3, '0')}`);
    for (const id of many) {
      await folders.insert({ id });
      await recordAcls.set(folders, id, { denyTokens: ['ro.editor~us.many'] });
    }
    recordParents.forget();
    const found = await recordParents.of({ key: 'many', cls: Doc, tokens: ['ro.editor~us.many'] });
    assert.ok(found !== 'none');
    testMatch.same([...found.denyParents].sort(), many.map((id) => `do.${id}`).sort());
  });

  test('[entity-t579] a caller without tokens reads no parent', async () => {
    testMatch.same(await recordParents.of({ key: 'k', cls: Doc, tokens: [] }), {
      allowParents: [],
      denyParents: [],
    });
  });

  test('[entity-t669] two classes with other ancestors never share their parents, in either order', async () => {
    const askOf = (cls: typeof Doc | typeof Page) =>
      recordParents.of({ key: 'acme ada see', cls, tokens: ada });
    const doc = { allowParents: ['do.f1'], denyParents: ['do.f2'] };
    const page = { allowParents: ['do.s1'], denyParents: ['do.s2'] };
    testMatch.same(await askOf(Doc), doc);
    testMatch.same(await askOf(Page), page);
    recordParents.forget();
    testMatch.same(await askOf(Page), page);
    testMatch.same(await askOf(Doc), doc);
    // Both kept: asked again, each class still gets its own answer.
    testMatch.same(await askOf(Doc), doc);
    testMatch.same(await askOf(Page), page);
  });

  test('[entity-t670] a class whose parents deny nothing never opens one whose parents deny', async () => {
    const askOf = (cls: typeof Doc | typeof Leaf) =>
      recordParents.of({ key: 'acme ada see', cls, tokens: ada });
    // Asked at once too: the reads under way are kept apart as well.
    const [leaf, doc] = await Promise.all([askOf(Leaf), askOf(Doc)]);
    testMatch.same(leaf, { allowParents: [], denyParents: [] });
    testMatch.same(doc, { allowParents: ['do.f1'], denyParents: ['do.f2'] });
    recordParents.forget();
    testMatch.same(await askOf(Leaf), { allowParents: [], denyParents: [] });
    testMatch.like(await askOf(Doc), { denyParents: ['do.f2'] });
    recordParents.forget();
    testMatch.like(await askOf(Doc), { denyParents: ['do.f2'] });
    testMatch.same(await askOf(Leaf), { allowParents: [], denyParents: [] });
  });

  test('[entity-t671] the parts of the key never run into each other; token order does not matter', async () => {
    const of = (key: string, tokens: string[]) => recordParents.of({ key, cls: Doc, tokens });
    // One token holding a comma is not the two tokens it would join.
    testMatch.same(await of('k', ['ro.x,ro.y']), { allowParents: [], denyParents: [] });
    testMatch.same(await of('k', ['ro.x', 'ro.editor~us.ada']), {
      allowParents: ['do.f1'],
      denyParents: ['do.f2'],
    });
    // A key ending in a space and a token are not another key with another token.
    testMatch.same(await of('k ro.editor~us.ada', ['none']), { allowParents: [], denyParents: [] });
    const read = vi.spyOn(Repo.prototype, 'listInternal');
    testMatch.same(await of('k', ['ro.editor~us.ada', 'ro.x', 'ro.x']), {
      allowParents: ['do.f1'],
      denyParents: ['do.f2'],
    });
    assert.equal(read.mock.calls.length, 0);
  });

  test('[entity-t583] broadcast: an ACL write is published, and a pod that hears it drops its parents', async () => {
    const published: unknown[] = [];
    const heard = await broadcast(published);
    testMatch.like(await ask(), { denyParents: ['do.f2'] });
    await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'], denyTokens: [] });
    testMatch.same(published, [
      { topic: 'security.record-acl-written', data: { reason: 'acl-written' } },
    ]);
    testMatch.like(await ask(), { denyParents: ['do.f2'] });
    // Another pod wrote an ACL: this pod reads the parents again.
    await quietly('f3', { denyTokens: ['ro.editor~*'] });
    testMatch.like(await ask(), { denyParents: ['do.f2'] });
    const deliver = heard.at(-1);
    assert.ok(deliver);
    await deliver('security.record-acl-written', undefined, { reason: 'acl-written' });
    testMatch.like(await ask(), { denyParents: ['do.f2', 'do.f3'] });
    await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'], denyTokens: [] });
  });

  test('[entity-t584] with the broadcast an answer is kept 10 min, one without parents 5 min; without it 30 s', async () => {
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    const bo = ['ro.editor~us.bo', 'ro.editor~*'];
    const askBo = () => recordParents.of({ key: 'acme bo see', cls: Doc, tokens: bo });
    // Without the broadcast: 30 s.
    testMatch.like(await ask(), { denyParents: ['do.f2'] });
    await quietly('f3', { denyTokens: ['ro.editor~*'] });
    now.mockReturnValue(start + 31_000);
    testMatch.like(await ask(), { denyParents: ['do.f2', 'do.f3'] });
    await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'], denyTokens: [] });
    // With it: 10 min, and 5 min for an answer without parents.
    await broadcast();
    now.mockReturnValue(start);
    testMatch.like(await ask(), { denyParents: ['do.f2'] });
    testMatch.same(await askBo(), { allowParents: [], denyParents: [] });
    await quietly('f3', { denyTokens: ['ro.editor~*'] });
    now.mockReturnValue(start + 301_000);
    testMatch.like(await ask(), { denyParents: ['do.f2'] });
    testMatch.same(await askBo(), { allowParents: [], denyParents: ['do.f3'] });
    now.mockReturnValue(start + 601_000);
    testMatch.like(await ask(), { denyParents: ['do.f2', 'do.f3'] });
    await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'], denyTokens: [] });
  });

  test('[entity-t585] a second broadcast is a developer error; a failed publish leaves the write done', async () => {
    recordParents.broadcast({
      topic: 'security.record-acl-written',
      publish: () => Promise.reject(new Error('broker down')),
    });
    onTestFinished(() => {
      recordParents.$testReset();
      hub.$testReset();
    });
    assert.equal(
      testTool.codeOf(() => {
        recordParents.broadcast({ topic: 'other', publish: () => Promise.resolve() });
      }),
      'leyyo.security.entity.parents.broadcast-set',
    );
    await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'], denyTokens: [] });
    await testTool.flush();
    testMatch.like(await recordAcls.of(folders, 'f3'), { allowTokens: ['ro.viewer~us.ada'] });
  });

  test('[entity-t1072] the publish of an ACL write is deferred work: pending until it ends, so an edge call keeps it and the stop waits for it', async () => {
    let finish: (() => void) | undefined;
    recordParents.broadcast({
      topic: 'security.record-acl-written',
      publish: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    });
    onTestFinished(() => {
      recordParents.$testReset();
      hub.$testReset();
    });
    const before = backgroundWork.pending;
    recordParents.forget();
    assert.equal(backgroundWork.pending, before + 1);
    assert.equal(await backgroundWork.settleWithin(5), false);
    finish?.();
    await backgroundWork.settle();
    assert.equal(backgroundWork.pending, before);
  });
});
