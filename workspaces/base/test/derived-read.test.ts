import { beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, fieldsOf } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { Derived, Entity, entityContext, entityMeta, Filterable, type Repo } from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';

const NOW = new Date('2026-12-11T00:00:00Z');

/** Whole years from a birth date to NOW. */
function yearsSince(value: unknown): number | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const born = new Date(value);
  let years = NOW.getUTCFullYear() - born.getUTCFullYear();
  const hadBirthday =
    NOW.getUTCMonth() > born.getUTCMonth() ||
    (NOW.getUTCMonth() === born.getUTCMonth() && NOW.getUTCDate() >= born.getUTCDate());
  if (!hadBirthday) {
    years -= 1;
  }
  return years;
}

let computed = 0;

@Entity('test.derivedread.Rider', { mode: 'current' })
class Rider {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText')
  birthDate!: string;
  @Field('number | undefined')
  @Derived(
    (d) => {
      computed += 1;
      return yearsSince(d['birthDate']);
    },
    { from: ['birthDate'], when: 'read' },
  )
  age?: number;
}

/** A badge whose derived fields read a field their `from` does not name. */
@Entity('test.derivedread.Badge', { mode: 'current' })
class Badge {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  first!: string;
  @Field('leyyo.core.PlainText')
  last!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Derived((d) => `${String(d['first'])} ${String(d['last'])}`, { from: ['first'] })
  label?: string;
  @Field('leyyo.core.PlainText | undefined')
  @Derived((d) => `${String(d['id'])}:${String(d['last'])}`, { from: ['last'], when: 'read' })
  tag?: string;
}

let riders: Repo;

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ client: () => 'test', user: () => 'test' });
  riders = repoOf(Rider, { collection: 'riders' });
});

describe('the from fields of a derived value', () => {
  test('[entity-t869] a derived value that reads a field its from does not name is a developer error in tests', async () => {
    const badges = repoOf(Badge, { collection: 'badges' });
    // `label` reads `last`, which would never compute it again.
    assert.equal(
      await testTool.rejectionCodeOf(badges.insert({ first: 'Ada', last: 'Lovelace' })),
      'leyyo.entity.derived-undeclared',
    );
    // `tag` reads `id` (never changes) and `last` (named): nothing to report; the read-time value
    // still answers.
    const view = badges.view({ id: 'b1', first: 'Ada', last: 'L' });
    assert.equal(view['tag'], 'b1:L');
  });
});

describe('fields computed on read', () => {
  test('[entity-t832] are answered, never stored, and computed only when the answer holds them', async () => {
    const inserted = await riders.insert({ name: 'Ada', birthDate: '1990-12-12', age: 99 });
    // A value in the write body is ignored: the record has no such field.
    assert.equal(inserted['age'], undefined);
    const stored = await riders.get(inserted['id'] as string);
    assert.equal(stored['age'], undefined);
    // The whole record answers it.
    assert.equal(riders.view(stored)['age'], 35);
    // Asked alone: its source is read but not answered.
    const select = riders.selectOf('age', 'list');
    const page = await riders.list(
      {},
      { limit: 10, offset: 0, ...(select === undefined ? {} : { select }) },
    );
    const [view] = await riders.views(page.items.map((d) => riders.pick(d, select)));
    assert.deepEqual(view, { id: inserted['id'], age: 35 });
    // Not asked: not computed.
    computed = 0;
    const named = riders.selectOf('name', 'list');
    const other = await riders.list(
      {},
      { limit: 10, offset: 0, ...(named === undefined ? {} : { select: named }) },
    );
    const [plain] = await riders.views(other.items.map((d) => riders.pick(d, named)));
    assert.deepEqual(plain, { id: inserted['id'], name: 'Ada' });
    assert.equal(computed, 0);
  });

  test('[entity-t833] a field computed on read cannot be filtered or sorted by', () => {
    @Entity('test.derivedread.Loose', { mode: 'current' })
    class Loose {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      birthDate!: string;
      @Field('number | undefined')
      @Filterable()
      @Derived((d) => yearsSince(d['birthDate']), { from: ['birthDate'], when: 'read' })
      age?: number;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([Loose]);
      }),
      'leyyo.entity.invalid-derived',
    );
  });

  test('[entity-t847] a field computed on read and a rollup are set by the server: read-only in documents, ignored in input', () => {
    const serverSet = (cls: Parameters<typeof fieldsOf>[0], name: string): boolean | undefined =>
      fieldsOf(cls).find((f) => f.name === name)?.serverSet;
    assert.equal(serverSet(Rider, 'age'), true);
    assert.equal(serverSet(Rider, 'birthDate'), false);
  });
});
