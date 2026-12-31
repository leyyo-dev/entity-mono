import { afterAll, afterEach, beforeAll, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { createHash, randomBytes } from 'node:crypto';
import {
  backgroundWork,
  config,
  Field,
  isolateBackgroundWorkHost,
  logger,
  nodeBackgroundWorkHost,
  permissionCheck,
  settings,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import {
  Encrypted,
  Entity,
  entities,
  entityContext,
  entityMeta,
  EntityRepoHost,
  EntityWorker,
  Filterable,
  FilterFieldError,
  Repo,
  repositories,
  RevisionSettings,
  Unique,
  WorkerStoppedError,
  type BulkProgress,
  type EntityDocument,
  type EntityEventData,
} from '@leyyo/entity';
import type { FilterRequest } from '@leyyo/entity-types';
import { recordStores, StoreAbortedError, StoreCollection } from '@leyyo/record';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  dataProtection,
  keyRing,
  ProtectedPayloadInvalidError,
  ProtectSettings,
} from '@leyyo/protect';
import { MemoryKeyStore } from '@leyyo/protect/testing';

interface Iban {
  readonly country: string;
  readonly number: string;
}

@Entity('test.encrypted.Customer', { isolation: ['tenant'] })
class Customer {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  name!: string;
  @Field('leyyo.core.PlainText')
  @Encrypted()
  iban!: string;
  @Field('object | undefined')
  @Encrypted()
  card?: Iban;
}

/** An isolation whose name and value together pass the 256 characters of a purpose. */
const LONG_ISOLATION = 'organizationUnitOfTheAccountHolderOfTheCustomerGroup';

let tenant = 't1';
let unit = 'u1';
let store: MemoryRecordStore;
let customers: Repo;
let memory: CacheMemory;

/** The stored document of a record of the tenant, as the database holds it. */
const raw = (id: string, owner = tenant): Record<string, unknown> | undefined =>
  [...store.docs('customers').values()].find(
    (d) => d.value['id'] === id && (d.value['tenant'] as { id: string } | undefined)?.id === owner,
  )?.value;

beforeAll(async () => {
  // A reader of the lifecycle events, as an application attaches one: without it no write
  // leaves one (prd.11).
  entities.hook({ lifecycle: {} });
  config.load({
    sources: [testTool.source({ PROTECT_MASTER_KEYS: randomBytes(32).toString('base64') })],
  });
  dataProtection.attachMemory();
  await keyRing.refresh();
  store = MemoryRecordStore.create().attach();
  await store.connect();
  memory = CacheMemory.create('main').configure({ prefix: 'encrypted' }).attach();
  await memory.connect();
  entityContext.use({
    user: () => 'u1',
    isolation: { tenant: () => tenant, [LONG_ISOLATION]: () => unit },
  });
  customers = repoOf(Customer, { collection: 'customers', cache: 'main' });
});

afterEach(() => {
  tenant = 't1';
});

afterAll(async () => {
  entities.$testReset();
  await store.close();
  cache.$testReset();
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  dataProtection.$testReset();
  config.$testReset();
});

describe('encrypted fields', () => {
  test('[entity-t134] the store holds payloads, reads give the clear values', async () => {
    const card = { country: 'TR', number: '4111' };
    const written = await customers.insert({
      name: 'Ada',
      iban: 'TR330006100519786457841326',
      card,
    });
    assert.equal(written['iban'], 'TR330006100519786457841326', 'insert answers the clear value');
    const id = String(written['id']);
    const stored = raw(id);
    assert.equal(stored?.['name'], 'Ada');
    assert.equal(typeof stored['iban'], 'string');
    assert.match(String(stored['iban']), /^[A-Za-z0-9_-]+$/);
    assert.equal(JSON.stringify(stored).includes('TR3300061'), false);
    assert.equal(JSON.stringify(stored).includes('4111'), false);
    const read = await customers.get(id);
    assert.equal(read['iban'], 'TR330006100519786457841326');
    assert.deepEqual(read['card'], card);
    const listed = await customers.list({});
    assert.equal(listed.items.find((r) => r['id'] === id)?.['iban'], 'TR330006100519786457841326');
  });

  test('[entity-t135] an update of another field keeps the value; the cache never holds it in clear', async () => {
    const id = String(
      (await customers.insert({ name: 'Bob', iban: 'DE89370400440532013000' }))['id'],
    );
    const before = raw(id)?.['iban'];
    const updated = await customers.update(id, { name: 'Bobby' });
    assert.equal(updated['iban'], 'DE89370400440532013000');
    assert.notEqual(raw(id)?.['iban'], before, 'written again with a new nonce');
    await customers.get(id);
    await customers.get(id);
    const cached = JSON.stringify([...memory.native.entries.values()]);
    assert.equal(cached.includes('Bobby'), true, 'the record is cached');
    assert.equal(cached.includes('DE8937040044'), false);
    await customers.update(id, { iban: 'DE02120300000000202051' });
    assert.equal((await customers.get(id))['iban'], 'DE02120300000000202051');
  });

  test("[entity-t136] a tenant's payload moved to another tenant's record cannot be read", async () => {
    const id = String((await customers.insert({ name: 'Cem', iban: 'TR1' }))['id']);
    const payload = raw(id)?.['iban'];
    tenant = 't2';
    const other = String((await customers.insert({ name: 'Eve', iban: 'TR2' }))['id']);
    const record = [...store.docs('customers').entries()].find(([, d]) => d.value['id'] === other);
    assert.ok(record !== undefined);
    record[1].value['iban'] = payload;
    await customers.clearCache();
    const error = await testTool.rejectionOf(customers.get(other));
    assert.ok(error instanceof ProtectedPayloadInvalidError);
  });

  test('[entity-t137] an encrypted field that is also filterable, unique or in a ref is a developer error', () => {
    @Entity('test.encrypted.Wrong')
    class Wrong {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      @Encrypted()
      @Filterable()
      @Unique()
      secret!: string;
    }
    const error = testTool.errorOf(() => {
      entityMeta.verify([Wrong]);
    });
    assert.equal((error as { code?: string }).code, 'leyyo.entity.encrypted-field');
    assert.deepEqual((error as { params: Record<string, unknown> }).params['clashes'], [
      '@Filterable',
      '@Unique',
    ]);
  });

  test('[entity-t589] an encrypted field that is the lookup source by its name is a developer error; the search document leaves encrypted fields out', async () => {
    @Entity('test.encrypted.SecretName')
    class SecretName {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      @Encrypted()
      name!: string;
    }
    const error = testTool.errorOf(() => {
      entityMeta.verify([SecretName]);
    });
    assert.equal((error as { code?: string }).code, 'leyyo.entity.encrypted-field');
    assert.deepEqual((error as { params: Record<string, unknown> }).params['clashes'], [
      '@InLookup',
    ]);
    const customer = await customers.insert({ name: 'Cem', iban: 'TR1' });
    const doc = await customers.searchDocument(customer);
    assert.equal('iban' in doc.data, false);
    assert.equal(doc.data['name'], 'Cem');
  });

  test('[entity-t138] an entity with encrypted fields without data protection is a developer error at start', async () => {
    @Entity('test.encrypted.Unprotected')
    class Unprotected {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      @Encrypted()
      secret!: string;
    }
    const repo = repoOf(Unprotected, { collection: 'unprotected' });
    const keys = new MemoryKeyStore();
    dataProtection.$testReset();
    try {
      assert.equal(
        testTool.codeOf(() => {
          new EntityRepoHost().check();
        }),
        'leyyo.entity.encrypted-without-protection',
      );
      assert.equal(
        await testTool.rejectionCodeOf(repo.insert({ secret: 'x' })),
        'leyyo.entity.encrypted-without-protection',
      );
    } finally {
      dataProtection.attach('main', keys);
      await keyRing.refresh();
    }
  });

  test('[entity-t139] a payload is bound to its field and tenant; the cache keeps it (site card encrypted-fields)', async () => {
    // leyyo-sample-start: entity#11
    @Entity('velo.purchasing.Supplier', { isolation: ['tenant'] })
    class Supplier {
      @Field('leyyo.core.PlainText')
      name!: string;
      @Field('leyyo.core.PlainText')
      @Encrypted()
      iban!: string;
    }
    // leyyo-sample-end
    const suppliers = repoOf(Supplier, { collection: 'suppliers', cache: 'main' });
    const iban = 'TR469999900000000000001001';
    const id = String((await suppliers.insert({ name: 'Zincirli Parça', iban }))['id']);
    const stored = [...store.docs('suppliers').values()].find((d) => d.value['id'] === id);
    assert.ok(stored !== undefined);
    const payload = stored.value['iban'];
    assert.equal(JSON.stringify(stored.value).includes('TR4699999'), false);
    // Read twice: the second comes from the cache, which holds the payload, never the IBAN.
    assert.equal((await suppliers.get(id))['iban'], iban);
    assert.equal((await suppliers.get(id))['iban'], iban);
    const cached = JSON.stringify([...memory.native.entries.values()]);
    assert.equal(cached.includes('Zincirli'), true, 'the record is cached');
    assert.equal(cached.includes('TR4699999'), false);
    // Another field of the same tenant cannot read it.
    const customer = String((await customers.insert({ name: 'Ada', iban: 'TR1' }))['id']);
    const record = [...store.docs('customers').values()].find((d) => d.value['id'] === customer);
    assert.ok(record !== undefined);
    record.value['iban'] = payload;
    await customers.clearCache();
    assert.ok(
      (await testTool.rejectionOf(customers.get(customer))) instanceof ProtectedPayloadInvalidError,
    );
    // Nor the same field of another tenant.
    tenant = 't2';
    const other = String((await suppliers.insert({ name: 'Other', iban: 'TR2' }))['id']);
    const copy = [...store.docs('suppliers').values()].find((d) => d.value['id'] === other);
    assert.ok(copy !== undefined);
    copy.value['iban'] = payload;
    await suppliers.clearCache();
    assert.ok(
      (await testTool.rejectionOf(suppliers.get(other))) instanceof ProtectedPayloadInvalidError,
    );
    // The keys rotate every 90 days.
    assert.equal(settings.get(ProtectSettings).keyLifetimeMs, 90 * 24 * 60 * 60 * 1000);
  });

  test('[entity-t725] the purposes of a record payload are a chain; a payload of one dotted purpose is refused', async () => {
    const id = String((await customers.insert({ name: 'Deniz', iban: 'TR5' }))['id']);
    const chain = dataProtection
      .forPurpose('entity')
      .forPurpose('record')
      .forPurpose('test.encrypted.Customer')
      .forPurpose('iban')
      .forPurpose('tenant=t1')
      .forPurpose(`id=${id}`);
    const legacy = dataProtection
      .forPurpose('entity.test.encrypted.Customer.iban')
      .forPurpose('tenant=t1');
    const payload = String(raw(id)?.['iban']);
    assert.equal(chain.unprotect(payload), '"TR5"');
    assert.throws(() => legacy.unprotect(payload), ProtectedPayloadInvalidError);
    // A payload of the one dotted purpose is no payload of the record.
    const stored = raw(id);
    assert.ok(stored !== undefined);
    stored['iban'] = legacy.protect(JSON.stringify('TR-OLD'));
    await customers.clearCache();
    assert.ok(
      (await testTool.rejectionOf(customers.get(id))) instanceof ProtectedPayloadInvalidError,
    );
  });

  test('[entity-t726] an isolation value too long for a purpose goes into it as its digest', async () => {
    // A record key holds at most 250 bytes, so only a long name with a long value passes the
    // 256 characters of a purpose.
    @Entity('test.encrypted.Ledger', { isolation: [LONG_ISOLATION] })
    class Ledger {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      @Encrypted()
      iban!: string;
    }
    const ledgers = repoOf(Ledger, { collection: 'ledgers' });
    const rawOf = (id: string): Record<string, unknown> | undefined =>
      [...store.docs('ledgers').values()].find((d) => d.value['id'] === id)?.value;
    unit = `u-${'x'.repeat(205)}`;
    assert.ok(`${LONG_ISOLATION}=${unit}`.length > 256);
    const id = String((await ledgers.insert({ iban: 'TR6' }))['id']);
    await ledgers.clearCache();
    assert.equal((await ledgers.get(id))['iban'], 'TR6');
    const chain = dataProtection
      .forPurpose('entity')
      .forPurpose('record')
      .forPurpose('test.encrypted.Ledger')
      .forPurpose('iban')
      .forPurpose(`${LONG_ISOLATION}#sha256=${createHash('sha256').update(unit).digest('hex')}`)
      .forPurpose(`id=${id}`);
    const payload = rawOf(id)?.['iban'];
    assert.equal(chain.unprotect(String(payload)), '"TR6"');
    // Another long value cannot read it.
    unit = `u-${'y'.repeat(205)}`;
    const other = String((await ledgers.insert({ iban: 'TR7' }))['id']);
    const record = rawOf(other);
    assert.ok(record !== undefined);
    record['iban'] = payload;
    await ledgers.clearCache();
    assert.ok(
      (await testTool.rejectionOf(ledgers.get(other))) instanceof ProtectedPayloadInvalidError,
    );
  });

  test('[entity-t727] a computed lookup key reads no encrypted field', async () => {
    @Entity('test.encrypted.Vault', {
      lookup: {
        name: {
          from: ['label', 'pin'],
          compute: (d) => `${d['label'] as string}/${(d['pin'] as string | undefined) ?? 'none'}`,
        },
      },
    })
    class Vault {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      label!: string;
      @Field('leyyo.core.PlainText')
      @Encrypted()
      pin!: string;
    }
    const vaults = repoOf(Vault, { collection: 'vaults' });
    const vault = await vaults.insert({ label: 'Main', pin: '4821' });
    assert.equal(vault['pin'], '4821');
    assert.equal(vaults.lookup(vault).name, 'Main/none');
    const found = await vaults.searchLookup({}, String(vault['id']));
    assert.equal(found?.name, 'Main/none');
    assert.equal(JSON.stringify(await vaults.searchDocument(vault)).includes('4821'), false);
  });
});

@Entity('test.encrypted.Patient', { isolation: ['tenant'] })
class Patient {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Encrypted()
  iban?: string;
  @Field('object | undefined')
  @Encrypted()
  card?: Iban;
}

/** The writes of the patients' own hooks, which the job never runs. */
const hooked: string[] = [];

class PatientRepo extends Repo<Patient> {
  constructor() {
    super(Patient, { collection: 'patients', cache: 'main' });
  }

  protected override beforeUpdate(next: Patient & EntityDocument): void {
    hooked.push(`beforeUpdate ${next.id}`);
  }

  protected override afterUpdate(next: Patient & EntityDocument): void {
    hooked.push(`afterUpdate ${next.id}`);
  }
}

@Entity('test.encrypted.MovingPatient', { isolation: ['tenant'] })
class MovingPatient {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Encrypted({ acceptsClear: true })
  iban?: string;
  @Field('object | undefined')
  @Encrypted({ acceptsClear: true })
  card?: Iban;
}

describe('protecting stored clear values', () => {
  let patients: PatientRepo;

  /** The stored document of a patient, as the database holds it, to change by hand. */
  const stored = (id: string): Record<string, unknown> => {
    const found = [...store.docs('patients').values()].find((d) => d.value['id'] === id)?.value;
    assert.ok(found !== undefined);
    return found;
  };
  /** The protector of a write of the field in the tenant, without the record id (before 2026-12-18). */
  const unbound = (field: string, owner: string) =>
    dataProtection
      .forPurpose('entity')
      .forPurpose('record')
      .forPurpose('test.encrypted.Patient')
      .forPurpose(field)
      .forPurpose(`tenant=${owner}`);
  /** The protector of a write of the field of a record in the tenant. */
  const chain = (field: string, owner: string, id: string) =>
    unbound(field, owner).forPurpose(`id=${id}`);
  /** A patient whose fields are written in clear, as before they became encrypted. */
  const clear = async (
    name: string,
    values: Record<string, unknown>,
    owner = 't1',
  ): Promise<string> => {
    tenant = owner;
    const id = (await patients.insert({ name })).id;
    Object.assign(stored(id), values);
    tenant = 't1';
    return id;
  };

  beforeAll(() => {
    patients = new PatientRepo();
  });

  afterEach(async () => {
    hooked.length = 0;
    for (const key of [...store.docs('patients').keys()]) {
      store.docs('patients').delete(key);
    }
    await patients.clearCache();
  });

  test('[entity-t910] encryptStored protects the clear values of every isolation, trashed records too; null, missing and payloads stay', async () => {
    const a = await clear('Ada', { iban: 'TR-A', card: { country: 'TR', number: '4111' } });
    const b = await clear('Bob', { iban: 'DE-B', card: null }, 't2');
    const c = await clear('Cem', { card: 7 });
    // Trashed before its value is written in clear: such a record can't be read to trash it.
    tenant = 't2';
    const trashed = (await patients.insert({ name: 'Dov' })).id;
    await patients.trash(trashed);
    stored(trashed)['iban'] = 'TR-D';
    tenant = 't1';
    const written = (await patients.insert({ name: 'Eda', iban: 'TR-E' })).id;
    const payload = stored(written)['iban'];
    const updatedAt = stored(a)['updatedAt'];
    const revision = stored(a)['_revision'] as number;
    await patients.clearCache();
    assert.ok(
      (await testTool.rejectionOf(patients.get(a))) instanceof ProtectedPayloadInvalidError,
    );

    assert.equal(await patients.encryptStored({ batchSize: 2 }), 4);
    assert.equal(chain('iban', 't1', a).unprotect(String(stored(a)['iban'])), '"TR-A"');
    assert.equal(chain('iban', 't2', b).unprotect(String(stored(b)['iban'])), '"DE-B"');
    assert.equal(chain('iban', 't2', trashed).unprotect(String(stored(trashed)['iban'])), '"TR-D"');
    assert.equal(chain('card', 't1', c).unprotect(String(stored(c)['card'])), '7');
    assert.equal(stored(b)['card'], null, 'null stays');
    assert.ok(!('iban' in stored(c)), 'missing stays');
    assert.equal(stored(written)['iban'], payload, 'a payload is never protected again');
    assert.equal(stored(a)['updatedAt'], updatedAt);
    assert.equal(stored(a)['_revision'], revision + 1);
    testMatch.like(await patients.get(a), {
      id: a,
      name: 'Ada',
      iban: 'TR-A',
      card: { country: 'TR', number: '4111' },
    });
    tenant = 't2';
    assert.equal((await patients.get(b)).iban, 'DE-B');
    tenant = 't1';
    assert.equal(await patients.encryptStored(), 0, 'a second run finds nothing');
  });

  test('[entity-t911] a value of the form of a payload that opens with no purpose stays and is logged without its value', async () => {
    const foreign = unbound('iban', 't2').protect('"TR-FOREIGN"');
    const id = await clear('Fay', { iban: foreign, card: { country: 'TR', number: '5500' } });
    const olderId = await clear('Gul', {
      iban: unbound('iban', 't1').protect('"TR-OLD"'),
    });
    const lines = logger.$testCapture();
    assert.equal(await patients.encryptStored(), 2);
    assert.equal(stored(id)['iban'], foreign);
    assert.equal(
      chain('card', 't1', id).unprotect(String(stored(id)['card'])),
      JSON.stringify({ country: 'TR', number: '5500' }),
    );
    assert.equal(
      chain('iban', 't1', olderId).unprotect(String(stored(olderId)['iban'])),
      '"TR-OLD"',
      'a payload without the record id is bound to its record',
    );
    const warned = lines.filter(
      (l) =>
        l.message === 'an encrypted field keeps a value of the form of a payload it cannot open',
    );
    assert.equal(warned.length, 1);
    testMatch.like(warned[0]?.fields, { entity: 'test.encrypted.Patient', id, fields: ['iban'] });
    const text = JSON.stringify(lines);
    for (const secret of ['TR-FOREIGN', '5500', foreign]) {
      assert.equal(text.includes(secret), false);
    }
  });

  test('[entity-t1121] a list leaves a value it cannot open out of its record and logs it; a read of that record still fails', async () => {
    const clearId = await clear('Ada', { iban: 'TR-CLEAR' });
    const movedId = await clear('Bob', { iban: unbound('iban', 't2').protect('"TR-FOREIGN"') });
    const goodId = (await patients.insert({ name: 'Cem', iban: 'TR-C' })).id;
    // Past the pause of a line about this field that an earlier test may have caused.
    const later = performance.now() + 3_600_000;
    const now = vi.spyOn(performance, 'now').mockReturnValue(later);
    onTestFinished(() => {
      now.mockRestore();
    });
    const lines = logger.$testCapture();
    for (const select of [undefined, ['name', 'iban']]) {
      const page = await patients.list({}, select === undefined ? {} : { select });
      assert.equal(page.pagination.total, 3);
      const byId = new Map(page.items.map((i) => [i.id, i]));
      assert.equal(byId.get(goodId)?.iban, 'TR-C');
      for (const [id, name] of [
        [clearId, 'Ada'],
        [movedId, 'Bob'],
      ] as const) {
        const item = byId.get(id);
        assert.ok(item !== undefined);
        assert.equal(item.name, name);
        assert.equal('iban' in item, false);
      }
    }
    const told = lines.filter(
      (l) => l.message === 'encrypted fields cannot be read; they are left out',
    );
    assert.equal(told.length, 2, 'one line per page');
    testMatch.same(
      [...(told[0]?.fields as { ids: string[] }).ids].sort(),
      [clearId, movedId].sort(),
    );
    const refused = lines.filter(
      (l) =>
        l.message === 'a stored value of an encrypted field is not encrypted; it cannot be read',
    );
    assert.equal(refused.length, 1, 'said once, not at every read');
    assert.equal(JSON.stringify(lines).includes('TR-CLEAR'), false);
    for (const id of [clearId, movedId]) {
      assert.ok(
        (await testTool.rejectionOf(patients.get(id))) instanceof ProtectedPayloadInvalidError,
      );
    }
  });

  test('[entity-t1122] with acceptsClear a clear value is read, listed, updated and counted, and never cached; a payload of another record is still refused', async () => {
    const moving = repoOf(MovingPatient, { collection: 'moving', cache: 'main' });
    const storedOf = (id: string): Record<string, unknown> => {
      const found = [...store.docs('moving').values()].find((d) => d.value['id'] === id)?.value;
      assert.ok(found !== undefined);
      return found;
    };
    const id = String((await moving.insert({ name: 'Ada' }))['id']);
    const other = String((await moving.insert({ name: 'Bob', iban: 'TR-B' }))['id']);
    Object.assign(storedOf(id), { iban: 'TR-CLEAR', card: { country: 'TR', number: '4111' } });
    await moving.clearCache();
    const lines = logger.$testCapture();
    testMatch.like(await moving.get(id), {
      iban: 'TR-CLEAR',
      card: { country: 'TR', number: '4111' },
    });
    assert.equal((await moving.list({})).items.length, 2);
    const warned = lines.filter(
      (l) => l.message === 'clear values of an encrypted field are accepted, unauthenticated',
    );
    testMatch.same(warned.map((l) => (l.fields as { field: string; count: number }).field).sort(), [
      'card',
      'iban',
    ]);
    assert.equal(JSON.stringify(lines).includes('TR-CLEAR'), false);
    // The cache holds no clear value: a change of the store behind it is seen at once.
    storedOf(id)['iban'] = 'TR-CLEAR-2';
    assert.equal((await moving.get(id))['iban'], 'TR-CLEAR-2');

    await moving.update(id, { name: 'Ada L.' });
    assert.notEqual(storedOf(id)['iban'], 'TR-CLEAR-2', 'a write encrypts');
    assert.equal((await moving.get(id))['iban'], 'TR-CLEAR-2');

    storedOf(id)['iban'] = storedOf(other)['iban'];
    await moving.clearCache();
    assert.ok((await testTool.rejectionOf(moving.get(id))) instanceof ProtectedPayloadInvalidError);
    new EntityRepoHost().check();
    const start = lines.filter(
      (l) => l.message === 'encrypted fields accept clear values (acceptsClear)',
    );
    testMatch.same(
      start.map((l) => (l.fields as { entity: string }).entity),
      ['test.encrypted.MovingPatient'],
    );
  });

  test('[entity-t912] each record changed leaves a system record-updated without fields; no hook runs', async () => {
    const id = await clear('Hal', { iban: 'TR-H' });
    const before = new Set(store.docs('leyyo_broker_outbox').keys());
    assert.equal(await patients.encryptStored(), 1);
    const events = [...store.docs('leyyo_broker_outbox').entries()]
      .filter(([key]) => !before.has(key))
      .map(([, d]) => d.value as { topic: string; data: EntityEventData });
    testMatch.same(
      events.map((e) => e.topic),
      ['test.encrypted.patient.record-updated'],
    );
    testMatch.like(events[0]?.data, { id, isSystem: true, fields: [] });
    assert.equal(JSON.stringify(events).includes('TR-H'), false);
    testMatch.same(hooked, []);
  });

  test('[entity-t913] a worker with encryptsStored protects the clear values when it starts', async () => {
    const id = await clear('Ivo', { iban: 'TR-I' });
    const worker = new EntityWorker({ encryptsStored: true, purgesTrash: false });
    await worker.start();
    for (let round = 0; round < 100 && stored(id)['iban'] === 'TR-I'; round++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await worker.stop();
    assert.equal(chain('iban', 't1', id).unprotect(String(stored(id)['iban'])), '"TR-I"');
  });

  test('[entity-t1068] under the isolate host a started worker with encryptsStored starts no job nobody awaits; a tick protects the values and resolves when they are', async () => {
    const id = await clear('Ivo', { iban: 'TR-I' });
    const edge = new EntityWorker({ encryptsStored: true, purgesTrash: false });
    backgroundWork.use(isolateBackgroundWorkHost);
    try {
      await edge.start();
      await testTool.settle(20);
      await backgroundWork.runDue(new Date(Date.now() + 3_600_000));
      assert.equal(stored(id)['iban'], 'TR-I');
      // Past its deadline a tick starts nothing.
      await edge.tick(new Date(Date.now() - 1));
      assert.equal(stored(id)['iban'], 'TR-I');
      // The purge count only: the protected records are not trash that went.
      assert.equal(await edge.tick(new Date(Date.now() + 60_000)), 0);
      assert.equal(chain('iban', 't1', id).unprotect(String(stored(id)['iban'])), '"TR-I"');
    } finally {
      await edge.stop();
      backgroundWork.use(nodeBackgroundWorkHost);
    }
  });

  test('[entity-t1069] encryptStored with a progress goes on after the last record handled when its signal ended the run before', async () => {
    const ids = [
      await clear('Ada', { iban: 'TR-1' }),
      await clear('Bob', { iban: 'TR-2' }),
      await clear('Cem', { iban: 'TR-3' }),
    ].sort();
    const [first] = ids;
    assert.ok(first !== undefined);
    const progress: BulkProgress = { count: 0 };
    const stopper = new AbortController();
    const { value: find } = Object.getOwnPropertyDescriptor(StoreCollection.prototype, 'find') as {
      value: StoreCollection['find'];
    };
    let finds = 0;
    // Aborted while the second page is read: the first record is done, the second never begun.
    const spy = vi.spyOn(StoreCollection.prototype, 'find').mockImplementation(function (
      this: StoreCollection,
      ...args
    ) {
      if (++finds === 2) {
        stopper.abort();
      }
      return find.apply(this, args);
    });
    try {
      assert.ok(
        (await testTool.rejectionOf(
          patients.encryptStored({ batchSize: 1, signal: stopper.signal, progress }),
        )) instanceof WorkerStoppedError,
      );
    } finally {
      spy.mockRestore();
    }
    assert.equal(progress.count, 1);
    assert.ok(progress.after !== undefined);
    assert.equal(
      ids.filter((id) => String(stored(id)['iban']).startsWith('TR-')).length,
      2,
      'one record protected, two left',
    );
    // Put back in clear by hand: a run that went on after it never reads it again.
    stored(first)['iban'] = 'TR-1';
    assert.equal(await patients.encryptStored({ batchSize: 1, progress }), 2);
    assert.equal(progress.count, 3);
    assert.equal(stored(first)['iban'], 'TR-1');
    // Without a progress a run starts at the first record.
    assert.equal(await patients.encryptStored(), 1);
  });

  test('[entity-t1092] encryptStored handles a record the store aborted again; one it aborts every time ends the run with the abort and leaves the progress before it, so the next run starts there', async () => {
    settings.$testSet(RevisionSettings, {
      conflictRetries: 2,
      retryDelayMs: 0,
      maxRetryDelayMs: 0,
    });
    onTestFinished(() => {
      vi.restoreAllMocks();
      settings.$testReset();
    });
    const abort = (): StoreAbortedError =>
      new StoreAbortedError({ connection: 'main', driver: 'memory', op: 'transaction' });
    const ids = [
      await clear('Ada', { iban: 'TR-1' }),
      await clear('Bob', { iban: 'TR-2' }),
      await clear('Cem', { iban: 'TR-3' }),
    ].sort();
    const [first, second] = ids;
    assert.ok(first !== undefined && second !== undefined);
    const inner = store.transaction.bind(store);
    // The second record's transaction is stopped every time: the first try and two more.
    let asked = 0;
    vi.spyOn(store, 'transaction').mockImplementation((work) =>
      ++asked >= 2 ? Promise.reject(abort()) : inner(work),
    );
    const progress: BulkProgress = { count: 0 };
    const stopped = await testTool.rejectionOf(patients.encryptStored({ batchSize: 2, progress }));
    assert.ok(stopped instanceof StoreAbortedError);
    assert.equal(asked, 4);
    assert.equal(progress.count, 1);
    const place = JSON.stringify(progress.after);
    assert.ok(place.includes(first) && !place.includes(second));
    assert.equal(
      ids.filter((id) => String(stored(id)['iban']).startsWith('TR-')).length,
      2,
      'one record protected, two left',
    );
    vi.restoreAllMocks();
    // The next run starts at the stopped record; this time its transaction is stopped once only.
    asked = 0;
    vi.spyOn(store, 'transaction').mockImplementation((work) =>
      ++asked === 1 ? Promise.reject(abort()) : inner(work),
    );
    assert.equal(await patients.encryptStored({ batchSize: 2, progress }), 2);
    assert.equal(asked, 3);
    assert.equal(progress.count, 3);
    assert.equal(ids.filter((id) => String(stored(id)['iban']).startsWith('TR-')).length, 0);
  });

  test('[entity-t1070] a worker never started protects at its ticks (a platform cron); an entity done is not read again, and a started worker on Node.js leaves it to the job of its start', async () => {
    const id = await clear('Ivo', { iban: 'TR-I' });
    const cron = new EntityWorker({ encryptsStored: true, purgesTrash: false });
    await cron.tick(new Date(Date.now() - 1));
    assert.equal(stored(id)['iban'], 'TR-I');
    await cron.tick();
    assert.equal(chain('iban', 't1', id).unprotect(String(stored(id)['iban'])), '"TR-I"');
    stored(id)['iban'] = 'TR-I';
    await cron.tick();
    assert.equal(stored(id)['iban'], 'TR-I', 'done once per worker');
    // Without the option a tick protects nothing.
    await new EntityWorker({ purgesTrash: false }).tick();
    assert.equal(stored(id)['iban'], 'TR-I');
    // Started on Node.js: the job of the start does it, the tick does not run a second one.
    const started = new EntityWorker({ encryptsStored: true, purgesTrash: false });
    const runs = vi.spyOn(patients, 'encryptStored');
    try {
      await started.start();
      await started.tick();
      for (let round = 0; round < 100 && stored(id)['iban'] === 'TR-I'; round++) {
        await testTool.settle(10);
      }
      assert.equal(runs.mock.calls.length, 1);
    } finally {
      await started.stop();
      runs.mockRestore();
    }
    assert.equal(chain('iban', 't1', id).unprotect(String(stored(id)['iban'])), '"TR-I"');
  });

  test('[entity-t1071] a tick ended by its deadline between two records is continued by the next tick, after the last record handled', async () => {
    const ids = [
      await clear('Ada', { iban: 'TR-1' }),
      await clear('Bob', { iban: 'TR-2' }),
      await clear('Cem', { iban: 'TR-3' }),
    ].sort();
    const [first] = ids;
    assert.ok(first !== undefined);
    const cron = new EntityWorker({ encryptsStored: true, purgesTrash: false, batchSize: 1 });
    const { value: find } = Object.getOwnPropertyDescriptor(StoreCollection.prototype, 'find') as {
      value: StoreCollection['find'];
    };
    const deadline = new Date(Date.now() + 400);
    let finds = 0;
    // The read of the second page of the patients outlasts the deadline.
    const spy = vi.spyOn(StoreCollection.prototype, 'find').mockImplementation(async function (
      this: StoreCollection,
      ...args
    ) {
      if (this.name === 'patients' && ++finds === 2) {
        await testTool.settle(Math.max(0, deadline.getTime() - Date.now()) + 100);
      }
      return find.apply(this, args);
    });
    try {
      await cron.tick(deadline);
    } finally {
      spy.mockRestore();
    }
    assert.equal(
      ids.filter((id) => String(stored(id)['iban']).startsWith('TR-')).length,
      2,
      'the deadline ended the job after one record',
    );
    stored(first)['iban'] = 'TR-1';
    await cron.tick();
    assert.equal(stored(first)['iban'], 'TR-1', 'the next tick went on after the first record');
    assert.equal(
      ids.filter((id) => String(stored(id)['iban']).startsWith('TR-')).length,
      1,
      'the two left are protected',
    );
  });

  test('[entity-t955] a payload is bound to its record: moved to another record of the same tenant it cannot be read', async () => {
    const id = (await patients.insert({ name: 'Jan', iban: 'TR-J' })).id;
    const other = (await patients.insert({ name: 'Kim', iban: 'TR-K' })).id;
    assert.equal(chain('iban', 't1', id).unprotect(String(stored(id)['iban'])), '"TR-J"');
    assert.throws(
      () => unbound('iban', 't1').unprotect(String(stored(id)['iban'])),
      ProtectedPayloadInvalidError,
    );
    stored(other)['iban'] = stored(id)['iban'];
    await patients.clearCache();
    assert.ok(
      (await testTool.rejectionOf(patients.get(other))) instanceof ProtectedPayloadInvalidError,
    );
  });

  test('[entity-t956] a payload written without the record id is read, bound at the next write and by encryptStored', async () => {
    const a = (await patients.insert({ name: 'Lea' })).id;
    const b = (await patients.insert({ name: 'Mo' })).id;
    stored(a)['iban'] = unbound('iban', 't1').protect('"TR-L"');
    stored(b)['iban'] = unbound('iban', 't1').protect('"TR-M"');
    await patients.clearCache();
    assert.equal((await patients.get(a)).iban, 'TR-L');
    await patients.update(a, { name: 'Lea K' });
    assert.equal(chain('iban', 't1', a).unprotect(String(stored(a)['iban'])), '"TR-L"');
    const updatedAt = stored(b)['updatedAt'];
    assert.equal(await patients.encryptStored(), 1);
    assert.equal(chain('iban', 't1', b).unprotect(String(stored(b)['iban'])), '"TR-M"');
    assert.equal(stored(b)['updatedAt'], updatedAt);
    assert.equal(await patients.encryptStored(), 0, 'a second run finds nothing');
  });
});

@Entity('test.encrypted.Member', { isolation: ['tenant'] })
class Member {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  name!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Encrypted({ isSearchable: true })
  email?: string;
  @Field('leyyo.core.PlainText | undefined')
  @Encrypted()
  phone?: string;
}

describe('searchable encrypted fields', () => {
  let members: Repo;

  /** The stored document of a member, as the database holds it. */
  const stored = (id: string): Record<string, unknown> => {
    const found = [...store.docs('members').values()].find((d) => d.value['id'] === id)?.value;
    assert.ok(found !== undefined);
    return found;
  };
  /** The protector of the blind index of a field in the tenant. */
  const blinds = (field: string, owner: string) =>
    dataProtection
      .forPurpose('entity')
      .forPurpose('blind')
      .forPurpose('test.encrypted.Member')
      .forPurpose(field)
      .forPurpose(`tenant=${owner}`);
  const idsOf = async (where: NonNullable<FilterRequest['where']>): Promise<string[]> =>
    (await members.list({ where })).items.map((r) => String(r['id'])).sort();

  beforeAll(() => {
    members = repoOf(Member, { collection: 'members', cache: 'main' });
  });

  afterEach(async () => {
    for (const key of [...store.docs('members').keys()]) {
      store.docs('members').delete(key);
    }
    await members.clearCache();
  });

  test('[entity-t957] a searchable encrypted field keeps a blind index and is found by eq and in, never in clear', async () => {
    const ada = String((await members.insert({ name: 'Ada', email: 'ada@velo.example' }))['id']);
    const bob = String((await members.insert({ name: 'Bob', email: 'bob@velo.example' }))['id']);
    const cem = String((await members.insert({ name: 'Cem' }))['id']);
    const index = (stored(ada)['_blind'] as Record<string, string>)['email'];
    assert.equal(index, blinds('email', 't1').blind('"ada@velo.example"'));
    assert.equal(JSON.stringify(stored(ada)).includes('ada@velo'), false);
    assert.equal('_blind' in stored(cem), false, 'no value, no index');
    const read = await members.get(ada);
    assert.equal(read['email'], 'ada@velo.example');
    assert.equal('_blind' in read, false, 'never in an answer');
    testMatch.same(await idsOf([{ name: 'email', op: 'eq', values: ['ada@velo.example'] }]), [ada]);
    testMatch.same(
      await idsOf([{ name: 'email', op: 'in', values: ['ada@velo.example', 'bob@velo.example'] }]),
      [ada, bob].sort(),
    );
    // As on a field in clear, a record without a value is not one of another value.
    testMatch.same(await idsOf([{ name: 'email', op: 'not-eq', values: ['ada@velo.example'] }]), [
      bob,
    ]);
    testMatch.same(await idsOf([{ name: 'email', op: 'undefined' }]), [cem]);
    // A change of the value changes its index.
    await members.update(ada, { email: 'ada@other.example' });
    testMatch.same(await idsOf([{ name: 'email', op: 'eq', values: ['ada@velo.example'] }]), []);
    testMatch.same(await idsOf([{ name: 'email', op: 'eq', values: ['ada@other.example'] }]), [
      ada,
    ]);
    // Another tenant has other indexes.
    tenant = 't2';
    const other = String((await members.insert({ name: 'Ada', email: 'ada@other.example' }))['id']);
    assert.notEqual((stored(other)['_blind'] as Record<string, string>)['email'], index);
    testMatch.same(await idsOf([{ name: 'email', op: 'eq', values: ['ada@other.example'] }]), [
      other,
    ]);
  });

  test('[entity-t958] other operators, sorting, a field that is not searchable and a filter across isolations are refused', async () => {
    await members.insert({ name: 'Ada', email: 'ada@velo.example', phone: '555' });
    for (const where of [
      [{ name: 'email', op: 'starts', values: ['ada'] }],
      [{ name: 'phone', op: 'eq', values: ['555'] }],
    ] as NonNullable<FilterRequest['where']>[]) {
      assert.ok((await testTool.rejectionOf(members.list({ where }))) instanceof FilterFieldError);
    }
    assert.ok(
      (await testTool.rejectionOf(
        members.list({ orderBy: [{ name: 'email', direction: 'asc' }] }),
      )) instanceof FilterFieldError,
    );
    permissionCheck.use((action) => action === 'across');
    onTestFinished(() => {
      permissionCheck.$testReset();
    });
    assert.ok(
      (await testTool.rejectionOf(
        members
          .across()
          .list({ where: [{ name: 'email', op: 'eq', values: ['ada@velo.example'] }] }),
      )) instanceof FilterFieldError,
    );
    assert.equal(
      await testTool.rejectionCodeOf(
        members.setInternal(String((await members.list({})).items[0]?.['id']), '_blind', {}),
      ),
      'leyyo.entity.invalid-internal-field',
    );
  });

  test('[entity-t959] after a key rotation older indexes are still found; encryptStored adds a missing index', async () => {
    const ada = String((await members.insert({ name: 'Ada', email: 'ada@velo.example' }))['id']);
    const before = (stored(ada)['_blind'] as Record<string, string>)['email'];
    await keyRing.create({ activatesAt: new Date() });
    const bob = String((await members.insert({ name: 'Bob', email: 'ada@velo.example' }))['id']);
    assert.notEqual((stored(bob)['_blind'] as Record<string, string>)['email'], before);
    testMatch.same(
      await idsOf([{ name: 'email', op: 'eq', values: ['ada@velo.example'] }]),
      [ada, bob].sort(),
    );
    // A record written before the field became searchable has a payload and no index.
    Reflect.deleteProperty(stored(ada), '_blind');
    await members.clearCache();
    testMatch.same(await idsOf([{ name: 'email', op: 'eq', values: ['ada@velo.example'] }]), [bob]);
    assert.equal(await members.encryptStored(), 1);
    testMatch.same(
      await idsOf([{ name: 'email', op: 'eq', values: ['ada@velo.example'] }]),
      [ada, bob].sort(),
    );
    assert.equal(await members.encryptStored(), 0, 'a second run finds nothing');
  });

  test('[entity-t1123] encryptStored goes on past a field it cannot open: the other fields of the record and the records after it are protected and indexed', async () => {
    const ids: string[] = [];
    for (const name of ['Ada', 'Bob', 'Cem']) {
      ids.push(
        String((await members.insert({ name, email: `${name}@velo.example`, phone: '555' }))['id']),
      );
    }
    ids.sort();
    const [first = '', second = '', third = ''] = ids;
    const email = (await members.get(first))['email'];
    // The first record holds a phone of another record, the second one of a revoked key.
    const phone = stored(second)['phone'];
    const old = keyRing.defaultKey;
    assert.ok(old !== undefined);
    await keyRing.create({ activatesAt: new Date() });
    for (const id of ids) {
      await members.update(id, { name: 'New' });
    }
    await keyRing.revoke(old.id);
    stored(first)['phone'] = stored(third)['phone'];
    stored(second)['phone'] = phone;
    for (const id of ids) {
      Reflect.deleteProperty(stored(id), '_blind');
    }
    await members.clearCache();
    const lines = logger.$testCapture();
    assert.equal(await members.encryptStored(), 3);
    testMatch.same(await idsOf([{ name: 'email', op: 'eq', values: [String(email)] }]), [first]);
    testMatch.same(
      lines
        .filter(
          (l) =>
            l.message ===
            'an encrypted field keeps a value of the form of a payload it cannot open',
        )
        .map((l) => (l.fields as { id: string }).id),
      [first],
    );
    assert.equal(await members.encryptStored(), 0, 'a second run finds nothing');
  });
});
