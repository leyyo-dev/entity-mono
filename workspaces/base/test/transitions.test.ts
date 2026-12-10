import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { ConflictError, Field, Transitions } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  Repo,
  repositories,
  StateTransitionDeniedError,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';

@Entity('test.transitions.Order', { mode: 'current' })
class TransitionOrder {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Transitions({ draft: ['sent'], sent: ['done', 'draft'], done: [] })
  @Field('string')
  status!: string;
  @Field('leyyo.core.PlainText')
  note?: string;
}

class TransitionOrderRepo extends Repo {
  constructor() {
    super(TransitionOrder, { collection: 'transition_orders' });
  }
}

afterEach(() => {
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('transitions', () => {
  test('[entity-t813] an update moves a field only along its @Transitions, from the stored state', async () => {
    await MemoryRecordStore.create().attach().connect();
    entityContext.use({ user: () => 'u1', language: () => 'en', isolation: {} });
    const orders = new TransitionOrderRepo();
    const order = await orders.insert({ status: 'draft' });
    const id = String(order['id']);
    assert.equal((await orders.update(id, { status: 'sent' }))['status'], 'sent');
    // The same state, or another field only: no move.
    assert.equal((await orders.update(id, { status: 'sent', note: 'n' }))['note'], 'n');
    assert.equal((await orders.update(id, { status: 'done' }))['status'], 'done');
    const error = await testTool.rejectionOf(orders.update(id, { status: 'draft' }));
    assert.ok(error instanceof StateTransitionDeniedError);
    testMatch.like(error.params, {
      entity: 'test.transitions.Order',
      field: 'status',
      from: 'done',
      to: 'draft',
    });
    assert.ok(error instanceof ConflictError);
    // Clearing a stored state is no transition.
    await assert.rejects(orders.update(id, {}, { unset: ['status'] }), StateTransitionDeniedError);
    assert.equal((await orders.get(id))['status'], 'done');
  });
});
