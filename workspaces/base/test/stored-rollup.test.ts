import { afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, fieldsOf } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  Entity,
  entityContext,
  entityMeta,
  entityNames,
  EntityWorker,
  Filterable,
  Relation,
  Rollup,
  Sortable,
  lookupSources,
  type Repo,
  type RollupRequest,
} from '@leyyo/entity';
import { drainOutbox, repoOf } from '@leyyo/entity/testing';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { EntityOutbox } from '@leyyo/entity/outbox';
import type { Outbox } from '@leyyo/outbox';

@Entity('test.stored.Team', { mode: 'current' })
class Team {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('number | undefined')
  @Filterable()
  @Sortable()
  @Rollup(() => Member, {
    via: 'team',
    where: [{ name: 'isActive', op: 'true' }],
    fn: 'count',
    when: 'always',
  })
  activeCount?: number;
  @Field('number | null | undefined')
  @Rollup(() => Member, { via: 'team', fn: 'sum', name: 'score', when: 'always' })
  scoreSum?: number | null;
}

@Entity('test.stored.Member', { mode: 'current' })
class Member {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Filterable()
  @Relation(() => Team)
  team!: { id: string };
  @Field('boolean')
  @Filterable()
  isActive!: boolean;
  @Field('number')
  @Filterable()
  score!: number;
  @Field('leyyo.core.PlainText | undefined')
  nick?: string;
}

/** A club that counts the players of another service (no repository of `Player` here). */
@Entity('test.stored.Club', { mode: 'current' })
class Club {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('number | undefined')
  @Rollup(() => Player, { via: 'club', fn: 'count', when: 'always' })
  players?: number;
  @Field('number | null | undefined')
  @Rollup(() => Player, { via: 'club', fn: 'max', name: 'goals' })
  topGoals?: number | null;
}

@Entity('test.stored.Player', { mode: 'current' })
class Player {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Filterable()
  @Relation(() => Club)
  club!: { id: string };
  @Field('number')
  @Filterable()
  goals!: number;
}

let teams: Repo;
let members: Repo;
let relay: Outbox;

/** The stored rollups of a team, read from the store. */
async function rollupsOf(id: string): Promise<[unknown, unknown]> {
  const team = await teams.get(id);
  return [team['activeCount'], team['scoreSum']];
}

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ client: () => 'test', user: () => 'test' });
  teams = repoOf(Team, { collection: 'teams' });
  members = repoOf(Member, { collection: 'members' });
  relay = EntityOutbox.create('relay-1')
    .configure({ handlers: [new EntityWorker()] })
    .attach();
});

afterEach(async () => {
  await drainOutbox(relay);
});

describe('rollups of an entity of another service', () => {
  test('[entity-t868] a counted event of another service and a read ask its remote in the pool', async () => {
    const asked: RollupRequest[] = [];
    const answers = new Map<string, Map<string, unknown>>([
      ['count', new Map()],
      ['max', new Map()],
    ]);
    lookupSources.remote(Player, {
      lookupsOf: () => Promise.resolve({ items: [] }),
      refsOf: () => Promise.resolve({ items: [] }),
      rollupsOf: (request) => {
        asked.push(request);
        const values = answers.get(request.fn) ?? new Map<string, unknown>();
        return Promise.resolve({
          items: request.ids.flatMap((id) =>
            values.has(id) ? [{ id, value: values.get(id) }] : [],
          ),
        });
      },
    });
    const clubs = repoOf(Club, { collection: 'clubs' });
    const id = (await clubs.insert({}))['id'] as string;
    answers.get('count')?.set(id, 3);
    answers.get('max')?.set(id, 9);
    await new EntityWorker().handle(
      entityNames.eventTopic('test.stored.Player', 'record-created'),
      {
        entity: 'test.stored.Player',
        id: 'p1',
        revision: 1,
        rollupOwners: { club: [id] },
      },
    );
    const club = await clubs.get(id);
    assert.equal(club['players'], 3);
    // The read-time rollup asks the remote too, while the answer is made.
    const [view] = await clubs.views([club]);
    assert.equal(view?.['topGoals'], 9);
    assert.deepEqual(
      asked.map((r) => [r.via, r.fn, r.name, [...r.ids]]),
      [
        ['club', 'count', undefined, [id]],
        ['club', 'max', 'goals', [id]],
      ],
    );
  });
});

describe('stored rollups', () => {
  test('[entity-t843] an insert stores the empty value, a write body never sets it, a counted write computes it', async () => {
    const red = await teams.insert({ name: 'red', activeCount: 99 });
    const id = red['id'] as string;
    assert.equal(red['activeCount'], 0);
    assert.equal(fieldsOf(Team).find((f) => f.name === 'activeCount')?.serverSet, true);
    assert.equal(red['scoreSum'], null);
    await members.insert({ team: { id }, isActive: true, score: 5 });
    await members.insert({ team: { id }, isActive: false, score: 7 });
    await drainOutbox(relay);
    assert.deepEqual(await rollupsOf(id), [1, 12]);
    await teams.update(id, { activeCount: 50 });
    assert.deepEqual(await rollupsOf(id), [1, 12]);
    // Stored, so a list filters and sorts by it.
    const found = await teams.list(
      { where: [{ name: 'activeCount', op: 'gte', values: [1] }] },
      { isConsistent: true },
    );
    assert.deepEqual(
      found.items.map((t) => t['name']),
      ['red'],
    );
  });

  test('[entity-t844] a move, a change of where, a trash and a remove compute the old and the new owner again', async () => {
    const blue = (await teams.insert({ name: 'blue' }))['id'] as string;
    const green = (await teams.insert({ name: 'green' }))['id'] as string;
    const a = (await members.insert({ team: { id: blue }, isActive: true, score: 1 }))[
      'id'
    ] as string;
    const b = (await members.insert({ team: { id: blue }, isActive: true, score: 2 }))[
      'id'
    ] as string;
    await drainOutbox(relay);
    assert.deepEqual(await rollupsOf(blue), [2, 3]);
    await members.update(a, { team: { id: green } });
    await drainOutbox(relay);
    assert.deepEqual(await rollupsOf(blue), [1, 2]);
    assert.deepEqual(await rollupsOf(green), [1, 1]);
    await members.update(b, { isActive: false });
    await drainOutbox(relay);
    assert.deepEqual(await rollupsOf(blue), [0, 2]);
    // A field no rollup reads writes nothing to the team.
    const before = (await teams.get(blue))._revision;
    await members.update(b, { nick: 'bee' });
    await drainOutbox(relay);
    assert.equal((await teams.get(blue))._revision, before);
    await members.trash(b);
    await drainOutbox(relay);
    assert.deepEqual(await rollupsOf(blue), [0, null]);
    await members.remove(a);
    await drainOutbox(relay);
    assert.deepEqual(await rollupsOf(green), [0, null]);
  });

  test('[entity-t846] a record stored without a rollup gets it when the worker starts', async () => {
    const id = (await teams.insert({ name: 'old' }))['id'] as string;
    await members.insert({ team: { id }, isActive: true, score: 4 });
    await drainOutbox(relay);
    // As stored before the rollups were added.
    const col = recordStores.get().collection('teams');
    const [stored] = await col.find({
      where: [{ path: 'id', op: 'eq', values: [id] }],
      limit: 1,
      isConsistent: true,
    });
    assert.ok(stored !== undefined);
    const rest = { ...stored.value };
    Reflect.deleteProperty(rest, 'activeCount');
    Reflect.deleteProperty(rest, 'scoreSum');
    await col.upsert(stored.key, rest);
    assert.equal(await teams.requestRollups(), true);
    await drainOutbox(relay);
    assert.deepEqual(await rollupsOf(id), [1, 4]);
    assert.equal(await teams.requestRollups(), false);
  });

  test('[entity-t845] a stored rollup is always or read, and an immutable entity stores none', () => {
    assert.equal(
      testTool.codeOf(() =>
        Rollup(() => Member, { via: 'team', fn: 'count', when: 'insert' as never }),
      ),
      'leyyo.entity.invalid-rollup',
    );
    @Entity('test.stored.Archive', { traits: ['immutable'] })
    class Archive {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('number | undefined')
      @Rollup(() => Entry, { via: 'archive', fn: 'count', when: 'always' })
      entries?: number;
    }
    @Entity('test.stored.Entry')
    class Entry {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object')
      @Filterable()
      @Relation(() => Archive)
      archive!: { id: string };
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([Archive, Entry]);
      }),
      'leyyo.entity.invalid-rollup',
    );
  });
});
