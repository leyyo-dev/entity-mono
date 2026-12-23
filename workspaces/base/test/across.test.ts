import { afterAll, afterEach, beforeAll, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Field, logger, permissionCheck, type DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import {
  AcrossDeniedError,
  RawDeniedError,
  Entity,
  entityContext,
  Filterable,
  Sortable,
  FilterFieldError,
  repositories,
  type Repo,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { veloBranches, veloFactories, veloFqns } from '@leyyo/test-velo';

// The rental e-bike fleet of Velo: each rental belongs to the branch whose dock it left.
@Entity(veloFqns.rental, { isolation: ['branch'] })
class Rental {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  model!: string;
  @Field('leyyo.core.PlainText')
  customer!: string;
  @Field('leyyo.core.Integer')
  @Filterable()
  @Sortable()
  batteryPercent!: number;
}

@Entity(veloFqns.city)
class City {
  @Field('leyyo.core.PlainText')
  id!: string;
}

// A repair ticket keeps the counter ids of its branch: they repeat across branches.
@Entity(veloFqns.repairTicket, { isolation: ['branch'] })
class RepairTicket {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  issue!: string;
}

// A dock keeps the id its branch gave it: the same id names a dock in every branch.
@Entity('test.across.Dock', { isolation: ['branch'] })
class Dock {
  @Field('leyyo.core.PlainText')
  id!: string;
}

const branches = veloBranches.slice(0, 3).map((b) => b.id);
const [istanbul = '', amsterdam = '', kobenhavn = ''] = branches;
let branch = istanbul;
let rentals: Repo;
let tickets: Repo;
let cities: Repo;
/** The permissions the caller has, as `<FQN>:<action>`. */
let granted: string[] = [];
/** The ids of the rentals, by branch. */
const byBranch = new Map<string, string[]>();

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({
    client: () => 'velo-ops',
    user: () => 'arjun-mehta',
    isolation: { branch: () => branch },
  });
  permissionCheck.use((action, resource) => granted.includes(`${resource ?? ''}:${action}`));
  rentals = repoOf(Rental, { collection: 'rentals' });
  tickets = repoOf(RepairTicket, { collection: 'repair_tickets', ids: 'counter' });
  cities = repoOf(City, { collection: 'cities', ids: 'given' });
  for (const at of branches) {
    branch = at;
    for (const made of veloFactories.rentals.count(2).make()) {
      const rental = await rentals.insert({
        model: made.model,
        customer: made.customer,
        batteryPercent: made.batteryPercent,
      });
      byBranch.set(at, [...(byBranch.get(at) ?? []), rental['id'] as string]);
    }
    await tickets.insert({ issue: 'A flat rear tyre' });
  }
  branch = istanbul;
});

afterEach(() => {
  branch = istanbul;
  granted = [];
  logger.$testReset();
});

afterAll(() => {
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  permissionCheck.$testReset();
});

describe('reads across isolations', () => {
  test('[entity-t122] with the permission, find, get, getMany, exists and lookups read the records of every branch', async () => {
    granted = [`${veloFqns.rental}:across`];
    const across = rentals.across();
    const [other = ''] = byBranch.get(amsterdam) ?? [];
    // The caller is in Istanbul; the plain read keeps to it.
    assert.equal(await rentals.find(other), undefined);
    testMatch.like(await across.find(other), { id: other, branch: { id: amsterdam } });
    testMatch.like(await across.get(other, { branch: amsterdam }), { id: other });
    assert.equal(await across.exists(other), true);
    const ids = branches.map((b) => byBranch.get(b)?.[0] ?? '');
    testMatch.same(
      (await across.getMany([...ids, 'missing'])).map((r) => r?.['branch']),
      [...branches.map((b) => ({ id: b })), undefined],
    );
    testMatch.same(
      (await across.lookups(ids)).map((p) => p.id),
      ids,
    );
    // The isolation given names the record's: another branch does not have it.
    assert.equal(await across.find(other, { branch: kobenhavn }), undefined);
    await assert.rejects(across.get('missing'), (e: unknown) => {
      return e instanceof Error && e.name === 'RecordNotFoundError';
    });
  });

  test('[entity-t1029] page tokens across branches reach every record whose given id repeats in each branch', async () => {
    const docks = repoOf(Dock, { collection: 'docks', ids: 'given' });
    for (const at of branches) {
      branch = at;
      await docks.insert({ id: 'main-gate' });
      await docks.insert({ id: 'north-gate' });
    }
    granted = ['test.across.Dock:across'];
    const found: string[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 10; page++) {
      const answer = await docks
        .across()
        .list({}, { limit: 1, ...(pageToken === undefined ? {} : { pageToken }) });
      found.push(
        ...answer.items.map((d) => `${(d['branch'] as { id: string }).id}:${String(d['id'])}`),
      );
      pageToken = answer.pagination.nextPageToken;
      if (pageToken === undefined) {
        break;
      }
    }
    // Every branch has a dock of each id: a token of the id alone would pass the other branches.
    assert.equal(found.length, 6);
    assert.equal(new Set(found).size, 6);
  });

  test('[entity-t123] list pages through the branches of the view, with filters and sorts', async () => {
    granted = [`${veloFqns.rental}:across`];
    const all = await rentals.across().list({}, { limit: 100 });
    assert.equal(all.pagination.total, 6);
    const two = await rentals
      .across({ isolations: [{ branch: istanbul }, { branch: kobenhavn }] })
      .list({ orderBy: [{ name: 'batteryPercent', direction: 'desc' }] }, { limit: 3 });
    testMatch.like(two.pagination, { limit: 3, offset: 0, total: 4 });
    assert.ok(two.items.every((r) => (r['branch'] as { id: string }).id !== amsterdam));
    const charged = two.items.map((r) => r['batteryPercent'] as number);
    testMatch.same(
      charged,
      [...charged].sort((a, b) => b - a),
    );
    // `select` keeps the paths asked for.
    const selected = await rentals.across().list({}, { select: ['model'], limit: 1 });
    testMatch.same(Object.keys(selected.items[0] ?? {}).sort(), ['id', 'model']);
    // An empty list of isolations reads nothing.
    assert.equal((await rentals.across({ isolations: [] }).list()).pagination.total, 0);
    // A search answers in one isolation.
    const error = await testTool.rejectionOf(rentals.across().list({ query: 'velo' }));
    assert.ok(error instanceof FilterFieldError);
  });

  test('[entity-t124] every call is logged with the caller and what it read', async () => {
    granted = [`${veloFqns.rental}:across`];
    const lines = logger.$testCapture();
    const [id = ''] = byBranch.get(kobenhavn) ?? [];
    await rentals.across({ isolations: [{ branch: kobenhavn }] }).find(id);
    const line = lines.find((l) => l.message === 'records are read across isolations');
    testMatch.like(line, { level: 'info' });
    testMatch.like(line?.fields, {
      entity: veloFqns.rental,
      read: 'find',
      caller: { user: 'arjun-mehta', client: 'velo-ops' },
      isolations: ['branch'],
      count: 1,
    });
  });

  test('[entity-t879] the info line names no id and no isolation value; they are only at debug', async () => {
    config.load({ sources: [testTool.source({ LOG_LEVEL: 'debug' })] });
    onTestFinished(() => {
      config.$testReset();
    });
    granted = [`${veloFqns.rental}:across`];
    const lines = logger.$testCapture();
    const [id = ''] = byBranch.get(kobenhavn) ?? [];
    await rentals.across({ isolations: [{ branch: kobenhavn }] }).find(id, { branch: kobenhavn });
    const info = lines.find((l) => l.message === 'records are read across isolations');
    testMatch.like(info, { level: 'info' });
    const text = JSON.stringify(info?.fields);
    assert.ok(!text.includes(id), 'the id is not in the info line');
    assert.ok(!text.includes(kobenhavn), 'the isolation value is not in the info line');
    testMatch.like(info?.fields, { isolations: ['branch'], count: 1, isolation: ['branch'] });
    const debug = lines.find((l) => l.message === 'the ids and isolations read across isolations');
    testMatch.like(debug, {
      level: 'debug',
      fields: { ids: [id], isolation: { branch: kobenhavn } },
    });
  });
});

describe('refusals', () => {
  test('[entity-t125] without the permission, or without a security hook, every read is refused', async () => {
    const across = rentals.across();
    for (const call of [() => across.find('x'), () => across.list(), () => across.lookups(['x'])]) {
      const error = await testTool.rejectionOf(call());
      assert.ok(error instanceof AcrossDeniedError);
      testMatch.like(error.params, {
        entity: veloFqns.rental,
        permission: `${veloFqns.rental}:across`,
      });
    }
    // No fallback: an application without a security hook never crosses an isolation.
    permissionCheck.$testReset();
    try {
      granted = [`${veloFqns.rental}:across`];
      assert.ok((await testTool.rejectionOf(across.find('x'))) instanceof AcrossDeniedError);
    } finally {
      permissionCheck.use((action, resource) => granted.includes(`${resource ?? ''}:${action}`));
    }
  });

  test('[entity-t126] a global entity, a foreign isolation name and an id of a counter without its isolation are developer errors', async () => {
    granted = [`${veloFqns.repairTicket}:across`];
    const codeOf = (work: () => unknown): string | undefined => {
      try {
        work();
      } catch (e) {
        return (e as DeveloperError).code;
      }
      return undefined;
    };
    assert.equal(
      codeOf(() => cities.across()),
      'leyyo.entity.across-global',
    );
    assert.equal(
      codeOf(() => tickets.across({ isolations: [{ tenant: 't1' }] })),
      'leyyo.entity.across-invalid-isolation',
    );
    assert.equal(
      codeOf(() => tickets.across({ isolations: [{ branch: 'a::b' }] })),
      'leyyo.entity.across-invalid-isolation',
    );
    // A counter repeats in every branch: the ticket 1 of each.
    const error = await testTool.rejectionOf(tickets.across().find(1));
    assert.equal((error as DeveloperError).code, 'leyyo.entity.across-needs-isolation');
    testMatch.like(await tickets.across().find(1, { branch: amsterdam }), {
      id: 1,
      branch: { id: amsterdam },
    });
  });
});

describe('raw', () => {
  test('[entity-t550] a record as stored needs the permission raw, with no fallback, and every read is logged without its values', async () => {
    const [id = ''] = byBranch.get(istanbul) ?? [];
    const refused = await testTool.rejectionOf(rentals.raw(id));
    assert.ok(refused instanceof RawDeniedError);
    testMatch.like(refused.params, { permission: `${veloFqns.rental}:raw` });
    granted = [`${veloFqns.rental}:raw`];
    const lines = logger.$testCapture();
    const stored = await rentals.raw(id);
    testMatch.like(stored, { id, createdBy: { user: 'arjun-mehta', client: 'velo-ops' } });
    assert.equal(typeof stored['_revision'], 'number');
    const line = lines.find((l) => l.message === 'a record is read as stored');
    testMatch.same(line?.fields, {
      entity: veloFqns.rental,
      id,
      caller: { user: 'arjun-mehta', client: 'velo-ops' },
    });
    // No fallback: an application without a security hook never reads a record as stored.
    permissionCheck.$testReset();
    try {
      assert.ok((await testTool.rejectionOf(rentals.raw(id))) instanceof RawDeniedError);
    } finally {
      permissionCheck.use((action, resource) => granted.includes(`${resource ?? ''}:${action}`));
    }
  });
});
