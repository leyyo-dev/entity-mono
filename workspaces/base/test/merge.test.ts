import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, TypeMismatchError, ValidationError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  mergePatch,
  Relation,
  repositories,
  RevisionConflictError,
  UnknownFieldError,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { recordStores } from '@leyyo/record';

// JSON Merge Patch (RFC 7396) on the repositories: `Repo.merge` (entity-37).

@Entity('test.merge.Brand', { mode: 'current' })
class MergeBrand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.merge.Bike', { mode: 'current', unknownFields: 'reject' })
class MergeBike {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  note?: string;
  @Field('leyyo.core.PlainText | null')
  memo!: string | null;
  @Field('object | undefined')
  spec?: object;
  @Field('object | undefined')
  @Relation(() => MergeBrand)
  brand?: { id: string };
}

@Entity('test.merge.Loose', { mode: 'current' })
class MergeLoose {
  @Field('leyyo.core.PlainText')
  id!: string;
}

afterEach(() => {
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

async function setUp(): Promise<void> {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1', language: () => 'en', isolation: {} });
}

describe('merge patch', () => {
  test('[entity-t891] mergePatch applies the examples of RFC 7396 (appendix A)', () => {
    const cases: readonly (readonly [unknown, unknown, unknown])[] = [
      [{ a: 'b' }, { a: 'c' }, { a: 'c' }],
      [{ a: 'b' }, { b: 'c' }, { a: 'b', b: 'c' }],
      [{ a: 'b' }, { a: null }, {}],
      [{ a: 'b', b: 'c' }, { a: null }, { b: 'c' }],
      [{ a: ['b'] }, { a: 'c' }, { a: 'c' }],
      [{ a: 'c' }, { a: ['b'] }, { a: ['b'] }],
      [{ a: { b: 'c' } }, { a: { b: 'd', c: null } }, { a: { b: 'd' } }],
      [{ a: [{ b: 'c' }] }, { a: [1] }, { a: [1] }],
      [
        ['a', 'b'],
        ['c', 'd'],
        ['c', 'd'],
      ],
      [{ a: 'b' }, ['c'], ['c']],
      [{ a: 'foo' }, null, null],
      [{ a: 'foo' }, 'bar', 'bar'],
      [{ e: null }, { a: 1 }, { e: null, a: 1 }],
      [[1, 2], { a: 'b', c: null }, { a: 'b' }],
      [{}, { a: { bb: { ccc: null } } }, { a: { bb: {} } }],
    ];
    for (const [target, patch, result] of cases) {
      const before = structuredClone(target);
      testMatch.same(mergePatch.apply(target, patch), result);
      // The target is never changed.
      testMatch.same(target, before);
    }
    // A member named `__proto__` is an own member, never the prototype.
    const polluted = mergePatch.apply({}, JSON.parse('{"__proto__":{"x":1}}')) as object;
    assert.equal(Object.getPrototypeOf(polluted), Object.prototype);
    assert.ok(Object.hasOwn(polluted, '__proto__'));
  });

  test('[entity-t892] Repo.merge clears by the field type, merges objects and replaces a relation whole', async () => {
    await setUp();
    const brands = repoOf(MergeBrand, { collection: 'merge_brands', ids: 'given' });
    const bikes = repoOf(MergeBike, { collection: 'merge_bikes', ids: 'given' });
    await brands.insert({ id: 'b1', name: 'One' });
    await brands.insert({ id: 'b2', name: 'Two' });
    await bikes.insert({
      id: 'k1',
      name: 'Kona',
      note: 'n',
      memo: 'm',
      spec: { frame: { size: 'L', color: 'red' }, gears: [1, 2] },
      brand: { id: 'b1' },
    });
    const merged = await bikes.merge('k1', {
      note: null,
      memo: null,
      spec: { frame: { color: null }, gears: [3] },
      brand: { id: 'b2' },
    });
    assert.equal('note' in merged, false);
    assert.equal(merged['memo'], null);
    testMatch.same(merged['spec'], { frame: { size: 'L' }, gears: [3] });
    // The ref of the other brand, never a mix with the old one.
    testMatch.same(merged['brand'], { id: 'b2' });
    assert.equal(merged._revision, 2);
    // A required field is refused with its path; nothing is written.
    const error = await testTool.rejectionOf(bikes.merge('k1', { name: null }));
    assert.ok(error instanceof ValidationError);
    testMatch.like(error.items, [{ params: { path: '$.name' } }]);
    assert.ok(error.items[0] instanceof TypeMismatchError);
    // A merge that changes nothing writes nothing.
    assert.equal((await bikes.merge('k1', { note: null, memo: null }))._revision, 2);
  });

  test('[entity-t893] Repo.merge holds the revision and the unknown field policy', async () => {
    await setUp();
    const bikes = repoOf(MergeBike, { collection: 'merge_bikes', ids: 'given' });
    const loose = repoOf(MergeLoose, { collection: 'merge_loose', ids: 'given' });
    await bikes.insert({ id: 'k2', name: 'Kona', memo: null });
    await assert.rejects(bikes.merge('k2', { name: 'X' }, { revision: 5 }), RevisionConflictError);
    assert.equal((await bikes.merge('k2', { name: 'X' }, { revision: 1 }))['name'], 'X');
    // `reject`: a cleared field the entity does not declare is refused, as a set one is.
    const error = await testTool.rejectionOf(bikes.merge('k2', { colour: null }));
    assert.ok(error instanceof UnknownFieldError);
    testMatch.like(error.params, { fields: ['colour'] });
    // `preserve` (the default): it is removed.
    await loose.insert({ id: 'l1', extra: 'x', other: 'y' });
    const kept = await loose.merge('l1', { extra: null });
    assert.equal('extra' in kept, false);
    assert.equal(kept['other'], 'y');
  });
});
