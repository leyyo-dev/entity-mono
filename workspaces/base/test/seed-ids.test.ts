import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { uuidTool } from '@leyyo/util-uuid';
import {
  Entity,
  entityContext,
  repositories,
  ReservedIdError,
  UnknownFieldError,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { recordStores } from '@leyyo/record';

// The ids a seed of `@leyyo/migrate` gives (util-195): the seed scope is read by its shape from
// `globalThis`, so these tests stand in for it as `@leyyo/migrate` sets it.

const KEY = Symbol.for('@leyyo/migrate/seed-scope');
const SYSTEM_USER = uuidTool.reserved(1);

@Entity('test.seed.User', { mode: 'current' })
class SeedUser {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.seed.Account', { mode: 'current' })
class SeedAccount {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.seed.Counted', { mode: 'current' })
class SeedCounted {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('leyyo.core.PlainText')
  name!: string;
}

/** Runs `work` as a seed step: the scope is active only until it ends. */
async function inSeed<R>(work: () => Promise<R>): Promise<R> {
  Reflect.set(globalThis, KEY, { isActive: true });
  try {
    return await work();
  } finally {
    Reflect.set(globalThis, KEY, { isActive: false });
  }
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, KEY);
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('seed ids', () => {
  test('[entity-t894] a seed gives the id of a uuid entity, a reserved one included; outside it none', async () => {
    await MemoryRecordStore.create().attach().connect();
    entityContext.use({ user: () => 'u1', language: () => 'en', isolation: {} });
    const users = repoOf(SeedUser, { collection: 'seed_users' });
    const fixed = '0190a8e2-7c1d-7a2b-8c3d-4e5f60718293';
    const system = await inSeed(() => users.insert({ id: SYSTEM_USER, name: 'System' }));
    assert.equal(system['id'], SYSTEM_USER);
    assert.equal((await inSeed(() => users.insert({ id: fixed, name: 'Fixed' })))['id'], fixed);
    // Reading a reserved record is fine.
    assert.equal((await users.get(SYSTEM_USER))['name'], 'System');
    // Not a UUID: the seed is wrong.
    assert.equal(
      await testTool.rejectionCodeOf(inSeed(() => users.insert({ id: 'admin', name: 'A' }))),
      'leyyo.entity.seed-id-not-uuid',
    );
    // Outside a seed: a reserved id is refused, another given id is no field of a uuid entity.
    const reserved = await testTool.rejectionOf(
      users.insert({ id: uuidTool.reserved(2), name: 'X' }),
    );
    assert.ok(reserved instanceof ReservedIdError);
    testMatch.like(reserved.params, { entity: 'test.seed.User', id: uuidTool.reserved(2) });
    await assert.rejects(users.insert({ id: fixed, name: 'X' }), UnknownFieldError);
    // Without the scope (no @leyyo/migrate) it is the same.
    Reflect.deleteProperty(globalThis, KEY);
    await assert.rejects(users.insert({ id: uuidTool.reserved(3), name: 'X' }), ReservedIdError);
  });

  test('[entity-t895] given ids take a reserved UUID only in a seed; a counter takes none there', async () => {
    await MemoryRecordStore.create().attach().connect();
    entityContext.use({ user: () => 'u1', language: () => 'en', isolation: {} });
    const given = repoOf(SeedAccount, { collection: 'seed_given', ids: 'given' });
    const counted = repoOf(SeedCounted, { collection: 'seed_counted', ids: 'counter' });
    await assert.rejects(given.insert({ id: SYSTEM_USER, name: 'X' }), ReservedIdError);
    await assert.rejects(given.upsert(SYSTEM_USER, { name: 'X' }), ReservedIdError);
    assert.equal((await given.insert({ id: 'u7', name: 'Plain' }))['id'], 'u7');
    assert.equal(
      (await inSeed(() => given.insert({ id: SYSTEM_USER, name: 'System' })))['id'],
      SYSTEM_USER,
    );
    await assert.rejects(
      inSeed(() => counted.insert({ id: 5, name: 'X' })),
      UnknownFieldError,
    );
  });
});
