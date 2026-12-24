import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Derived,
  Entity,
  entityContext,
  entityMeta,
  I18n,
  InLookup,
  Repo,
  repositories,
  Rollup,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';

/** The key of a developer error thrown by the call, or `undefined`. */
@Entity('test.lookup.Status', {
  lookup: {
    color: { from: ['isActive'], compute: (d) => (d['isActive'] === true ? '#2e7d32' : '#c62828') },
  },
})
class Status {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('unknown')
  @I18n()
  @InLookup('name')
  title!: unknown;
  @Field('leyyo.core.PlainText | undefined')
  @InLookup('icon')
  icon?: string;
  @Field('boolean')
  isActive!: boolean;
}

@Entity('test.lookup.Person', {
  lookup: {
    name: { from: ['first', 'last'], compute: (d) => `${String(d['first'])} ${String(d['last'])}` },
  },
})
class Person {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  first!: string;
  @Field('leyyo.core.PlainText')
  last!: string;
}

@Entity('test.lookup.Tag')
class Tag {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

class StatusRepo extends Repo {
  constructor() {
    super(Status, { collection: 'statuses', ids: 'given' });
  }
}

class PersonRepo extends Repo {
  constructor() {
    super(Person, { collection: 'people', ids: 'given' });
  }
}

class TagRepo extends Repo {
  constructor() {
    super(Tag, { collection: 'tags', ids: 'given' });
  }
}

let statuses: StatusRepo;
let people: PersonRepo;
let tags: TagRepo;

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ language: () => 'tr' });
  statuses = new StatusRepo();
  people = new PersonRepo();
  tags = new TagRepo();
});

afterAll(() => {
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('lookup spec', () => {
  test('[entity-t232] takes keys from fields and functions; name falls back to the name field', () => {
    testMatch.same(entityMeta.of(Status).lookup.fields, { name: 'title', icon: 'icon' });
    testMatch.same(Object.keys(entityMeta.of(Status).lookup.computed), ['color']);
    testMatch.same(entityMeta.of(Tag).lookup.fields, { name: 'name' });
    testMatch.same(entityMeta.of(Person).lookup.fields, {});
  });

  test('[entity-t652] an entity is on DisplayLookup when a display key has a source, else on BaseLookup', () => {
    // An icon field and a color function.
    assert.equal(entityMeta.of(Status).lookup.isDisplay, true);
    // Only a name, computed or from the name field.
    assert.equal(entityMeta.of(Person).lookup.isDisplay, false);
    assert.equal(entityMeta.of(Tag).lookup.isDisplay, false);
  });

  test('[entity-t233] refuses a key given twice, an unknown key and a field that is not a text', () => {
    assert.equal(
      testTool.codeOf(() => {
        @Entity('test.lookup.Twice', { lookup: { icon: { from: ['icon'], compute: () => 'x' } } })
        class Twice {
          @Field('leyyo.core.PlainText')
          @InLookup('icon')
          icon!: string;
        }
        return entityMeta.of(Twice);
      }),
      'leyyo.entity.invalid-lookup',
    );
    assert.equal(
      testTool.codeOf(() => InLookup('badge' as 'icon')),
      'leyyo.entity.invalid-lookup',
    );
    @Entity('test.lookup.NotText')
    class NotText {
      @Field('leyyo.core.Integer')
      @InLookup('color')
      color!: number;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([NotText]);
      }),
      'leyyo.entity.invalid-lookup-field',
    );
  });
});

describe('lookups', () => {
  test('[entity-t874] a lookup reads only stored fields of the record: no @Rollup, no @Derived of when read, no unknown field', () => {
    const refused = (make: () => unknown, field: string): void => {
      const error = testTool.errorOf(make) as { code?: string; params?: Record<string, unknown> };
      assert.equal(error.code, 'leyyo.entity.invalid-lookup', field);
      assert.equal(error.params?.['field'], field);
    };
    @Entity('test.lookup.Counted')
    class Counted {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText | undefined')
      shelf?: string;
    }
    refused(() => {
      @Entity('test.lookup.Shelf')
      class Shelf {
        @Field('leyyo.core.PlainText')
        id!: string;
        @Field('leyyo.core.PlainText | undefined')
        @Rollup(() => Counted, { via: 'shelf', fn: 'count' })
        @InLookup('name')
        books?: string;
      }
      return entityMeta.of(Shelf);
    }, 'books');
    refused(() => {
      @Entity('test.lookup.Aged')
      class Aged {
        @Field('leyyo.core.PlainText')
        id!: string;
        @Field('leyyo.core.PlainText')
        born!: string;
        @Field('leyyo.core.PlainText | undefined')
        @Derived((d) => String(d['born']), { from: ['born'], when: 'read' })
        @InLookup('name')
        age?: string;
      }
      return entityMeta.of(Aged);
    }, 'age');
    refused(() => {
      @Entity('test.lookup.Ghost', {
        lookup: { name: { from: ['nickname'], compute: () => 'x' } },
      })
      class Ghost {
        @Field('leyyo.core.PlainText')
        id!: string;
      }
      return entityMeta.of(Ghost);
    }, 'nickname');
    refused(() => {
      @Entity('test.lookup.ShelfName', {
        lookup: { name: { from: ['title', 'books'], compute: () => 'x' } },
      })
      class ShelfName {
        @Field('leyyo.core.PlainText')
        id!: string;
        @Field('leyyo.core.PlainText')
        title!: string;
        @Field('number | undefined')
        @Rollup(() => Counted, { via: 'shelf', fn: 'count' })
        books?: number;
      }
      return entityMeta.of(ShelfName);
    }, 'books');
    // A stored derived value changes only when its record is written: it may be in the lookup.
    @Entity('test.lookup.Slugged')
    class Slugged {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      title!: string;
      @Field('leyyo.core.PlainText | undefined')
      @Derived((d) => String(d['title']).toLowerCase(), { from: ['title'], when: 'always' })
      @InLookup('name')
      slug?: string;
    }
    assert.equal(entityMeta.of(Slugged).lookup.fields.name, 'slug');
  });

  test('[entity-t875] a computed lookup key names the fields it reads', () => {
    for (const lookup of [
      { name: () => 'x' },
      { name: { compute: () => 'x' } },
      { name: { from: [], compute: () => 'x' } },
      { name: { from: ['first'] } },
    ]) {
      assert.equal(
        testTool.codeOf(() => {
          @Entity('test.lookup.Shape', { lookup: lookup as never })
          class Shape {
            @Field('leyyo.core.PlainText')
            first!: string;
          }
          return entityMeta.of(Shape);
        }),
        'leyyo.entity.invalid-lookup',
        JSON.stringify(Object.keys(lookup.name)),
      );
    }
  });

  test('[entity-t234] fills the fixed keys; texts in the caller language; empty keys are left out', async () => {
    const active = await statuses.insert({
      id: 'on',
      title: { tr: 'Açık', en: 'On' },
      icon: 'check',
      isActive: true,
    });
    const passive = await statuses.insert({
      id: 'off',
      title: { tr: 'Kapalı', en: 'Off' },
      isActive: false,
    });
    testMatch.same(statuses.lookup(active), {
      id: 'on',
      name: 'Açık',
      icon: 'check',
      color: '#2e7d32',
    });
    testMatch.same(statuses.lookup(passive), { id: 'off', name: 'Kapalı', color: '#c62828' });
  });

  test('[entity-t873] lookups take only the lookup fields of the stored records, past the record cache, in the order of the ids', async () => {
    await people.insert({ id: 'p7', first: 'Grace', last: 'Hopper' });
    await people.insert({ id: 'p8', first: 'Alan', last: 'Turing' });
    const found = vi.spyOn(
      Repo.prototype as unknown as {
        _readFound(records: unknown, select: readonly string[] | undefined): Promise<unknown[]>;
      },
      '_readFound',
    );
    const whole = vi.spyOn(
      Repo.prototype as unknown as { _getMany(ids: unknown): Promise<unknown[]> },
      '_getMany',
    );
    try {
      testMatch.same(await people.lookups(['p8', 'gone', 'p7']), [
        { id: 'p8', name: 'Alan Turing' },
        { id: 'p7', name: 'Grace Hopper' },
      ]);
      assert.equal(whole.mock.calls.length, 0);
      testMatch.same(
        found.mock.calls.map((c) => c[1]),
        [['id', 'first', 'last']],
      );
    } finally {
      found.mockRestore();
      whole.mockRestore();
    }
  });

  test('[entity-t235] a computed name, a name field, or the id', async () => {
    const ada = await people.insert({ id: 'p1', first: 'Ada', last: 'Lovelace' });
    testMatch.same(people.lookup(ada), { id: 'p1', name: 'Ada Lovelace' });
    const tag = await tags.insert({ id: 't1', name: 'Sale' });
    testMatch.same(tags.lookup(tag), { id: 't1', name: 'Sale' });
    const unnamed = await tags.insert({ id: 't2' });
    testMatch.same(tags.lookup(unnamed), { id: 't2', name: 't2' });
  });
});
