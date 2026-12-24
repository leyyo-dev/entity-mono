import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, TypeMismatchError, ValidationError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  FieldNotWritableError,
  jsonPatch,
  JsonPatchMalformedError,
  JsonPatchTargetMissingError,
  JsonPatchTestFailedError,
  JsonPatchTooLargeError,
  Repo,
  repositories,
  RevisionConflictError,
  UnknownFieldError,
  type EntityDocument,
  type RecordWriteHookContext,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { recordStores } from '@leyyo/record';

// JSON Patch (RFC 6902) with JSON Pointers (RFC 6901) on the repositories: `Repo.patch` (entity-37).

@Entity('test.jsonpatch.Bike', { mode: 'current', unknownFields: 'reject' })
class PatchBike {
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
  @Field('string[] | undefined')
  tags?: string[];
}

@Entity('test.jsonpatch.Loose', { mode: 'current' })
class PatchLoose {
  @Field('leyyo.core.PlainText')
  id!: string;
}

/** What `beforeUpdate` saw: the changed fields of each write. */
const updates: string[][] = [];

class BikeRepo extends Repo {
  constructor() {
    super(PatchBike, { collection: 'json_patch_bikes', ids: 'given' });
  }

  protected override beforeUpdate(
    next: EntityDocument,
    _current: EntityDocument,
    ctx: RecordWriteHookContext,
  ): void {
    updates.push([...ctx.fields].sort());
    if (next['name'] === 'Refused') {
      ctx.issues.add('$.name', new TypeMismatchError('$.name', 'string', 'string', 'Refused'));
    }
  }
}

afterEach(() => {
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  updates.length = 0;
});

/** Asserts that `run` throws an error of `cls` whose params hold `params`. */
function fails(
  run: () => unknown,
  cls: abstract new (...args: never[]) => { readonly params?: unknown },
  params: Record<string, unknown> = {},
): void {
  assert.throws(run, (e: unknown) => {
    assert.ok(e instanceof cls, String(e));
    testMatch.like(e.params, params);
    return true;
  });
}

async function setUp(): Promise<BikeRepo> {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1', language: () => 'en', isolation: {} });
  const bikes = new BikeRepo();
  await bikes.insert({
    id: 'k1',
    name: 'Kona',
    note: 'n',
    memo: 'm',
    spec: { frame: { size: 'L' }, gears: [1, 2] },
    tags: ['a', 'b'],
  });
  return bikes;
}

describe('jsonPatch', () => {
  test('[entity-t914] applies the examples of RFC 6902 (appendix A) and the pointers of RFC 6901', () => {
    const cases: readonly (readonly [unknown, unknown, unknown])[] = [
      [{ foo: 'bar' }, [{ op: 'add', path: '/baz', value: 'qux' }], { baz: 'qux', foo: 'bar' }],
      [
        { foo: ['bar', 'baz'] },
        [{ op: 'add', path: '/foo/1', value: 'qux' }],
        { foo: ['bar', 'qux', 'baz'] },
      ],
      [{ baz: 'qux', foo: 'bar' }, [{ op: 'remove', path: '/baz' }], { foo: 'bar' }],
      [{ foo: ['bar', 'qux', 'baz'] }, [{ op: 'remove', path: '/foo/1' }], { foo: ['bar', 'baz'] }],
      [
        { baz: 'qux', foo: 'bar' },
        [{ op: 'replace', path: '/baz', value: 'boo' }],
        { baz: 'boo', foo: 'bar' },
      ],
      [
        { foo: { bar: 'baz', waldo: 'fred' }, qux: { corge: 'grault' } },
        [{ op: 'move', from: '/foo/waldo', path: '/qux/thud' }],
        { foo: { bar: 'baz' }, qux: { corge: 'grault', thud: 'fred' } },
      ],
      [
        { foo: ['all', 'grass', 'cows', 'eat'] },
        [{ op: 'move', from: '/foo/1', path: '/foo/3' }],
        { foo: ['all', 'cows', 'eat', 'grass'] },
      ],
      [
        { baz: 'qux', foo: ['a', 2, 'c'] },
        [
          { op: 'test', path: '/baz', value: 'qux' },
          { op: 'test', path: '/foo/1', value: 2 },
        ],
        { baz: 'qux', foo: ['a', 2, 'c'] },
      ],
      [
        { foo: 'bar' },
        [{ op: 'add', path: '/child', value: { grandchild: {} } }],
        { foo: 'bar', child: { grandchild: {} } },
      ],
      [
        { foo: ['bar'] },
        [{ op: 'add', path: '/foo/-', value: ['abc', 'def'] }],
        {
          foo: ['bar', ['abc', 'def']],
        },
      ],
      [{ foo: null }, [{ op: 'test', path: '/foo', value: null }], { foo: null }],
      [{ '/': 9, '~1': 10 }, [{ op: 'test', path: '/~01', value: 10 }], { '/': 9, '~1': 10 }],
      [
        { 'a/b': 1, 'm~n': 2 },
        [{ op: 'copy', from: '/a~1b', path: '/m~0n' }],
        { 'a/b': 1, 'm~n': 1 },
      ],
      [{ a: 1 }, [{ op: 'replace', path: '', value: { b: 2 } }], { b: 2 }],
    ];
    for (const [target, patch, result] of cases) {
      const before = structuredClone(target);
      testMatch.same(jsonPatch.apply(target, jsonPatch.parse(patch)), result);
      // The target is never changed.
      testMatch.same(target, before);
    }
    testMatch.same(jsonPatch.segmentsOf('/a~1b/c~0d/~01'), ['a/b', 'c~d', '~1']);
    testMatch.same(jsonPatch.segmentsOf(''), []);
    // A new member is an own member, never the prototype.
    const added = jsonPatch.apply({}, [{ op: 'add', path: '/toString', value: 1 }]) as object;
    assert.equal(Object.getPrototypeOf(added), Object.prototype);
    assert.ok(Object.hasOwn(added, 'toString'));
  });

  test('[entity-t915] a malformed document is refused with the place of its first problem', () => {
    const cases: readonly (readonly [unknown, string])[] = [
      [{ op: 'add', path: '/a', value: 1 }, '$'],
      [[1], '$[0]'],
      [[{ op: 'merge', path: '/a' }], '$[0].op'],
      [[{ path: '/a', value: 1 }], '$[0].op'],
      [[{ op: 'add', value: 1 }], '$[0].path'],
      [[{ op: 'add', path: 'a', value: 1 }], '$[0].path'],
      [[{ op: 'add', path: '/a~2', value: 1 }], '$[0].path'],
      [
        [
          { op: 'test', path: '/a', value: 1 },
          { op: 'add', path: '/b' },
        ],
        '$[1].value',
      ],
      [[{ op: 'copy', path: '/a' }], '$[0].from'],
      [[{ op: 'move', from: '/a', path: '/a/b' }], '$[0].from'],
      [[{ op: 'remove', path: '' }], '$[0].path'],
      // Segments that could reach a prototype, anywhere in a pointer.
      [[{ op: 'add', path: '/__proto__/x', value: 1 }], '$[0].path'],
      [[{ op: 'add', path: '/a/constructor/prototype', value: 1 }], '$[0].path'],
      [[{ op: 'copy', from: '/__proto__', path: '/a' }], '$[0].from'],
    ];
    for (const [document, at] of cases) {
      fails(() => jsonPatch.parse(document), JsonPatchMalformedError, { at });
    }
    // Members of other names are ignored (RFC 6902 4); `null` is a value.
    testMatch.same(jsonPatch.parse([{ op: 'add', path: '/a', value: null, extra: 1 }]), [
      { op: 'add', path: '/a', value: null },
    ]);
  });

  test('[entity-t916] a missing location is 422, a failing test 409, and nothing is applied', () => {
    const target = { a: { b: [1, 2] } };
    for (const [patch, path] of [
      [[{ op: 'remove', path: '/x' }], '/x'],
      [[{ op: 'replace', path: '/a/c', value: 1 }], '/a/c'],
      [[{ op: 'add', path: '/x/y', value: 1 }], '/x/y'],
      [[{ op: 'add', path: '/a/b/5', value: 1 }], '/a/b/5'],
      [[{ op: 'add', path: '/a/b/01', value: 1 }], '/a/b/01'],
      [[{ op: 'move', from: '/a/x', path: '/c' }], '/a/x'],
      // An inherited member is no member.
      [[{ op: 'remove', path: '/toString' }], '/toString'],
    ] as const) {
      fails(() => jsonPatch.apply(target, jsonPatch.parse(patch)), JsonPatchTargetMissingError, {
        index: 0,
        path,
      });
    }
    // Every operation or none: the first one is undone with the failure of the second.
    const ops = jsonPatch.parse([
      { op: 'add', path: '/a/b/-', value: 3 },
      { op: 'test', path: '/a/b/0', value: 9 },
    ]);
    fails(() => jsonPatch.apply(target, ops), JsonPatchTestFailedError, {
      index: 1,
      path: '/a/b/0',
    });
    testMatch.same(target, { a: { b: [1, 2] } });
    // A test of a missing member fails as a test.
    fails(
      () => jsonPatch.apply(target, [{ op: 'test', path: '/x', value: 1 }]),
      JsonPatchTestFailedError,
    );
    // A record stays an object.
    fails(
      () => jsonPatch.apply(target, [{ op: 'replace', path: '', value: [1] }]),
      JsonPatchMalformedError,
      { at: '$[0].value' },
    );
  });
});

describe('Repo.patch', () => {
  test('[entity-t917] changes, removes and moves fields; a removed field is cleared by its type; hooks see the changed fields', async () => {
    const bikes = await setUp();
    const patched = await bikes.patch('k1', [
      { op: 'test', path: '/name', value: 'Kona' },
      { op: 'replace', path: '/name', value: 'Kona 2' },
      { op: 'remove', path: '/note' },
      { op: 'remove', path: '/memo' },
      { op: 'add', path: '/spec/frame/color', value: 'red' },
      { op: 'move', from: '/tags/0', path: '/tags/-' },
    ]);
    assert.equal(patched['name'], 'Kona 2');
    // Optional: removed. Nullable only: stored as null.
    assert.equal('note' in patched, false);
    assert.equal(patched['memo'], null);
    testMatch.same(patched['spec'], { frame: { size: 'L', color: 'red' }, gears: [1, 2] });
    testMatch.same(patched['tags'], ['b', 'a']);
    assert.equal(patched._revision, 2);
    testMatch.same(updates, [['memo', 'name', 'note', 'spec', 'tags']]);
    // Operations that change nothing write nothing.
    const same = await bikes.patch('k1', [{ op: 'test', path: '/name', value: 'Kona 2' }]);
    assert.equal(same._revision, 2);
  });

  test('[entity-t918] a required field cannot be removed or set to null; a hook refuses; nothing is written', async () => {
    const bikes = await setUp();
    for (const ops of [
      [{ op: 'remove', path: '/name' }],
      [{ op: 'replace', path: '/name', value: null }],
      [{ op: 'replace', path: '/note', value: null }],
      [{ op: 'replace', path: '/name', value: 'Refused' }],
    ]) {
      const error = await testTool.rejectionOf(bikes.patch('k1', ops));
      assert.ok(error instanceof ValidationError, JSON.stringify(ops));
      testMatch.like(error.items, [{ params: { path: ops[0]?.path.replace('/', '$.') } }]);
    }
    // A nullable field takes a null.
    assert.equal(
      (await bikes.patch('k1', [{ op: 'replace', path: '/memo', value: null }]))['memo'],
      null,
    );
    assert.equal((await bikes.get('k1'))['name'], 'Kona');
  });

  test('[entity-t919] system, isolation and internal fields are refused as a merge patch refuses them', async () => {
    const bikes = await setUp();
    for (const [ops, field] of [
      [[{ op: 'replace', path: '/id', value: 'k9' }], 'id'],
      [[{ op: 'test', path: '/_revision', value: 1 }], '_revision'],
      [[{ op: 'remove', path: '/createdAt' }], 'createdAt'],
      [[{ op: 'copy', from: '/updatedBy', path: '/note' }], 'updatedBy'],
    ] as const) {
      const error = await testTool.rejectionOf(bikes.patch('k1', ops));
      assert.ok(error instanceof FieldNotWritableError, field);
      testMatch.like(error.params, { entity: 'test.jsonpatch.Bike', id: 'k1', fields: [field] });
    }
    // A missing member and a failing test leave the record as it was.
    await assert.rejects(
      bikes.patch('k1', [
        { op: 'replace', path: '/name', value: 'X' },
        { op: 'remove', path: '/nothing' },
      ]),
      JsonPatchTargetMissingError,
    );
    await assert.rejects(
      bikes.patch('k1', [
        { op: 'replace', path: '/name', value: 'X' },
        { op: 'test', path: '/note', value: 'other' },
      ]),
      JsonPatchTestFailedError,
    );
    await assert.rejects(bikes.patch('k1', { op: 'add' }), JsonPatchMalformedError);
    const stored = await bikes.get('k1');
    assert.equal(stored['name'], 'Kona');
    assert.equal(stored._revision, 1);
  });

  test('[entity-t920] Repo.patch holds the revision and the unknown field policy', async () => {
    const bikes = await setUp();
    const loose = repoOf(PatchLoose, { collection: 'json_patch_loose', ids: 'given' });
    const ops = [{ op: 'replace', path: '/name', value: 'X' }];
    await assert.rejects(bikes.patch('k1', ops, { revision: 5 }), RevisionConflictError);
    assert.equal((await bikes.patch('k1', ops, { revision: 1 }))['name'], 'X');
    // `reject`: an added field the entity does not declare is refused.
    const error = await testTool.rejectionOf(
      bikes.patch('k1', [{ op: 'add', path: '/colour', value: 'red' }]),
    );
    assert.ok(error instanceof UnknownFieldError);
    // `preserve` (the default): a removed one is removed, an added one kept.
    await loose.insert({ id: 'l1', extra: 'x', other: 'y' });
    const kept = await loose.patch('l1', [
      { op: 'remove', path: '/extra' },
      { op: 'add', path: '/more', value: 1 },
    ]);
    assert.equal('extra' in kept, false);
    assert.equal(kept['other'], 'y');
    assert.equal(kept['more'], 1);
  });
});

describe('the size of a JSON Patch', () => {
  test('[entity-t1110] copies that double the document are refused before they fill the memory', async () => {
    const doubling = Array.from({ length: 60 }, (_, index) => ({
      op: 'copy',
      from: '',
      path: `/k${String(index)}`,
    }));
    const target = { name: 'Kona' };
    const error = testTool.errorOf(() => jsonPatch.apply(target, jsonPatch.parse(doubling)));
    assert.ok(error instanceof JsonPatchTooLargeError);
    assert.equal(error.params['$status'], 413);
    assert.equal(error.params['maxBytes'], 1024 * 1024);
    testMatch.same(target, { name: 'Kona' });
    const bikes = await setUp();
    await assert.rejects(
      bikes.patch(
        'k1',
        doubling.map((o) => ({ ...o, path: `/spec${o.path}` })),
      ),
      JsonPatchTooLargeError,
    );
  });

  test('[entity-t1111] a copy within the limit is taken, and only copies are counted', () => {
    const text = 'x'.repeat(600_000);
    const once = [{ op: 'copy', from: '/a', path: '/b' }];
    testMatch.same(jsonPatch.apply({ a: text }, jsonPatch.parse(once)), { a: text, b: text });
    const twice = [...once, { op: 'copy', from: '/a', path: '/c' }];
    assert.throws(
      () => jsonPatch.apply({ a: text }, jsonPatch.parse(twice)),
      (e: unknown) => e instanceof JsonPatchTooLargeError && e.params['index'] === 1,
    );
    const moved = [
      { op: 'move', from: '/a', path: '/b' },
      { op: 'move', from: '/b', path: '/c' },
      { op: 'add', path: '/d', value: text },
    ];
    testMatch.same(jsonPatch.apply({ a: text }, jsonPatch.parse(moved)), { c: text, d: text });
  });
});
