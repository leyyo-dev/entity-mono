import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Field, settings } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { Entity, Relation, RelationSettings, Repo, repositories, Unique } from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';

@Entity('test.joined.Account')
class Account {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('number')
  total!: number;
}

@Entity('test.joined.Shop', { mode: 'current' })
class Shop {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  code!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.joined.Visit', { mode: 'current' })
class Visit {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Shop)
  shop!: { id: string };
}

/** What the `afterUpdate` of a shop waits for. */
let hookGate: Promise<void> | undefined;

class ShopRepo extends Repo<Shop> {
  constructor() {
    super(Shop, { collection: 'shops', cache: 'main', ids: 'given' });
  }

  protected override async afterUpdate(): Promise<void> {
    await hookGate;
  }
}

/** Keeps its records in another store, which joins no transaction of the first one. */
class VisitRepo extends Repo<Visit> {
  constructor() {
    super(Visit, { store: 'other', collection: 'visits', ids: 'given' });
  }
}

/** The `after*` hooks the repository heard. */
const heard: string[] = [];

class AccountRepo extends Repo<Account> {
  constructor() {
    super(Account, { collection: 'accounts', cache: 'main', ids: 'given' });
  }

  protected override afterInsert(account: Account): void {
    heard.push(`inserted ${account.id}`);
  }

  protected override async afterUpdate(account: Account): Promise<void> {
    const { id, total } = await this.get(account.id);
    heard.push(`updated ${id} ${String(total)}`);
  }
}

interface DatabaseTransaction {
  isOpen: boolean;
  readonly committed: (() => void)[];
}

const scope = new AsyncLocalStorage<DatabaseTransaction>();

/** The open transaction of the call. */
function openOf(): DatabaseTransaction | undefined {
  const transaction = scope.getStore();
  return transaction?.isOpen === true ? transaction : undefined;
}

/**
 * Stands in for the open transaction of a database a SQL store joins, closed before its commit
 * callbacks run, as `@leyyo/sql` does; nothing is undone here.
 */
async function databaseTransaction(work: () => Promise<void>): Promise<void> {
  const transaction: DatabaseTransaction = { isOpen: true, committed: [] };
  try {
    await scope.run(transaction, work);
  } finally {
    transaction.isOpen = false;
  }
  for (const after of transaction.committed) {
    after();
  }
}

let accounts: AccountRepo;
let shops: ShopRepo;
let visits: VisitRepo;

beforeAll(async () => {
  const store = MemoryRecordStore.create().attach();
  // What `SqlRecordStore` answers inside `transaction(...)` of `@leyyo/sql`.
  Object.defineProperties(store, {
    isInTransaction: { get: () => openOf() !== undefined },
    afterCommit: {
      value: (work: () => void) => {
        const committed = openOf()?.committed;
        if (committed === undefined) {
          work();
        } else {
          committed.push(work);
        }
      },
    },
  });
  await store.connect();
  await MemoryRecordStore.create('other').attach().connect();
  await CacheMemory.create('main').configure({ prefix: 'joined' }).attach().connect();
  accounts = new AccountRepo();
  shops = new ShopRepo();
  visits = new VisitRepo();
});

afterAll(() => {
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
});

describe('a store that joined an open transaction of its database', () => {
  test('[entity-t1155] the after hooks and the cache work of single writes and of repositories.transaction wait for the commit, in order', async () => {
    await databaseTransaction(async () => {
      await accounts.insert({ id: 'a', total: 1 });
      await repositories.transaction(async () => {
        await accounts.update('a', { total: 2 });
        await accounts.insert({ id: 'b', total: 1 });
      });
      await testTool.settle(5);
      assert.deepEqual(heard, []);
    });
    await testTool.settle(5);
    assert.deepEqual(heard.splice(0), ['inserted a', 'updated a 2', 'inserted b']);
  });

  test('[entity-t1156] after a rollback no after hook runs, and what was read inside it is in no cache', async () => {
    await accounts.insert({ id: 'c', total: 1 });
    heard.length = 0;
    const kept = recordStores.get().collection('accounts');
    const before = await kept.get('c');
    const undo = new TypeError('undo');
    const error = await testTool.rejectionOf(
      databaseTransaction(async () => {
        await accounts.update('c', { total: 9 });
        assert.equal((await accounts.get('c')).total, 9);
        throw undo;
      }),
    );
    assert.equal(error, undo);
    // The database undoes the record.
    await kept.upsert('c', before?.value ?? {});
    await testTool.settle(5);
    assert.deepEqual(heard, []);
    assert.equal((await accounts.get('c')).total, 1);
  });
});

describe('the caches around a commit', () => {
  const transactions = [
    ['a transaction of the database', databaseTransaction],
    ['repositories.transaction', (work: () => Promise<void>) => repositories.transaction(work)],
  ] as const;

  /** A shop read once, so the caches hold it. */
  const kept = async (id: string): Promise<void> => {
    await shops.insert({ id, code: id, name: 'old' });
    await shops.findBy('code', id);
    await shops.get(id);
  };

  /** Runs the work and rolls back; the database undoes the shop. */
  const undone = async (
    transaction: (work: () => Promise<void>) => Promise<void>,
    id: string,
    work: () => Promise<void>,
  ): Promise<void> => {
    const stored = recordStores.get().collection('shops');
    const before = await stored.get(id);
    const undo = new TypeError('undo');
    const error = await testTool.rejectionOf(
      transaction(async () => {
        await work();
        throw undo;
      }),
    );
    assert.equal(error, undo);
    await stored.upsert(id, before?.value ?? {});
  };

  test.for(transactions)(
    '[entity-t1157] every cache clear of %s runs before the first after hook, however long it takes',
    async ([name, transaction]) => {
      const ids = [`s${String(name.length)}-1`, `s${String(name.length)}-2`] as const;
      await kept(ids[0]);
      await kept(ids[1]);
      const retire = vi.spyOn(cache.get('main'), 'retire');
      const gate = Promise.withResolvers<undefined>();
      hookGate = gate.promise;
      const done = transaction(async () => {
        await shops.update(ids[0], { name: 'new' });
        await shops.update(ids[1], { name: 'new' });
      });
      await testTool.settle(10);
      const cleared = ids.filter((id) => retire.mock.calls.some(([key]) => key.includes(id)));
      gate.resolve(undefined);
      await done;
      hookGate = undefined;
      retire.mockRestore();
      assert.deepEqual(cleared, ids);
    },
  );

  test.for(transactions)(
    '[entity-t1158] while the clear of %s waits for the cache, this process reads the record and its name from the store',
    async ([name, transaction]) => {
      const id = `s${String(name.length)}-3`;
      settings.$testSet(RelationSettings, { sharedLookupCache: 'main' });
      await kept(id);
      const visit = await visits.insert({ id, shop: { id } });
      await visits.viewOf(visit);
      const gate = Promise.withResolvers<undefined>();
      const conn = cache.get('main');
      const retire = conn.retire.bind(conn);
      const spy = vi.spyOn(conn, 'retire').mockImplementation(async (...given) => {
        await gate.promise;
        await retire(...given);
      });
      const done = transaction(async () => {
        await shops.update(id, { name: 'new' });
      });
      await testTool.settle(5);
      assert.equal((await shops.get(id)).name, 'new');
      assert.equal((await shops.getBy('code', id)).name, 'new');
      assert.match(JSON.stringify(await visits.viewOf(visit)), /"new"/);
      gate.resolve(undefined);
      await done;
      await testTool.settle(5);
      spy.mockRestore();
      assert.equal((await shops.get(id)).name, 'new');
      assert.match(JSON.stringify(await visits.viewOf(visit)), /"new"/);
      settings.$testReset();
    },
  );

  test.for(transactions)(
    '[entity-t1159] findBy and getBy inside %s read the record as it was written there, and keep it in no cache',
    async ([name, transaction]) => {
      const id = `s${String(name.length)}-4`;
      await kept(id);
      await undone(transaction, id, async () => {
        await shops.update(id, { name: 'new' });
        assert.equal((await shops.findBy('code', id))?.name, 'new');
        assert.equal((await shops.getBy('code', id)).name, 'new');
      });
      assert.equal((await shops.getBy('code', id)).name, 'old');
      assert.equal((await shops.get(id)).name, 'old');
    },
  );

  test.for(transactions)(
    '[entity-t1160] a name a repository of another store read inside %s is in no cache after the rollback',
    async ([name, transaction]) => {
      const id = `s${String(name.length)}-5`;
      await kept(id);
      const visit = await visits.insert({ id, shop: { id } });
      await undone(transaction, id, async () => {
        await shops.update(id, { name: 'new' });
        await visits.viewOf(visit);
      });
      assert.match(JSON.stringify(await visits.viewOf(visit)), /"old"/);
    },
  );
});
