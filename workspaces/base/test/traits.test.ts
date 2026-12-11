import { beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, Field } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  Entity,
  entityContext,
  entityMeta,
  Relation,
  type EntityOptions,
  type Repo,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';

@Entity('test.traits.Account')
class Account {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.traits.Entry', { traits: ['immutable'] })
class Entry {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('number')
  amount!: number;
  @Field('object')
  @Relation(() => Account, { mode: 'historical', onDelete: 'keep' })
  account!: { id: string };
}

@Entity('test.traits.Folder')
class Folder {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object | undefined')
  @Relation(() => Folder, { role: 'parent' })
  parent?: { id: string };
}

let entries: Repo;
let accounts: Repo;

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ client: () => 'test', user: () => 'test' });
  accounts = repoOf(Account, { collection: 'accounts' });
  entries = repoOf(Entry, { collection: 'entries' });
});

describe('traits', () => {
  test('[entity-t837] entityMeta lists the written traits and the derived ones; a plain entity has none', () => {
    assert.deepEqual(entityMeta.of(Entry).traits, ['immutable']);
    assert.equal(entityMeta.of(Entry).isImmutable, true);
    assert.equal(entityMeta.of(Entry).hasSoftDelete, false);
    assert.deepEqual(entityMeta.of(Folder).traits, ['tree']);
    assert.deepEqual(entityMeta.of(Account).traits, []);
  });

  test('[entity-t838] an immutable record is inserted and read, never changed or deleted', async () => {
    const account = await accounts.insert({ name: 'cash' });
    const entry = await entries.insert({ amount: 10, account: { id: account['id'] as string } });
    const id = entry['id'] as string;
    assert.equal((await entries.get(id))['amount'], 10);
    for (const write of [
      () => entries.update(id, { amount: 11 }),
      () => entries.replace(id, { amount: 11 }),
      () => entries.trash(id),
      () => entries.remove(id),
    ]) {
      const error = await testTool.rejectionOf(write());
      assert.ok(error instanceof DeveloperError);
      assert.equal(error.code, 'leyyo.entity.immutable');
    }
    assert.equal((await entries.get(id))['amount'], 10);
  });

  test('[entity-t839] traits holds only immutable, once, without a trash', () => {
    const wrongs: EntityOptions[] = [
      { traits: ['tree' as 'immutable'] },
      { traits: ['immutable', 'immutable'] },
      { traits: ['immutable'], softDelete: true },
    ];
    for (const options of wrongs) {
      assert.equal(
        testTool.codeOf(() => {
          @Entity('test.traits.Wrong', options)
          class Wrong {
            @Field('leyyo.core.PlainText')
            id!: string;
          }
          return Wrong;
        }),
        'leyyo.entity.invalid-traits',
      );
    }
  });

  test('[entity-t840] a relation of an immutable entity is historical and kept', () => {
    @Entity('test.traits.Line', { traits: ['immutable'] })
    class Line {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object')
      @Relation(() => Account, { role: 'parent' })
      account!: { id: string };
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([Line, Account]);
      }),
      'leyyo.entity.invalid-traits',
    );
  });
});
