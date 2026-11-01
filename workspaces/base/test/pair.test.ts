import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeveloperError, Field } from '@leyyo/core';
import { documents } from '@leyyo/document';
import { MemoryDocumentStore } from '@leyyo/document/testing';
import { Entity, entityContext, entityMeta, I18n, InPair, Repo, repositories } from '@leyyo/entity';

/** The key of a developer error thrown by the call, or `undefined`. */
function codeOf(call: () => unknown): string | undefined {
  try {
    call();
  } catch (e) {
    return e instanceof DeveloperError ? e.code : undefined;
  }
  return undefined;
}

@Entity('test.pair.Status', {
  pair: { color: (d) => (d['isActive'] === true ? '#2e7d32' : '#c62828') },
})
class Status {
  @Field('text') id!: string;
  @Field('unknown') @I18n() @InPair('name') title!: unknown;
  @Field('text | undefined') @InPair('icon') icon?: string;
  @Field('boolean') isActive!: boolean;
}

@Entity('test.pair.Person', { pair: { name: (d) => `${String(d['first'])} ${String(d['last'])}` } })
class Person {
  @Field('text') id!: string;
  @Field('text') first!: string;
  @Field('text') last!: string;
}

@Entity('test.pair.Tag')
class Tag {
  @Field('text') id!: string;
  @Field('text') name!: string;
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
  await MemoryDocumentStore.create().attach().connect();
  entityContext.use({ language: () => 'tr' });
  statuses = new StatusRepo();
  people = new PersonRepo();
  tags = new TagRepo();
});

afterAll(() => {
  documents.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[4.1] pair spec', () => {
  it('[4.1.1] takes keys from fields and functions; name falls back to the name field', () => {
    expect(entityMeta.of(Status).pair.fields).toEqual({ name: 'title', icon: 'icon' });
    expect(Object.keys(entityMeta.of(Status).pair.computed)).toEqual(['color']);
    expect(entityMeta.of(Tag).pair.fields).toEqual({ name: 'name' });
    expect(entityMeta.of(Person).pair.fields).toEqual({});
  });

  it('[4.1.2] refuses a key given twice, an unknown key and a field that is not a text', () => {
    expect(
      codeOf(() => {
        @Entity('test.pair.Twice', { pair: { icon: () => 'x' } })
        class Twice {
          @Field('text') @InPair('icon') icon!: string;
        }
        return entityMeta.of(Twice);
      }),
    ).toBe('leyyo.entity.invalid-pair');
    expect(codeOf(() => InPair('badge' as 'icon'))).toBe('leyyo.entity.invalid-pair');
    @Entity('test.pair.NotText')
    class NotText {
      @Field('integer') @InPair('color') color!: number;
    }
    expect(
      codeOf(() => {
        entityMeta.verify([NotText]);
      }),
    ).toBe('leyyo.entity.invalid-pair-field');
  });
});

describe('[4.2] pairs', () => {
  it('[4.2.1] fills the fixed keys; texts in the caller language; empty keys are left out', async () => {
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
    expect(statuses.pair(active)).toEqual({
      id: 'on',
      name: 'Açık',
      icon: 'check',
      color: '#2e7d32',
    });
    expect(statuses.pair(passive)).toEqual({ id: 'off', name: 'Kapalı', color: '#c62828' });
  });

  it('[4.2.2] a computed name, a name field, or the id', async () => {
    const ada = await people.insert({ id: 'p1', first: 'Ada', last: 'Lovelace' });
    expect(people.pair(ada)).toEqual({ id: 'p1', name: 'Ada Lovelace' });
    const tag = await tags.insert({ id: 't1', name: 'Sale' });
    expect(tags.pair(tag)).toEqual({ id: 't1', name: 'Sale' });
    const unnamed = await tags.insert({ id: 't2' });
    expect(tags.pair(unnamed)).toEqual({ id: 't2', name: 't2' });
  });
});
