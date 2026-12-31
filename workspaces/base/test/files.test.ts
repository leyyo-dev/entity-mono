import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Readable } from 'node:stream';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { fileHooks, type FileLookup } from '@leyyo/file';
import { FileHookMemory } from '@leyyo/file/testing';
import { drainOutbox } from '@leyyo/entity/testing';
import {
  Entity,
  entityContext,
  EntityRepoHost,
  EntityWorker,
  FileRelation,
  Repo,
  repositories,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { applySchema, openStores, useStoreRun, SETUP_TIMEOUT_MS } from './stores.ts';
import { EntityOutbox } from '@leyyo/entity/outbox';
import type { Outbox } from '@leyyo/outbox';

/** A bike of the shop: a cover photo, a gallery, and a manual with the caption of its use here. */
@Entity('test.files.Bike', { isolation: ['tenant'] })
class Bike {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('object | undefined')
  @FileRelation()
  cover?: unknown;
  @Field('object[] | undefined')
  @FileRelation({ isMany: true })
  gallery?: unknown;
  @Field('object | undefined')
  @FileRelation({ isWrapped: true })
  manual?: unknown;
}

class BikeRepo extends Repo {
  constructor() {
    super(Bike, { collection: 'bikes' });
  }
}

let bikes: BikeRepo;
let hook: FileHookMemory;
let relay: Outbox;
let close: () => Promise<void> = () => Promise.resolve();

/** The upload of a file, as a chunked upload with a file hook does it: a `newly` file. */
const upload = (name: string, text: string): Promise<FileLookup> =>
  hook.save(Readable.from([Buffer.from(text)]), { name, mimeType: 'text/plain' });

/** The owner the hook knows a bike by. */
const ownerOf = (id: string): { urn: string; id: string } => ({ urn: 'test.files.Bike:t1', id });

useStoreRun();

beforeAll(async () => {
  close = await openStores(['bikes', 'leyyo_broker_outbox'], 'files');
  entityContext.use({ user: () => 'u-1', isolation: { tenant: () => 't1' } });
  hook = FileHookMemory.create().attach();
  bikes = new BikeRepo();
  await applySchema();
  // Without a broker: the worker of this process takes the events of the outbox.
  relay = EntityOutbox.create('relay-1')
    .configure({ handlers: [new EntityWorker({ purgesTrash: false })] })
    .attach();
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  await close();
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  fileHooks.$testReset();
}, 120_000);

describe('files through the memory hook', () => {
  test('[entity-t624] an upload gives a newly file; a record that keeps it claims it after the write', async () => {
    const cover = await upload('cover.txt', 'cover');
    testMatch.like(await hook.info(cover.id), { state: 'newly', owners: [] });
    // The front end sends the lookup the upload gave; only its id is stored.
    const bike = await bikes.insert({ name: 'VX', cover });
    const id = String(bike['id']);
    testMatch.same(bike['cover'], { id: cover.id });
    // Claimed through the outbox, after the write: newly until the relay ran.
    testMatch.like(await hook.info(cover.id), { state: 'newly' });
    await drainOutbox(relay);
    testMatch.like(await hook.info(cover.id), { state: 'claimed', owners: [ownerOf(id)] });
    await bikes.remove(id);
    await drainOutbox(relay);
  });

  test('[entity-t625] a replaced file is released, the new one claimed; one claim and one release per write', async () => {
    const [first, second, page1, page2] = await Promise.all([
      upload('a.txt', 'a'),
      upload('b.txt', 'b'),
      upload('p1.txt', 'p1'),
      upload('p2.txt', 'p2'),
    ]);
    const bike = await bikes.insert({ name: 'VX', cover: first, gallery: [page1, page2] });
    const id = String(bike['id']);
    await drainOutbox(relay);
    const before = hook.calls.length;
    const checked = (): readonly string[] =>
      hook.calls
        .slice(before)
        .filter((c) => c.op === 'lookups')
        .flatMap((c) => c.files);
    await bikes.replace(id, { name: 'VX', cover: second, gallery: [page2] });
    await drainOutbox(relay);
    testMatch.same(
      hook.calls
        .slice(before)
        // The write checks the file it gains first (`lookups` of the file hook); the outbox claims and releases.
        .filter((c) => c.op !== 'lookups')
        .map((c) => [c.op, [...c.files].sort()]),
      [
        ['release', [first.id, page1.id].sort()],
        ['claim', [second.id]],
      ],
    );
    // Only the file the write gained was checked, in one call.
    testMatch.same(checked(), [second.id]);
    // The memory hook deletes a file no record keeps any more.
    assert.equal(await hook.exists(first.id), false);
    testMatch.like(await hook.info(second.id), { state: 'claimed', owners: [ownerOf(id)] });
    await bikes.remove(id);
    await drainOutbox(relay);
  });

  test('[entity-t626] reads give the lookups of the files; a deleted record releases them all; a trashed one keeps them', async () => {
    const [cover, manual] = await Promise.all([
      upload('cover.txt', 'cover'),
      upload('manual.txt', 'manual'),
    ]);
    const bike = await bikes.insert({
      name: 'VX',
      cover: { id: cover.id },
      manual: { lookup: manual, custom: { caption: 'Service manual' } },
    });
    const id = String(bike['id']);
    await drainOutbox(relay);
    const view = await bikes.viewOf(await bikes.get(id));
    testMatch.like(view, {
      cover: { id: cover.id, name: 'cover.txt', mimeType: 'text/plain', sizeBytes: 5 },
      manual: {
        lookup: { id: manual.id, name: 'manual.txt' },
        custom: { caption: 'Service manual' },
      },
    });
    // A record marked deleted keeps its files until it is removed for good.
    await bikes.trash(id);
    await drainOutbox(relay);
    assert.equal(await hook.exists(cover.id), true);
    await bikes.remove(id);
    await drainOutbox(relay);
    testMatch.like(hook.calls.at(-1), { op: 'release', files: [], owner: ownerOf(id) });
    assert.equal(await hook.exists(cover.id), false);
    assert.equal(await hook.exists(manual.id), false);
  });

  test('[entity-t627] a file the hook lacks fails the write; an entity with file fields needs its hook at the start', async () => {
    await assert.rejects(bikes.insert({ name: 'VX', cover: { id: 'never-uploaded' } }), {
      name: 'RelationNotFoundError',
    });
    fileHooks.$testReset();
    try {
      assert.equal(
        testTool.codeOf(() => {
          new EntityRepoHost().check();
        }),
        'leyyo.entity.file-hook-missing',
      );
    } finally {
      fileHooks.$leyyo.add(hook);
    }
  });
});
