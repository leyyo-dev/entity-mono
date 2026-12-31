import { afterAll, beforeAll, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, Fqn, Pii, Secret, type AnyClass, type DeveloperError } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import {
  Derived,
  Encrypted,
  Entity,
  entities,
  entityContext,
  EntityHookHost,
  entityMeta,
  entityNames,
  InEvent,
  Relation,
  repositories,
  type EntityAnnounced,
  type EntityEventData,
  type LifecycleEvent,
  type OutboxEvent,
  type Repo,
} from '@leyyo/entity';
import { repoOf } from '@leyyo/entity/testing';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';

@Entity('test.carried.Location', { mode: 'current' })
class Location {
  @Field('leyyo.core.PlainText')
  id!: string;
}

// A bike others follow by its status and its location; its note is nobody's business.
@Entity('test.carried.Bike', { mode: 'current' })
class Bike {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InEvent()
  status!: string;
  @Field('object | undefined')
  @Relation(() => Location)
  @InEvent()
  location?: { id: string };
  @Field('leyyo.core.PlainText | undefined')
  note?: string;
}

// The same mark on an entity nothing reads the events of.
@Entity('test.carried.Quiet', { mode: 'current' })
class Quiet {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InEvent()
  status!: string;
}

let store: MemoryRecordStore;
let bikes: Repo;
let quiets: Repo;

async function waiting(): Promise<OutboxEvent[]> {
  const records = await store.collection('leyyo_broker_outbox').find({ isConsistent: true });
  return records
    .map((r) => r.value as unknown as OutboxEvent)
    .sort((a, b) => a.revision - b.revision || a.seq - b.seq);
}

/** The data of the one waiting event of the bikes with this name. */
async function eventOf(event: LifecycleEvent): Promise<EntityEventData> {
  const topic = entityNames.eventTopic('test.carried.Bike', event);
  const found = (await waiting()).filter((e) => e.topic === topic);
  assert.equal(found.length, 1);
  return found[0]?.data as EntityEventData;
}

async function clear(): Promise<void> {
  const col = store.collection('leyyo_broker_outbox');
  for (const r of await col.find({ isConsistent: true })) {
    await col.remove(r.key);
  }
}

beforeAll(async () => {
  store = MemoryRecordStore.create().attach();
  await store.connect();
  entityContext.use({ client: () => 'test', user: () => 'u1' });
  // Reads the events of the bikes and keeps no history.
  entities.hook({ lifecycle: {} }, { models: [Bike] });
  const locations = repoOf(Location, { collection: 'locations', ids: 'given' });
  bikes = repoOf(Bike, { collection: 'bikes', ids: 'given' });
  quiets = repoOf(Quiet, { collection: 'quiets', ids: 'given' });
  await locations.insert({ id: 'a' });
  await locations.insert({ id: 'b' });
});

beforeEach(clear);

afterAll(() => {
  entities.$testReset();
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('@InEvent', () => {
  test('[entity-t1112] the values go in every lifecycle event, also unchanged; the other fields send only their names', async () => {
    await bikes.insert({ id: 'b1', status: 'free', location: { id: 'a' }, note: 'scratched' });
    const created = await eventOf('record-created');
    testMatch.like(created.current, { status: 'free', location: { id: 'a' } });
    assert.equal(created.previous, undefined);
    // `values` stays the history's.
    assert.equal(created.values, undefined);
    assert.ok(!JSON.stringify(created).includes('scratched'));
    await clear();

    await bikes.update('b1', { note: 'repaired' });
    const updated = await eventOf('record-updated');
    testMatch.same(updated.fields, ['note']);
    testMatch.like(updated.current, { status: 'free', location: { id: 'a' } });
    assert.equal(updated.previous, undefined);
    assert.ok(!JSON.stringify(updated).includes('repaired'));
    await clear();

    await bikes.remove('b1');
    testMatch.like((await eventOf('record-removed')).current, {
      status: 'free',
      location: { id: 'a' },
    });
  });

  test('[entity-t1113] a changed value goes with its old one, so a subscriber of one location hears a record leave; a missing side is left out', async () => {
    await bikes.insert({ id: 'b2', status: 'free', location: { id: 'a' } });
    await bikes.insert({ id: 'b3', status: 'free' });
    await clear();
    await bikes.update('b2', { location: { id: 'b' } });
    const moved = await eventOf('record-updated');
    testMatch.like(moved.current, { status: 'free', location: { id: 'b' } });
    testMatch.same(Object.keys(moved.previous ?? {}), ['location']);
    testMatch.like(moved.previous, { location: { id: 'a' } });
    await clear();

    await bikes.update('b3', { location: { id: 'a' } });
    const placed = await eventOf('record-updated');
    testMatch.like(placed.current, { location: { id: 'a' } });
    testMatch.same(placed.fields, ['location']);
    assert.equal(placed.previous, undefined);
  });

  test('[entity-t1114] the mark alone writes no event', async () => {
    await quiets.insert({ id: 'q1', status: 'free' });
    await quiets.update('q1', { status: 'taken' });
    await quiets.remove('q1');
    testMatch.same(await waiting(), []);
  });

  test('[entity-t1115] is refused with @Pii, @Secret or @Encrypted and on a field computed on read', () => {
    const refused = (cls: AnyClass, clash: string): void => {
      assert.throws(
        () => {
          entityMeta.verify([cls]);
        },
        (e: DeveloperError) => {
          assert.equal(e.params['$code'], 'leyyo.entity.in-event-field');
          testMatch.same(e.params['clashes'], [clash]);
          return true;
        },
      );
    };
    @Entity('test.carried.Personal', { mode: 'current' })
    class Personal {
      @Field('leyyo.core.PlainText')
      @Pii()
      @InEvent()
      email!: string;
    }
    @Entity('test.carried.Hidden', { mode: 'current' })
    class Hidden {
      @Field('leyyo.core.PlainText')
      @Secret()
      @InEvent()
      token!: string;
    }
    @Entity('test.carried.Sealed', { mode: 'current' })
    class Sealed {
      @Field('leyyo.core.PlainText')
      @Encrypted()
      @InEvent()
      iban!: string;
    }
    @Entity('test.carried.Computed', { mode: 'current' })
    class Computed {
      @Field('leyyo.core.PlainText')
      code!: string;
      @Field('leyyo.core.PlainText | undefined')
      @Derived((d) => String(d['code']), { from: ['code'], when: 'read' })
      @InEvent()
      label?: string;
    }
    refused(Personal, '@Pii');
    refused(Hidden, '@Secret');
    refused(Sealed, '@Encrypted');
    @Fqn('test.carried.Contact')
    class Contact {
      @Field('leyyo.core.PlainText')
      @Pii()
      phone!: string;
    }
    @Entity('test.carried.Nested', { mode: 'current' })
    class Nested {
      @Field('List<test.carried.Contact>')
      @InEvent()
      contacts!: Contact[];
    }
    refused(Nested, '@Pii');
    refused(Computed, "@Derived({ when: 'read' })");
  });

  test('[entity-t1116] the announced model names the marked fields, and an entity without one says nothing', async () => {
    const sent: EntityAnnounced[] = [];
    entities.hook({
      announced: (event) => {
        sent.push(event);
      },
    });
    new EntityHookHost().announce();
    await vi.waitFor(() => {
      assert.ok(sent.length > 0);
    });
    const model = (fqn: string) => sent[0]?.models.find((m) => m.entity === fqn);
    testMatch.same(model('test.carried.Bike')?.inEvent, ['status', 'location']);
    assert.equal('inEvent' in (model('test.carried.Location') ?? { inEvent: 1 }), false);
  });
});
