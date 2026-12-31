import { randomBytes } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { asl, config, Field, ForbiddenError, logger, settings } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache, CacheUnavailableError } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import {
  Encrypted,
  RecordNotFoundError,
  RevisionConflictError,
  UniqueConflictError,
  Entity,
  entities,
  EntityCacheSettings,
  entityContext,
  Exchange,
  Filterable,
  lookupSources,
  Relation,
  RelationNotFoundError,
  repositories,
  RollupIsolationDeniedError,
  RollupIsolationMissingError,
  Unique,
  type EntityDocument,
  type RollupRequest,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { dataProtection, keyRing, ProtectedPayloadInvalidError } from '@leyyo/protect';
import { recordStores, type StoreCollection } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';

// One record nobody can read, one lost clear of the cache or one remote never spoils what the
// others of a shared read, a list or a job get.

/** An upgrade that some stored records break. */
const upgrades = {
  2: (d: EntityDocument): void => {
    d['label'] = (d['title'] as string).toUpperCase();
    delete d['title'];
  },
};

@Entity('test.shared.Order', { mode: 'current' })
class ShopOrder {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Unique()
  @Field('leyyo.core.PlainText')
  code!: string;
}

@Entity('test.sharedbilling.Order', { mode: 'current' })
class BillingOrder {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Unique()
  @Field('leyyo.core.PlainText')
  code!: string;
}

@Entity('test.shared.Shape', { mode: 'current', schema: 2, upgrades })
class Shape {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  label?: string;
}

@Entity('test.shared.StrictShape', { mode: 'current', schema: 2, upgrades })
class StrictShape {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  label?: string;
}

@Entity('test.shared.Brand', { mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.shared.Lost', { mode: 'current' })
class Lost {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.shared.Late', { mode: 'current' })
class Late {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.shared.Patient', { mode: 'current' })
class Patient {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Encrypted()
  iban?: string;
  @Field('object | undefined')
  @Exchange()
  fee?: unknown;
}

@Entity('test.shared.Secret', { mode: 'current' })
class Secret {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.shared.Note', { mode: 'current' })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object | undefined')
  @Relation(() => Secret)
  secret?: unknown;
}

@Entity('test.shared.Sale', { isolation: ['tenant'], mode: 'current' })
class Sale {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Filterable()
  @Relation(() => Brand)
  brand!: unknown;
  @Field('number')
  @Filterable()
  total!: number;
}

let store: MemoryRecordStore;
let tenant: string | undefined = 't1';
let user = 'ada';
let currencies = ['usd'];

const ofCaller = <R>(name: string, work: () => Promise<R>): Promise<R> => {
  user = name;
  return asl.$test({ kind: 'http' }, work);
};

/** The one stored document of a collection with the id, for a change past the repository. */
const change = async (
  collection: string,
  id: string,
  edit: (value: EntityDocument) => EntityDocument,
): Promise<void> => {
  const col: StoreCollection = store.collection(collection);
  const [record] = await col.find({
    where: [{ path: 'id', op: 'eq', values: [id] }],
    isConsistent: true,
  });
  assert.ok(record !== undefined);
  await col.upsert(record.key, edit(structuredClone(record.value)));
};

beforeAll(async () => {
  entities.hook({ lifecycle: {} });
  config.load({
    sources: [testTool.source({ PROTECT_MASTER_KEYS: randomBytes(32).toString('base64') })],
  });
  dataProtection.attachMemory();
  await keyRing.refresh();
  store = MemoryRecordStore.create().attach();
  await store.connect();
  await CacheMemory.create('main').configure({ prefix: 'shared' }).attach().connect();
  entityContext.use({
    user: () => user,
    language: () => 'en',
    isolation: { tenant: () => tenant },
    exchange: {
      currencies,
      rates: () => Promise.resolve({ usd: 1, eur: 2 }),
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  settings.$testReset();
  tenant = 't1';
  user = 'ada';
});

afterAll(async () => {
  entities.$testReset();
  await store.close();
  cache.$testReset();
  recordStores.$testReset();
  repositories.$testReset();
  lookupSources.$testReset();
  entityContext.$testReset();
  dataProtection.$testReset();
  config.$testReset();
});

describe('a read shared by several callers', () => {
  test('[entity-t1130] gives each caller a copy of its own', async () => {
    const brands = repoOf(Brand, { collection: 'brands', cache: 'main', ids: 'given' });
    await brands.insert({ id: 'b1', name: 'Acme' });
    const [one, two] = await Promise.all([brands.get('b1'), brands.get('b1')]);
    one['name'] = 'changed by its caller';
    assert.equal(two['name'], 'Acme');
  });

  test('[entity-t1136] a record that cannot be read fails its own reader only; getMany leaves it out and logs it', async () => {
    const patients = repoOf(Patient, { collection: 'patients', ids: 'given' });
    await patients.insert({ id: 'good', name: 'Ada', iban: 'TR-A' });
    await patients.insert({ id: 'bad', name: 'Bob', iban: 'TR-B' });
    await change('patients', 'bad', (v) => ({ ...v, iban: 'never encrypted' }));
    const [good, bad] = await Promise.allSettled([patients.get('good'), patients.get('bad')]);
    assert.equal(good.status === 'fulfilled' ? good.value['iban'] : undefined, 'TR-A');
    assert.ok(bad.status === 'rejected' && bad.reason instanceof ProtectedPayloadInvalidError);
    const lines = logger.$testCapture();
    testMatch.same(
      (await patients.getMany(['good', 'bad', 'none'])).map((d) => d?.['name']),
      ['Ada', undefined, undefined],
    );
    const told = lines.filter((l) => l.message.startsWith('stored records cannot be read'));
    testMatch.like(
      told.map((l) => l.fields),
      [{ entity: 'test.shared.Patient', ids: ['bad'] }],
    );
  });

  test('[entity-t1137] an upgrade that throws leaves its record out of a list and stops no upgrade job', async () => {
    const shapes = repoOf(Shape, { collection: 'shapes', ids: 'given' });
    for (const id of ['s1', 's2', 's3']) {
      await shapes.insert({ id, label: id });
      await change('shapes', id, (v) => {
        const old = { ...v, ...(id === 's1' ? {} : { title: id }) };
        Reflect.deleteProperty(old, 'label');
        Reflect.deleteProperty(old, '_schema');
        return old;
      });
    }
    const lines = logger.$testCapture();
    for (const select of [undefined, ['label']]) {
      const page = await shapes.list({}, select === undefined ? {} : { select });
      testMatch.same(page.items.map((d) => d['id']).sort(), ['s2', 's3']);
    }
    const told = lines.filter((l) => l.message.startsWith('stored records cannot be read'));
    testMatch.like(
      told.map((l) => l.fields),
      [{ ids: ['s1'] }, { ids: ['s1'] }],
    );
    await assert.rejects(shapes.get('s1'), TypeError);
    assert.equal(await shapes.upgradeStored(), 2);
    assert.equal((await shapes.get('s3'))['label'], 'S3');
  });

  test('[entity-t1150] a record that cannot be read ends updateMany before its first write, and a getMany that left it out does not make it missing for the rest of the call', async () => {
    const shapes = repoOf(StrictShape, { collection: 'shapes_strict', ids: 'given' });
    for (const id of ['u1', 'u2']) {
      await shapes.insert({ id, label: id });
    }
    await change('shapes_strict', 'u2', (v) => ({ ...v, _schema: 1 }));
    await assert.rejects(
      shapes.updateMany(
        { where: [{ name: 'id', op: 'in', values: ['u1', 'u2'] }] },
        { label: 'changed' },
      ),
      TypeError,
    );
    assert.equal((await shapes.get('u1'))['label'], 'u1');
    await ofCaller('ada', async () => {
      testMatch.same(
        (await shapes.getMany(['u1', 'u2'])).map((d) => d?.['id']),
        ['u1', undefined],
      );
      await assert.rejects(shapes.get('u2'), TypeError);
      await assert.rejects(shapes.find('u2'), TypeError);
    });
  });

  test('[entity-t1138] a field that cannot be opened stops no job that fills other fields; it stays as stored', async () => {
    const patients = repositories.of(Patient);
    await patients.insert({
      id: 'p1',
      name: 'Cem',
      iban: 'TR-C',
      fee: { amount: 5, currency: { id: 'usd' } },
    });
    await patients.insert({
      id: 'p2',
      name: 'Dan',
      iban: 'TR-D',
      fee: { amount: 6, currency: { id: 'usd' } },
    });
    await change('patients', 'p1', (v) => ({ ...v, iban: 'never encrypted' }));
    currencies.push('eur');
    try {
      assert.equal(await patients.fillExchange(), 2);
    } finally {
      currencies = ['usd'];
    }
    const [p1] = await store.collection('patients').find({
      where: [{ path: 'id', op: 'eq', values: ['p1'] }],
      isConsistent: true,
    });
    testMatch.like(p1?.value, { iban: 'never encrypted', fee: { values: { usd: 5, eur: 10 } } });
  });
});

describe('the cache of the records', () => {
  test('[entity-t1131] is not read for a record whose clear it refused, neither by id nor by a unique value', async () => {
    const orders = repoOf(ShopOrder, { collection: 'shop_orders', cache: 'main', ids: 'given' });
    await orders.insert({ id: 'o1', code: 'A' });
    await orders.get('o1');
    assert.equal((await orders.findBy('code', 'A'))?.['id'], 'o1');
    settings.$testSet(EntityCacheSettings, { replayIntervalMs: 60_000 });
    const conn = cache.get('main');
    vi.spyOn(conn, 'retire').mockRejectedValue(new CacheUnavailableError());
    vi.spyOn(conn, 'purge').mockRejectedValue(new CacheUnavailableError());
    await orders.update('o1', { code: 'B' });
    assert.equal((await orders.get('o1'))['code'], 'B');
    assert.equal(await orders.findBy('code', 'A'), undefined);
    assert.equal((await orders.findBy('code', 'B'))?.['id'], 'o1');
  });

  test('[entity-t1132] keeps two entities whose FQNs end alike apart', async () => {
    const shop = repositories.of(ShopOrder);
    const billing = repoOf(BillingOrder, {
      collection: 'billing_orders',
      cache: 'main',
      ids: 'given',
    });
    await shop.insert({ id: 'x1', code: 'SHOP' });
    await shop.get('x1');
    await shop.findBy('code', 'SHOP');
    assert.equal(await billing.find('x1'), undefined);
    assert.equal(await billing.findBy('code', 'SHOP'), undefined);
  });
});

describe('a remote whose answers depend on the caller', () => {
  test('[entity-t1139] isCallerBound: asked for each caller, never cached, a hidden record neither shown nor named by a write', async () => {
    const owner: Record<string, string> = { d1: 'ada', d2: 'ada' };
    const calls: string[] = [];
    lookupSources.remote(
      Secret,
      {
        lookupsOf: ({ ids }) => {
          calls.push(`${user}:${ids.join()}`);
          return Promise.resolve({
            items: ids.filter((id) => owner[id] === user).map((id) => ({ id, name: `of ${id}` })),
          });
        },
        refsOf: ({ ids }) =>
          Promise.resolve({ items: ids.filter((id) => id in owner).map((id) => ({ id })) }),
      },
      { isCallerBound: true },
    );
    const notes = repoOf(Note, { collection: 'secret_notes', ids: 'given' });
    const [n1, n2] = await ofCaller('ada', async () => [
      await notes.insert({ id: 'n1', secret: { id: 'd1' } }),
      await notes.insert({ id: 'n2', secret: { id: 'd2' } }),
    ]);
    const shown = (by: string, note: EntityDocument): Promise<unknown> =>
      ofCaller(by, async () => (await notes.viewOf(note))['secret']);
    testMatch.same(await shown('ada', n1), { id: 'd1', name: 'of d1' });
    testMatch.same(await shown('bob', n1), { id: 'd1', name: '?d1' });
    testMatch.same(await shown('bob', n2), { id: 'd2', name: '?d2' });
    testMatch.same(await shown('ada', n2), { id: 'd2', name: 'of d2' });
    assert.ok(calls.includes('bob:d1') && calls.includes('bob:d2'));
    await assert.rejects(
      ofCaller('bob', () => notes.insert({ id: 'n3', secret: { id: 'd1' } })),
      RelationNotFoundError,
    );
  });
});

describe('a write that lost to another one', () => {
  /** Runs work as another call: a memo of its own. */
  const elsewhere = <R>(work: () => Promise<R>): Promise<R> => ofCaller('bob', work);

  test('[entity-t1277] forgets the record in the call: read again and tried again, the write lands', async () => {
    const brands = repoOf(Lost, { collection: 'brands_lost', ids: 'given' });
    const other = { name: 'Other' };
    const writes: Record<string, (revision: number) => Promise<unknown>> = {
      update: (revision) => brands.update('update', { name: 'Mine' }, { revision }),
      replace: (revision) => brands.replace('replace', { name: 'Mine' }, { revision }),
      merge: (revision) => brands.merge('merge', { name: 'Mine' }, { revision }),
      setInternal: (revision) => brands.setInternal('setInternal', '_seal', 1, { revision }),
      trash: (revision) => brands.trash('trash', { revision }),
      remove: (revision) => brands.remove('remove', { revision }),
    };
    for (const [id, write] of Object.entries(writes)) {
      await brands.insert({ id, name: 'First' });
      await ofCaller('ada', async () => {
        const read = await brands.get(id);
        await elsewhere(() => brands.update(id, other));
        // The call keeps what it read until its own write fails.
        assert.equal((await brands.get(id))['name'], 'First', id);
        await assert.rejects(write(read._revision ?? 0), RevisionConflictError, id);
        const again = await brands.get(id);
        assert.equal(again['name'], 'Other', id);
        await write(again._revision ?? 0);
      });
    }
  });

  test('[entity-t1278] forgets a record that is gone, and the "not found" of an id that is taken', async () => {
    const brands = repositories.of(Lost);
    for (const id of ['gone-update', 'gone-trash', 'gone-remove']) {
      await brands.insert({ id, name: 'First' });
      await ofCaller('ada', async () => {
        await brands.get(id);
        await elsewhere(() => brands.remove(id));
        const write =
          id === 'gone-update'
            ? brands.update(id, { name: 'Mine' })
            : id === 'gone-trash'
              ? brands.trash(id)
              : brands.remove(id);
        await assert.rejects(write, RecordNotFoundError, id);
        assert.equal(await brands.find(id), undefined, id);
      });
    }
    await ofCaller('ada', async () => {
      assert.equal(await brands.find('taken'), undefined);
      await elsewhere(() => brands.insert({ id: 'taken', name: 'Other' }));
      await assert.rejects(brands.insert({ id: 'taken', name: 'Mine' }), UniqueConflictError);
      assert.equal((await brands.find('taken'))?.['name'], 'Other');
    });
  });

  test('[entity-t1279] a conflict that names the current revision retires the older copy in the shared cache', async () => {
    const brands = repoOf(Late, { collection: 'brands_late', cache: 'main', ids: 'given' });
    await brands.insert({ id: 'late', name: 'First' });
    await ofCaller('ada', async () => {
      const read = await brands.get('late');
      // A write of another pod whose clear of the cache did not come yet.
      await change('brands_late', 'late', (v) => ({ ...v, name: 'Other', _revision: 2 }));
      assert.equal((await elsewhere(() => brands.get('late')))['name'], 'First');
      await assert.rejects(
        brands.update('late', { name: 'Mine' }, { revision: read._revision ?? 0 }),
        RevisionConflictError,
      );
      const again = await brands.get('late');
      assert.equal(again['name'], 'Other');
      await brands.update('late', { name: 'Mine' }, { revision: again._revision ?? 0 });
    });
    assert.equal((await brands.get('late'))['name'], 'Mine');
  });
});

describe('a rollup another service asks for', () => {
  test('[entity-t1140] names every isolation of the entity, and the one of a call that has one', async () => {
    const sales = repoOf(Sale, { collection: 'sales' });
    const brand = { id: 'b1' };
    await sales.insert({ brand, total: 100 });
    tenant = 't2';
    await sales.insert({ brand, total: 900 });
    tenant = undefined;
    const ask = async (isolation: Record<string, string>): Promise<unknown> =>
      (
        await sales.rollupsFor({
          isolation,
          via: 'brand',
          fn: 'sum',
          name: 'total',
          ids: ['b1'],
        } satisfies RollupRequest)
      ).get('b1');
    assert.equal(await ask({ tenant: 't1' }), 100);
    // An isolation only the owner has is left out, as before.
    assert.equal(await ask({ tenant: 't2', region: 'eu' }), 900);
    for (const wrong of [{}, { tenat: 't1' }, { tenant: '' }] as Record<string, string>[]) {
      await assert.rejects(ask(wrong), RollupIsolationMissingError);
    }
    tenant = 't1';
    assert.equal(await ask({ tenant: 't1' }), 100);
    const denied = await testTool.rejectionOf(ask({ tenant: 't2' }));
    assert.ok(denied instanceof RollupIsolationDeniedError && denied instanceof ForbiddenError);
  });
});
