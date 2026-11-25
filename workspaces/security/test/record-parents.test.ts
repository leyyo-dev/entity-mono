import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Field } from '@leyyo/core';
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
  recordParents.forget();
});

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
});
