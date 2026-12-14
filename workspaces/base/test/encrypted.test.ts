import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { createHash, randomBytes } from 'node:crypto';
import { config, Field, settings } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import {
  Encrypted,
  Entity,
  entityContext,
  entityMeta,
  EntityRepoHost,
  Filterable,
  repositories,
  Unique,
  type Repo,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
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

  test('[entity-t725] the purposes of a record payload are a chain; a payload of the one-text purpose is still read and written anew', async () => {
    const id = String((await customers.insert({ name: 'Deniz', iban: 'TR5' }))['id']);
    const chain = dataProtection
      .forPurpose('entity')
      .forPurpose('record')
      .forPurpose('test.encrypted.Customer')
      .forPurpose('iban')
      .forPurpose('tenant=t1');
    const legacy = dataProtection
      .forPurpose('entity.test.encrypted.Customer.iban')
      .forPurpose('tenant=t1');
    const payload = String(raw(id)?.['iban']);
    assert.equal(chain.unprotect(payload), '"TR5"');
    assert.throws(() => legacy.unprotect(payload), ProtectedPayloadInvalidError);
    // A record written before the chain: read as it is, sealed with the chain at its next write.
    const stored = raw(id);
    assert.ok(stored !== undefined);
    stored['iban'] = legacy.protect(JSON.stringify('TR-OLD'));
    await customers.clearCache();
    assert.equal((await customers.get(id))['iban'], 'TR-OLD');
    await customers.update(id, { name: 'Deniz K' });
    assert.equal(chain.unprotect(String(raw(id)?.['iban'])), '"TR-OLD"');
    // The one-text purpose of another tenant or field is refused as before.
    const again = raw(id);
    assert.ok(again !== undefined);
    again['iban'] = dataProtection
      .forPurpose('entity.test.encrypted.Customer.iban')
      .forPurpose('tenant=t2')
      .protect('"TR-X"');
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
      .forPurpose(`${LONG_ISOLATION}#sha256=${createHash('sha256').update(unit).digest('hex')}`);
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
