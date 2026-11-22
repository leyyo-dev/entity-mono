import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryEntityStore } from '@leyyo/entity/testing';
import {
  Entity,
  entityContext,
  entityMeta,
  I18n,
  InPair,
  Repo,
  repositories,
  entityStores,
} from '@leyyo/entity';

/** The key of a developer error thrown by the call, or `undefined`. */
@Entity('test.pair.Status', {
  pair: { color: (d) => (d['isActive'] === true ? '#2e7d32' : '#c62828') },
})
class Status {
  @Field('leyyo.core.PlainText') id!: string;
  @Field('unknown') @I18n() @InPair('name') title!: unknown;
  @Field('leyyo.core.PlainText | undefined') @InPair('icon') icon?: string;
  @Field('boolean') isActive!: boolean;
}

@Entity('test.pair.Person', { pair: { name: (d) => `${String(d['first'])} ${String(d['last'])}` } })
class Person {
  @Field('leyyo.core.PlainText') id!: string;
  @Field('leyyo.core.PlainText') first!: string;
  @Field('leyyo.core.PlainText') last!: string;
}

@Entity('test.pair.Tag')
class Tag {
  @Field('leyyo.core.PlainText') id!: string;
  @Field('leyyo.core.PlainText') name!: string;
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
  await MemoryEntityStore.create().attach().connect();
  entityContext.use({ language: () => 'tr' });
  statuses = new StatusRepo();
  people = new PersonRepo();
  tags = new TagRepo();
});

afterAll(() => {
  entityStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('pair spec', () => {
  test('[entity-t232] takes keys from fields and functions; name falls back to the name field', () => {
    testMatch.same(entityMeta.of(Status).pair.fields, { name: 'title', icon: 'icon' });
    testMatch.same(Object.keys(entityMeta.of(Status).pair.computed), ['color']);
    testMatch.same(entityMeta.of(Tag).pair.fields, { name: 'name' });
    testMatch.same(entityMeta.of(Person).pair.fields, {});
  });

  test('[entity-t233] refuses a key given twice, an unknown key and a field that is not a text', () => {
    assert.equal(
      testTool.codeOf(() => {
        @Entity('test.pair.Twice', { pair: { icon: () => 'x' } })
        class Twice {
          @Field('leyyo.core.PlainText') @InPair('icon') icon!: string;
        }
        return entityMeta.of(Twice);
      }),
      'leyyo.entity.invalid-pair',
    );
    assert.equal(
      testTool.codeOf(() => InPair('badge' as 'icon')),
      'leyyo.entity.invalid-pair',
    );
    @Entity('test.pair.NotText')
    class NotText {
      @Field('leyyo.core.Integer') @InPair('color') color!: number;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([NotText]);
      }),
      'leyyo.entity.invalid-pair-field',
    );
  });
});

describe('pairs', () => {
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
    testMatch.same(statuses.pair(active), {
      id: 'on',
      name: 'Açık',
      icon: 'check',
      color: '#2e7d32',
    });
    testMatch.same(statuses.pair(passive), { id: 'off', name: 'Kapalı', color: '#c62828' });
  });

  test('[entity-t235] a computed name, a name field, or the id', async () => {
    const ada = await people.insert({ id: 'p1', first: 'Ada', last: 'Lovelace' });
    testMatch.same(people.pair(ada), { id: 'p1', name: 'Ada Lovelace' });
    const tag = await tags.insert({ id: 't1', name: 'Sale' });
    testMatch.same(tags.pair(tag), { id: 't1', name: 'Sale' });
    const unnamed = await tags.insert({ id: 't2' });
    testMatch.same(tags.pair(unnamed), { id: 't2', name: 't2' });
  });
});
