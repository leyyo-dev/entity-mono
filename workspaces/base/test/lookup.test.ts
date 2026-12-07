import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  entityMeta,
  I18n,
  InLookup,
  Repo,
  repositories,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';

/** The key of a developer error thrown by the call, or `undefined`. */
@Entity('test.lookup.Status', {
  lookup: { color: (d) => (d['isActive'] === true ? '#2e7d32' : '#c62828') },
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
  lookup: { name: (d) => `${String(d['first'])} ${String(d['last'])}` },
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
        @Entity('test.lookup.Twice', { lookup: { icon: () => 'x' } })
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

  test('[entity-t235] a computed name, a name field, or the id', async () => {
    const ada = await people.insert({ id: 'p1', first: 'Ada', last: 'Lovelace' });
    testMatch.same(people.lookup(ada), { id: 'p1', name: 'Ada Lovelace' });
    const tag = await tags.insert({ id: 't1', name: 'Sale' });
    testMatch.same(tags.lookup(tag), { id: 't1', name: 'Sale' });
    const unnamed = await tags.insert({ id: 't2' });
    testMatch.same(tags.lookup(unnamed), { id: 't2', name: 't2' });
  });
});
