import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import type { BaseError, FieldIssues } from '@leyyo/core';
import {
  defineNamespace,
  DeveloperError,
  ErrorDef,
  Field,
  UnprocessableContentError,
  ValidationError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { uuidTool } from '@leyyo/util-uuid';
import {
  Entity,
  entityContext,
  Repo,
  repositories,
  type EntityDocument,
  type RecordWriteHookContext,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { openStores, useStoreRun, SETUP_TIMEOUT_MS } from './stores.ts';

const FQN = defineNamespace('test.issues');

/** A coupon code that the coupon service does not know. */
@ErrorDef(FQN, { message: 'The coupon {{code}} is not valid' })
class InvalidCouponError extends UnprocessableContentError {}

/** A quantity above what is in stock. */
@ErrorDef(FQN, { message: 'Only {{stock}} left' })
class OutOfStockError extends UnprocessableContentError {}

@Entity('test.issues.Basket', { mode: 'current' })
class Basket {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  couponCode?: string;
  @Field('number | undefined')
  qty?: number;
  @Field('leyyo.core.PlainText | undefined')
  note?: string;
}

const STOCK = 5;
const seen: { doc: EntityDocument; wrong: boolean }[] = [];

class BasketRepo extends Repo {
  constructor() {
    super(Basket, { collection: 'baskets' });
  }

  // A check that needs a fetch (here: a list), reported per field instead of thrown.
  protected override beforeInsert(doc: EntityDocument, ctx: RecordWriteHookContext): void {
    seen.push({ doc: { ...doc }, wrong: ctx.issues.has('$.qty') });
    this._check(doc, ctx.issues);
  }

  protected override beforeUpdate(
    next: EntityDocument,
    _current: EntityDocument,
    ctx: RecordWriteHookContext,
  ): void {
    this._check(next, ctx.issues);
  }

  private _check(doc: EntityDocument, issues: FieldIssues): void {
    const coupon = doc['couponCode'];
    if (typeof coupon === 'string' && coupon !== 'WELCOME') {
      issues.add('$.couponCode', new InvalidCouponError({ code: coupon }));
    }
    if (!issues.has('qty') && typeof doc['qty'] === 'number' && doc['qty'] > STOCK) {
      issues.add('qty', new OutOfStockError({ stock: STOCK }));
    }
  }
}

let closeStores: () => Promise<void>;
let baskets: BasketRepo;

/** The path and the error name of every item of a 422, sorted by path. */
const itemsOf = (e: unknown): { path: unknown; name: string }[] => {
  assert.ok(e instanceof ValidationError);
  return e.leaves
    .map((i) => ({ path: i.params['path'], name: i.name }))
    .sort((a, b) => String(a.path).localeCompare(String(b.path)));
};

useStoreRun();

beforeAll(async () => {
  closeStores = await openStores(['baskets', 'leyyo_broker_outbox'], 'issues');
  entityContext.use({ user: () => 'u1' });
  baskets = new BasketRepo();
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  await closeStores();
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('field errors of the before hooks', () => {
  test('[entity-t611] beforeInsert reports field errors that join the input pipeline in one 422; nothing is written', async () => {
    seen.length = 0;
    const error = await testTool.rejectionOf(
      baskets.insert({ id: undefined, couponCode: 'NOPE', qty: 'many' }),
    );
    testMatch.same(itemsOf(error), [
      { path: '$.couponCode', name: 'InvalidCouponError' },
      { path: '$.qty', name: 'TypeMismatchError' },
    ]);
    assert.equal((error as ValidationError).params['$status'], 422);
    // The hook ran without the wrong value, and knew the field was wrong.
    assert.equal(seen.length, 1);
    assert.equal('qty' in (seen[0]?.doc ?? {}), false);
    assert.equal(seen[0]?.wrong, true);
    // The public body is the one of the input pipeline's 422: one item per field, with its path.
    const body = (error as BaseError).toPublicJSON();
    assert.ok(JSON.stringify(body).includes('"path":"$.couponCode"'));
    assert.equal((await baskets.list()).items.length, 0);
  });

  test('[entity-t612] beforeUpdate reports field errors; the record stays as it was', async () => {
    const basket = await baskets.insert({ couponCode: 'WELCOME', qty: 2 });
    const error = await testTool.rejectionOf(
      baskets.update(basket['id'] as string, { couponCode: 'BAD', qty: 9 }),
    );
    testMatch.same(itemsOf(error), [
      { path: '$.couponCode', name: 'InvalidCouponError' },
      { path: '$.qty', name: 'OutOfStockError' },
    ]);
    testMatch.like((error as ValidationError).leaves[1]?.params, { stock: STOCK, path: '$.qty' });
    testMatch.like(await baskets.get(basket['id'] as string), {
      couponCode: 'WELCOME',
      qty: 2,
      _revision: 1,
    });
    const passed = await baskets.update(basket['id'] as string, { qty: 3 });
    assert.equal(passed['qty'], 3);
  });

  test('[entity-t613] a field path must start at the record', async () => {
    class BadPathRepo extends Repo {
      constructor() {
        super(Basket, { collection: 'baskets', name: 'bad-path-basket' });
      }
      protected override beforeInsert(_doc: EntityDocument, ctx: RecordWriteHookContext): void {
        ctx.issues.add('$couponCode', new InvalidCouponError({ code: 'x' }));
      }
    }
    repositories.$testReset();
    const error = await testTool.rejectionOf(new BadPathRepo().insert({ note: 'x' }));
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.core.issues.invalid-path');
    repositories.$testReset();
    baskets = new BasketRepo();
  });
});

describe('ids', () => {
  test('[entity-t614] a new uuid id is a UUID version 7 that sorts after the ids made before it; version 4 ids are still read', async () => {
    const first = await baskets.insert({ note: 'a' });
    const second = await baskets.insert({ note: 'b' });
    assert.equal(uuidTool.versionOf(first['id']), 7);
    assert.ok(String(first['id']) < String(second['id']));
    // A record of an earlier version keeps its version 4 id.
    const old = uuidTool.v4();
    const key = (baskets as unknown as { _docKey(iso: string[], id: string): string })._docKey(
      [],
      old,
    );
    await recordStores.get().collection('baskets').insert(key, {
      id: old,
      note: 'old',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      _revision: 1,
    });
    testMatch.like(await baskets.get(old), { id: old, note: 'old' });
  });
});
