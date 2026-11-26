import { afterAll, afterEach, beforeAll, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Field, hub } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Entity,
  entityContext,
  entityStores,
  queryFilters,
  Repo,
  repositories,
} from '@leyyo/entity';
import { MemoryEntityStore } from '@leyyo/entity/testing';
import { Contains } from '@leyyo/security';
import { recordAcls, recordParents, recordRefs, recordTree } from '@leyyo/security-entity';

@Entity('test.parents.Doc', { mode: 'current' })
class Doc {
  @Field('leyyo.core.PlainText') id!: string;
}

@Entity('test.parents.Folder', { mode: 'current' })
@Contains(() => Doc)
class Folder {
  @Field('leyyo.core.PlainText') id!: string;
}

@Entity('test.parents.Note', { mode: 'current' })
class Note {
  @Field('leyyo.core.PlainText') id!: string;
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
  await MemoryEntityStore.create().attach().connect();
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
  for (const id of ['f1', 'f2', 'f3']) {
    await folders.insert({ id });
  }
  await recordAcls.set(folders, 'f1', { allowTokens: ['ro.editor~us.ada'] });
  await recordAcls.set(folders, 'f2', { denyTokens: ['ro.editor~us.ada'] });
  await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'] });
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
  entityStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('recordTree and recordParents', () => {
  test('[entity-t575] the tree follows @Contains both ways; a class nothing contains reads no parent', async () => {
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
      await recordAcls.set(folders, 'f3', { allowTokens: ['ro.editor~*'] });
      testMatch.same(await ask('acme ada y'), { allowParents: ['do.f1'], denyParents: ['do.f2'] });
    } finally {
      load();
    }
  });

  test('[entity-t579] a caller without tokens reads no parent', async () => {
    testMatch.same(await recordParents.of({ key: 'k', cls: Doc, tokens: [] }), {
      allowParents: [],
      denyParents: [],
    });
  });

  test('[entity-t583] broadcast: an ACL write is published, and a pod that hears it drops its parents', async () => {
    const published: unknown[] = [];
    const heard = await broadcast(published);
    testMatch.like(await ask(), { denyParents: ['do.f2'] });
    await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'] });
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
    await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'] });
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
    await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'] });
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
    await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'] });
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
    await recordAcls.set(folders, 'f3', { allowTokens: ['ro.viewer~us.ada'] });
    await testTool.flush();
    testMatch.like(await recordAcls.of(folders, 'f3'), { allowTokens: ['ro.viewer~us.ada'] });
  });
});
