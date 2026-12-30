import { afterAll, afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, hub, settings, testResets } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { MemoryHub } from '@leyyo/common-testing';
import {
  Entity,
  EntityView,
  entityViews,
  EntityViewSettings,
  InList,
  repositories,
  Sortable,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';

const ORDER = 'test.views.Order';

@EntityView('card', {
  fields: ['number', 'total'],
  orderBy: [{ name: 'number', direction: 'desc' }],
})
@EntityView('short', { fields: ['number'] })
@Entity(ORDER, { mode: 'current' })
class Order {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InList()
  @Sortable()
  number!: string;
  @Field('leyyo.core.PlainText')
  status!: string;
  @Field('number')
  total!: number;
}

// The resets after each test drop the repositories too, so each test makes its own.
beforeEach(async () => {
  await MemoryRecordStore.create().attach().connect();
  repoOf(Order, { collection: 'orders' });
});

afterEach(async () => {
  await testResets.$testRun();
});

afterAll(() => {
  recordStores.$testReset();
  repositories.$testReset();
});

describe('views of an entity', () => {
  test('[entity-t766] a view is checked when its class is defined: its name, its fields, one per name', () => {
    assert.throws(
      () => {
        @EntityView('card', { fields: ['number', 'colour'] })
        @Entity('test.views.Bad1')
        class Bad1 {
          @Field('leyyo.core.PlainText')
          number!: string;
        }
        return Bad1;
      },
      testMatch.error({ code: 'leyyo.entity.view.unknown-field', params: { fields: ['colour'] } }),
    );
    assert.throws(
      () => {
        @EntityView('Card', { fields: ['number'] })
        @Entity('test.views.Bad2')
        class Bad2 {
          @Field('leyyo.core.PlainText')
          number!: string;
        }
        return Bad2;
      },
      testMatch.error({ code: 'leyyo.entity.view.invalid-name' }),
    );
    assert.throws(
      () => {
        @EntityView('card', { fields: ['number'] })
        @EntityView('card', { fields: ['createdAt'] })
        @Entity('test.views.Bad3')
        class Bad3 {
          @Field('leyyo.core.PlainText')
          number!: string;
        }
        return Bad3;
      },
      testMatch.error({ code: 'leyyo.entity.view.repeated' }),
    );
  });

  test('[entity-t767] the settings override the class and the hub overrides both; a null drops the hub one', () => {
    testMatch.same(entityViews.find(ORDER, 'card'), {
      fields: ['number', 'total'],
      orderBy: [{ name: 'number', direction: 'desc' }],
    });
    settings.$testSet(EntityViewSettings, {
      views: { [ORDER]: { card: { fields: ['status'] }, wide: { fields: ['number', 'status'] } } },
    });
    testMatch.same(entityViews.find(ORDER, 'card'), { fields: ['status'] });
    entityViews.applyChange({ entity: ORDER, views: { card: { fields: ['total'] } } });
    testMatch.same(entityViews.find(ORDER, 'card'), { fields: ['total'] });
    testMatch.same([...entityViews.of(ORDER).keys()].sort(), ['card', 'short', 'wide']);
    entityViews.applyChange({ entity: ORDER, views: { card: null } });
    testMatch.same(entityViews.find(ORDER, 'card'), { fields: ['status'] });
    assert.equal(entityViews.find(ORDER, 'none'), undefined);
  });

  test('[entity-t768] a view the entity cannot list is skipped, and the last good one of its name stays', () => {
    entityViews.applyAll({ views: { [ORDER]: { card: { fields: ['status'] } } } });
    // An unknown field, a sort by a field without @Sortable, a wrong shape.
    entityViews.applyChange({ entity: ORDER, views: { card: { fields: ['colour'] } } });
    entityViews.applyChange({
      entity: ORDER,
      views: { card: { fields: ['total'], orderBy: [{ name: 'total', direction: 'asc' }] } },
    });
    entityViews.applyChange({ entity: ORDER, views: { card: { fields: 'total' } } });
    testMatch.same(entityViews.find(ORDER, 'card'), { fields: ['status'] });
    entityViews.applyAll({ views: { [ORDER]: { card: { fields: ['colour'] } } } });
    testMatch.same(entityViews.find(ORDER, 'card'), { fields: ['status'] });
  });

  test('[entity-t769] the views of the classes are declared to the hub as they are written', () => {
    testMatch.same(entityViews.declared()[ORDER], {
      card: { fields: ['number', 'total'], orderBy: [{ name: 'number', direction: 'desc' }] },
      short: { fields: ['number'] },
    });
  });

  test('[entity-t972] the entities of the service go up in entity.declared, with the views', async () => {
    const transport = MemoryHub.create();
    hub.use(transport.transport());
    await hub.start();
    try {
      const declared = transport.sent.find((e) => e.channel === 'entity.declared')?.data;
      testMatch.like(declared, {
        entities: [ORDER],
        views: { [ORDER]: { short: { fields: ['number'] } } },
      });
    } finally {
      await hub.stop();
      hub.$testReset();
    }
  });
});
