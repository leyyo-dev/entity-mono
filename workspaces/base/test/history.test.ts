import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { config, Field, Fqn, logger, Pii, Secret, type DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import {
  Entity,
  entities,
  entityContext,
  entityNames,
  EntityLookupListener,
  EntityPart,
  EntitySearchFeeder,
  EntityWorker,
  Filterable,
  EntityHookHost,
  KeepHistory,
  MaskHistory,
  type EntityAnnounced,
  IgnoreHistory,
  Relation,
  repositories,
  type EntityEventData,
  type OutboxEvent,
  type Repo,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { dataProtection, keyRing } from '@leyyo/protect';
import { veloBranches, veloFactories, veloFqns, veloPeople } from '@leyyo/test-velo';

// The workshop of Velo: a repair ticket of a branch, about a bike of the catalog.
@Entity(veloFqns.bike, { mode: 'current' })
class Bike {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  frameNumber!: string;
}

@Entity(veloFqns.repairTicket, { isolation: ['branch'], mode: 'current' })
class RepairTicket {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Bike, { onDelete: 'cascade' })
  bike!: { id: string };
  @Field('leyyo.core.PlainText')
  mechanic!: string;
  @Field('leyyo.core.PlainText')
  @IgnoreHistory()
  issue!: string;
  @Field('leyyo.core.PlainText')
  status!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Pii()
  customerEmail?: string;
}

// The same with no data protection set up (entity-t176).
@Entity('velo.workshop.Callback', { isolation: ['branch'] })
class Callback {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Pii()
  phone?: string;
}

@Fqn('test.history.Contact')
class Contact {
  @Field('leyyo.core.PlainText')
  label!: string;
  @Field('leyyo.core.PlainText')
  @Pii()
  phone!: string;
  @Field('test.history.Contact | undefined')
  backup?: Contact;
}

@Fqn('test.history.Keyring')
class Keyring {
  @Field('leyyo.core.PlainText')
  label!: string;
  @Field('List<leyyo.core.PlainText>')
  @Secret()
  codes!: string[];
}

// Private values that are not a @Pii field of the record itself (entity-t1169).
@Entity('test.history.Locker', { isolation: ['branch'], mode: 'current' })
class Locker {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  status!: string;
  @Field('leyyo.core.PlainText')
  @Secret()
  doorCode!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @MaskHistory()
  pin?: string;
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @KeepHistory({ reason: 'the branch proves which spare code was valid on a day' })
  spareCode?: string;
  @Field('test.history.Keyring | undefined')
  keyring?: Keyring;
  @Field('List<test.history.Contact>')
  contacts!: Contact[];
}

// A part another package adds, with a private value in it (entity-t1196).
@Entity('test.history.Crate', { isolation: ['branch'], mode: 'current' })
class Crate {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@EntityPart('test.history.CrateOwner', { of: Crate, at: 'extensions.owner' })
export class CrateOwner {
  @Field('leyyo.core.PlainText')
  @Filterable()
  label!: string;
  @Field('leyyo.core.PlainText')
  @Pii()
  phone!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  pin?: string;
}

const [istanbul, amsterdam] = veloBranches;
const customer = veloPeople.find((p) => !p.isStaff);
let branch = istanbul?.id ?? 'velo-istanbul';
let bikes: Repo;
let tickets: Repo;
let lockers: Repo;

/** The events waiting in the outbox, oldest first, in the order of the relay. */
async function waiting(): Promise<OutboxEvent[]> {
  const records = await recordStores
    .get()
    .collection('leyyo_broker_outbox')
    .find({
      orderBy: [
        { path: 'createdAt', direction: 'asc' },
        { path: 'revision', direction: 'asc' },
        { path: 'seq', direction: 'asc' },
      ],
      isConsistent: true,
    });
  return records.map((r) => r.value as unknown as OutboxEvent);
}

async function clear(): Promise<void> {
  const col = recordStores.get().collection('leyyo_broker_outbox');
  for (const e of await waiting()) {
    await col.remove(e.id);
  }
}

/** The data of the waiting events of a topic of the ticket entity. */
async function ticketEvents(
  event: 'record-created' | 'record-updated' | 'record-trashed' | 'record-removed',
): Promise<EntityEventData[]> {
  const topic = entityNames.eventTopic(veloFqns.repairTicket, event);
  return (await waiting()).filter((e) => e.topic === topic).map((e) => e.data as EntityEventData);
}

/** A new ticket of the Velo workshop, as the factory makes it, with a bike of its own. */
async function newTicket(): Promise<Record<string, unknown>> {
  const made = veloFactories.repairTickets.make();
  const bike = veloFactories.bikes.make({ id: made.bike });
  await bikes.insert({ id: bike.id, frameNumber: bike.frameNumber });
  return tickets.insert({
    id: made.id,
    bike: { id: bike.id },
    mechanic: made.mechanic,
    issue: made.issue,
    status: made.status,
    customerEmail: customer?.email,
  });
}

/** The clear value of a protected history value of the ticket's field in a branch. */
function opened(
  field: string,
  payload: unknown,
  at = branch,
  fqn: string = veloFqns.repairTicket,
): unknown {
  const protector = dataProtection
    .forPurpose('entity')
    .forPurpose('history')
    .forPurpose(fqn)
    .forPurpose(field)
    .forPurpose(`branch=${at}`);
  return JSON.parse(protector.unprotect(String(payload))) as unknown;
}

beforeAll(async () => {
  // A reader of the lifecycle events, as an application attaches one: without it no write
  // leaves one (prd.11).
  entities.hook({ lifecycle: { hasValues: true } });
  config.load({
    sources: [testTool.source({ PROTECT_MASTER_KEYS: randomBytes(32).toString('base64') })],
  });
  dataProtection.attachMemory();
  await keyRing.refresh();
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({
    client: () => 'velo-web',
    user: () => 'defne-yildirim',
    isolation: { branch: () => branch },
  });
  bikes = repoOf(Bike, { collection: 'bikes', ids: 'given' });
  tickets = repoOf(RepairTicket, { collection: 'repair_tickets', ids: 'given' });
  lockers = repoOf(Locker, { collection: 'lockers', ids: 'given' });
  repoOf(Callback, { collection: 'callbacks' });
});

afterEach(() => {
  branch = istanbul?.id ?? 'velo-istanbul';
});

afterAll(() => {
  entities.$testReset();
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  dataProtection.$testReset();
  config.$testReset();
});

describe('lifecycle events', () => {
  test('[entity-t170] an insert writes record-created with who, when and the value of every field without @IgnoreHistory; a @Pii value goes protected', async () => {
    await clear();
    const before = new Date().toISOString();
    const ticket = await newTicket();
    const [created] = await ticketEvents('record-created');
    testMatch.like(created, {
      entity: veloFqns.repairTicket,
      id: ticket['id'],
      revision: 1,
      isolation: { branch },
      by: { user: 'defne-yildirim', client: 'velo-web' },
      isSystem: false,
    });
    assert.ok((created?.at ?? '') >= before);
    // Every declared field as written, but the @IgnoreHistory `issue`; the id and the isolation stand
    // in the event itself.
    testMatch.same(Object.keys(created?.values ?? {}).sort(), [
      'bike',
      'customerEmail',
      'mechanic',
      'status',
    ]);
    testMatch.same(created?.values?.['status'], { after: 'open' });
    const email = created?.values?.['customerEmail'];
    assert.equal(email?.isProtected, true);
    assert.ok(!JSON.stringify(created).includes(customer?.email ?? '@'));
    assert.equal(opened('customerEmail', email.after), customer?.email);
    // Every record writes it, not only those other entities follow: a bike has no relation to it.
    assert.equal(
      (await waiting()).filter((e) => e.topic === 'velo.catalog.bike.record-created').length,
      1,
    );
  });

  test('[entity-t973] a protected history value has purposes of its own, a chain: neither one dotted purpose nor a record payload opens it', async () => {
    await clear();
    await newTicket();
    const [created] = await ticketEvents('record-created');
    const payload = String(created?.values?.['customerEmail']?.after);
    assert.equal(opened('customerEmail', payload), customer?.email);
    const fqn = veloFqns.repairTicket;
    const strangers = [
      // One purpose of the dotted text, not the chain of its parts.
      dataProtection.forPurpose(`entity.history.${fqn}.customerEmail`),
      // The chain of the record's own field.
      dataProtection
        .forPurpose('entity')
        .forPurpose('record')
        .forPurpose(fqn)
        .forPurpose('customerEmail'),
      // The chain of a record of an entity named `history.<FQN>`.
      dataProtection
        .forPurpose('entity')
        .forPurpose('record')
        .forPurpose(`history.${fqn}`)
        .forPurpose('customerEmail'),
    ];
    for (const stranger of strangers) {
      assert.throws(
        () => stranger.forPurpose(`branch=${branch}`).unprotect(payload),
        (e) => e instanceof Error && e.name === 'ProtectedPayloadInvalidError',
      );
    }
  });

  test('[entity-t171] an update writes record-updated with the changed fields and the old and new values of those without @IgnoreHistory', async () => {
    const ticket = await newTicket();
    await clear();
    const mechanic = veloPeople.find((p) => p.role === 'mechanic' && p.id !== ticket['mechanic']);
    await tickets.update(ticket['id'] as string, {
      status: 'in-progress',
      issue: 'A flat rear tyre and a loose headset',
      mechanic: mechanic?.id,
    });
    const [updated] = await ticketEvents('record-updated');
    testMatch.like(updated, {
      revision: 2,
      isSystem: false,
      by: { user: 'defne-yildirim', client: 'velo-web' },
    });
    // The fields that changed, without the dates, the users and the revision of the write.
    testMatch.same(updated?.fields, ['issue', 'mechanic', 'status']);
    testMatch.same(updated?.values?.['status'], { before: 'open', after: 'in-progress' });
    testMatch.same(updated?.values?.['mechanic'], {
      before: ticket['mechanic'],
      after: mechanic?.id,
    });
    // An @IgnoreHistory field is named, never carried; an unchanged one is not carried either.
    assert.equal(updated?.values?.['issue'], undefined);
    assert.equal(updated?.values?.['customerEmail'], undefined);
  });

  test('[entity-t172] trash and remove write their events as the caller', async () => {
    const ticket = await newTicket();
    const id = ticket['id'] as string;
    await clear();
    const trashId = await tickets.trash(id);
    await tickets.remove(id);
    for (const event of ['record-trashed', 'record-removed'] as const) {
      const [data] = await ticketEvents(event);
      testMatch.like(
        data,
        { id, isSystem: false, by: { user: 'defne-yildirim', client: 'velo-web' } },
        event,
      );
    }
    testMatch.same(
      (await ticketEvents('record-trashed')).map((d) => d.trashId),
      [trashId],
    );
  });

  test('[entity-t1052] record-trashed and record-removed carry what the record held: its fields as before, a protected one as a payload', async () => {
    const ticket = await newTicket();
    const id = ticket['id'] as string;
    const [created] = await ticketEvents('record-created');
    await clear();
    await tickets.trash(id);
    const [trashed] = await ticketEvents('record-trashed');
    // The same fields a create carries, each as `before`, never `after`.
    const held = trashed?.values ?? {};
    testMatch.same(Object.keys(held).sort(), Object.keys(created?.values ?? {}).sort());
    assert.ok(Object.keys(held).length > 0);
    for (const value of Object.values(held)) {
      assert.notEqual(value.before, undefined);
      assert.equal(value.after, undefined);
    }
    testMatch.same(held['status'], { before: 'open' });
    assert.equal(held['customerEmail']?.isProtected, true);
    assert.notEqual(held['customerEmail'].before, ticket['customerEmail']);
    await clear();
    // The purge reads the record as stored: its values are opened for the event.
    assert.equal(await tickets.purgeTrash(new Date(Date.now() + 60_000)), 1);
    const [removed] = await ticketEvents('record-removed');
    testMatch.like(removed, { id, isSystem: true });
    const gone = removed?.values ?? {};
    testMatch.same(gone['status'], { before: 'open' });
    testMatch.same(Object.keys(gone).sort(), Object.keys(held).sort());
    assert.equal(gone['customerEmail']?.isProtected, true);
  });

  test('[entity-t173] a cascade and the trash purge write their events as the system', async () => {
    const ticket = await newTicket();
    const id = ticket['id'] as string;
    const bikeId = (ticket['bike'] as { id: string }).id;
    await clear();
    await bikes.trash(bikeId);
    const [bikeTrashed] = (await waiting()).filter(
      (e) => e.topic === 'velo.catalog.bike.record-trashed',
    );
    const worker = new EntityWorker({ purgesTrash: false });
    await worker.handle(
      bikeTrashed?.topic ?? '',
      bikeTrashed?.data ?? { entity: '', id: '', revision: 0 },
    );
    const [cascaded] = await ticketEvents('record-trashed');
    testMatch.like(cascaded, {
      id,
      isSystem: true,
      trashId: (bikeTrashed?.data as EntityEventData | undefined)?.trashId,
    });
    assert.equal(typeof cascaded?.trashId, 'string');
    await clear();
    // Purged: the bike goes; the ticket follows its remove event.
    assert.equal(await bikes.purgeTrash(new Date(Date.now() + 60_000)), 1);
    const [removed] = (await waiting()).filter(
      (e) => e.topic === 'velo.catalog.bike.record-removed',
    );
    testMatch.like(removed?.data, { id: bikeId, isSystem: true });
    await worker.handle(removed?.topic ?? '', removed?.data ?? { entity: '', id: '', revision: 0 });
    testMatch.like((await ticketEvents('record-removed'))[0], { id, isSystem: true });
  });

  test('[entity-t174] setInternal and a ticket of another branch write theirs in their isolation', async () => {
    branch = amsterdam?.id ?? 'velo-amsterdam';
    const ticket = await newTicket();
    await clear();
    await tickets.setInternal(ticket['id'] as string, '_auth', { allowTokens: ['u:lars'] });
    const [updated] = await ticketEvents('record-updated');
    testMatch.like(updated, { isolation: { branch }, fields: ['_auth'], isSystem: false });
    assert.equal(updated?.values, undefined);
  });

  test('[entity-t175] a worker job writes record-updated as the system', async () => {
    const ticket = await newTicket();
    await clear();
    // A mark job of a relation (here called by hand): the owner's ref gets the trash id.
    const bikeId = (ticket['bike'] as { id: string }).id;
    assert.equal(await tickets.markOwners('bike', bikeId, { branch }, 'trash-velo-1'), 1);
    const [updated] = await ticketEvents('record-updated');
    testMatch.like(updated, { id: ticket['id'], fields: ['bike'], isSystem: true });
  });
});

describe('protection', () => {
  test('[entity-t1169] a DTO with a private field inside goes protected, never in clear; a @Secret value is not written, only that it changed', async () => {
    await clear();
    const contacts = [
      { label: 'home', phone: '+1 555 0142', backup: { label: 'work', phone: '+1 555 0199' } },
    ];
    await lockers.insert({ id: 'l1', status: 'free', doorCode: 'dc-4471', contacts });
    await lockers.update('l1', { status: 'taken', doorCode: 'dc-9902' });
    const events = (await waiting()).filter((e) => e.topic.startsWith('test.history.locker.'));
    assert.equal(events.length, 2);
    const written = JSON.stringify(events);
    for (const value of ['dc-4471', 'dc-9902', '+1 555 0142', '+1 555 0199']) {
      assert.equal(written.includes(value), false, value);
    }
    const [created, updated] = events.map((e) => (e.data as EntityEventData).values);
    testMatch.same((events[1]?.data as EntityEventData).fields, ['doorCode', 'status']);
    testMatch.same(created?.['status'], { after: 'free' });
    testMatch.like(created, { contacts: { isProtected: true } });
    assert.equal('doorCode' in (created ?? { doorCode: 1 }), false);
    assert.equal('doorCode' in (updated ?? { doorCode: 1 }), false);
    const open = (field: string, payload: unknown): unknown =>
      opened(field, payload, branch, 'test.history.Locker');
    testMatch.like(open('contacts', created?.['contacts']?.after), contacts);
    await clear();
  });

  test('[entity-t1197] @MaskHistory writes the mask in place of the value, marked as one', async () => {
    await clear();
    await lockers.insert({ id: 'l2', status: 'free', doorCode: 'd', contacts: [], pin: '7731' });
    await lockers.update('l2', { pin: '8842' });
    const events = (await waiting()).map((e) => e.data as EntityEventData);
    assert.equal(/7731|8842/.test(JSON.stringify(events)), false);
    testMatch.same(events[0]?.values?.['pin'], { after: '***', isMasked: true });
    testMatch.same(events[1]?.values?.['pin'], { before: '***', after: '***', isMasked: true });
    await clear();
  });

  test('[entity-t1198] @KeepHistory writes a secret protected; its reason is in the announced model, never in an event', async () => {
    await clear();
    await lockers.insert({
      id: 'l3',
      status: 'free',
      doorCode: 'd',
      contacts: [],
      spareCode: 'sp-1180',
    });
    const [event] = (await waiting()).map((e) => e.data as EntityEventData);
    const spare = event?.values?.['spareCode'];
    assert.equal(spare?.isProtected, true);
    assert.equal(opened('spareCode', spare.after, branch, 'test.history.Locker'), 'sp-1180');
    assert.equal(/sp-1180|valid on a day/.test(JSON.stringify(event)), false);
    const sent: EntityAnnounced[] = [];
    entities.hook({
      announced: (e) => {
        sent.push(e);
      },
    });
    new EntityHookHost().announce();
    await vi.waitFor(() => {
      assert.ok(sent.length > 0);
    });
    testMatch.same(sent[0]?.models.find((m) => m.entity === 'test.history.Locker')?.history, {
      pin: { mode: 'masked' },
      spareCode: {
        mode: 'kept',
        reason: 'the branch proves which spare code was valid on a day',
      },
      doorCode: { mode: 'never' },
    });
    await clear();
  });

  test('[entity-t1199] a @Secret field inside a DTO is left out of its value, which says so', async () => {
    await clear();
    const keyring = { label: 'front desk', codes: ['k-4410', 'k-4411'] };
    await lockers.insert({ id: 'l4', status: 'free', doorCode: 'd', contacts: [], keyring });
    const [event] = (await waiting()).map((e) => e.data as EntityEventData);
    testMatch.same(event?.values?.['keyring'], {
      after: { label: 'front desk' },
      isPartial: true,
    });
    // The record itself is whole.
    testMatch.like(await lockers.get('l4'), { keyring });
    await clear();
  });

  test('[entity-t1196] a part of another package goes with its top-level field, protected when it has a private field', async () => {
    await clear();
    const crates = repoOf(Crate, { collection: 'crates', ids: 'given' });
    const owner = { label: 'home', phone: '+1 555 0142' };
    const extensions = { owner: { ...owner, pin: 'pin-4471' }, version: '1.0.0' };
    const crate = await crates.insert({ id: 'c1', extensions });
    await crates.update('c1', { extensions: { owner: { ...extensions.owner, label: 'work' } } });
    const events = (await waiting()).filter((e) => e.topic.startsWith('test.history.crate.'));
    assert.equal(JSON.stringify(events).includes(owner.phone), false);
    const [created, updated] = events.map((e) => (e.data as EntityEventData).values);
    testMatch.same(Object.keys(created ?? {}), ['extensions']);
    testMatch.same(Object.keys(updated ?? {}), ['extensions']);
    assert.equal(updated?.['extensions']?.isPartial, true);
    testMatch.same(
      opened('extensions', updated['extensions'].after, branch, 'test.history.Crate'),
      // The @Secret of the part is left out, also inside the payload.
      { owner: { label: 'work', phone: owner.phone }, version: '1.0.0' },
    );
    // Nor does it reach a search engine.
    const { data } = await crates.searchDocument(crate);
    testMatch.same(data['extensions'], { owner: { label: 'home' }, version: '1.0.0' });
    await clear();
  });

  test('[entity-t176] a @Pii field in a history without data protection is a developer error at the first use', async () => {
    dataProtection.$testReset();
    try {
      const callbacks = repositories
        .list()
        .find((r) => r.definition.fqn === 'velo.workshop.Callback');
      const error = await testTool.rejectionOf(
        callbacks?.insert({ phone: '+1 555 0142' }) ?? Promise.resolve(),
      );
      assert.equal((error as DeveloperError).code, 'leyyo.entity.history-without-protection');
      testMatch.like((error as DeveloperError).params, { fields: ['phone'] });
    } finally {
      dataProtection.attachMemory();
      await keyRing.refresh();
    }
  });

  test('[entity-t1202] a masked @Pii value needs no data protection, and a missing value (null) is no mask', async () => {
    @Entity('test.history.Visitor')
    class Visitor {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText | null')
      @Pii()
      @MaskHistory()
      phone!: string | null;
    }
    const visitors = repoOf(Visitor, { collection: 'visitors', ids: 'given' });
    await clear();
    dataProtection.$testReset();
    try {
      await visitors.insert({ id: 'v1', phone: '+1 555 0142' });
      await visitors.update('v1', { phone: null });
      const [, updated] = (await waiting()).map((e) => (e.data as EntityEventData).values);
      testMatch.same(updated?.['phone'], { before: '***', after: null, isMasked: true });
    } finally {
      dataProtection.attachMemory();
      await keyRing.refresh();
      await clear();
    }
  });
});

describe('event data of another shape', () => {
  test('[entity-t177] the worker, the search feeder and the lookup listener skip it without a native error', async () => {
    const lines = logger.$testCapture();
    const topic = entityNames.eventTopic(veloFqns.bike, 'record-trashed');
    const handlers = [
      new EntityWorker({ purgesTrash: false }),
      new EntitySearchFeeder(),
      new EntityLookupListener(),
    ];
    try {
      for (const handler of handlers) {
        for (const data of [
          null,
          'x',
          { entity: veloFqns.bike },
          { entity: veloFqns.bike, id: 'b', revision: 1, isolation: { branch: 3 } },
        ]) {
          await handler.handle(topic, data as unknown as OutboxEvent['data']);
          await handler.handle(
            entityNames.lookupTopic(veloFqns.bike),
            data as unknown as OutboxEvent['data'],
          );
        }
        await handler.handle('entity.schema-outdated', null as unknown as OutboxEvent['data']);
      }
      assert.ok(lines.some((l) => l.message === 'an entity event of another shape is skipped'));
    } finally {
      logger.$testReset();
    }
  });
});

describe('entities of leyyo packages', () => {
  test('[entity-t178] an entity a leyyo package ships writes no lifecycle events: a broker refuses its topics', async () => {
    @Entity('leyyo.saga.VeloRun')
    class VeloRun {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      step!: string;
    }
    const runs = repoOf(VeloRun, { collection: 'velo_runs', leyyoOwned: true });
    await clear();
    const run = await runs.insert({ step: 'reserve-bike' });
    await runs.update(run['id'] as string, { step: 'charge-card' });
    await runs.remove(run['id'] as string);
    testMatch.same(await waiting(), []);
  });
});
