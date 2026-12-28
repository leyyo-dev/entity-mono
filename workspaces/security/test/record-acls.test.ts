import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { backgroundWork, config, DeveloperError, Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Entity,
  entityContext,
  queryFilters,
  Repo,
  repositories,
  RevisionConflictError,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { ContainsRecord } from '@leyyo/security';
import {
  RecordAclCycleError,
  RecordAclMoveError,
  recordAcls,
  recordRefs,
} from '@leyyo/security-entity';

@Entity('test.acl.Project', { mode: 'current' })
@ContainsRecord(() => Project)
@ContainsRecord(() => Task)
class Project {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

@Entity('test.acl.Task', { mode: 'current' })
class Task {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

class ProjectRepo extends Repo<Project> {
  constructor() {
    super(Project, { collection: 'projects', ids: 'given' });
  }
}

class TaskRepo extends Repo<Task> {
  constructor() {
    super(Task, { collection: 'tasks', ids: 'given' });
  }
}

let projects: ProjectRepo;
let tasks: TaskRepo;

beforeAll(async () => {
  config.load({ sources: [testTool.source({})] });
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'us.writer', language: () => 'en' });
  // The application's names of its records: ids unique across its entities.
  recordRefs.use((_repo, id) => `do.${id}`);
  projects = new ProjectRepo();
  tasks = new TaskRepo();
  await projects.insert({ id: 'p1', name: 'Apollo' });
  await tasks.insert({ id: 't1', name: 'Launch' });
  await tasks.insert({ id: 't2', name: 'Land' });
  await projects.insert({ id: 'p2', name: 'Gemini' });
  await projects.insert({ id: 'p3', name: 'Mercury' });
});

afterAll(() => {
  recordRefs.$testReset();
  config.$testReset();
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('recordAcls', () => {
  test('[entity-t564] writes the tokens, sorted and once each, with the fields of the application; reads them back', async () => {
    const acl = await recordAcls.set(projects, 'p1', {
      owner: 'us.ada',
      allowTokens: ['ro.viewer~*', 'ro.editor~us.bob', 'ro.editor~gr.billing', 'ro.viewer~*'],
      denyTokens: ['ro.viewer~us.eve'],
      fields: { allow: { 'ro.viewer': {} } },
    });
    testMatch.like(acl, {
      owner: 'us.ada',
      allowTokens: ['ro.editor~gr.billing', 'ro.editor~us.bob', 'ro.viewer~*'],
      denyTokens: ['ro.viewer~us.eve'],
      parent: null,
      lineage: [],
      rev: 1,
      allow: { 'ro.viewer': {} },
    });
    testMatch.same(await recordAcls.of(projects, 'p1'), acl);
    assert.equal((await recordAcls.set(projects, 'p1', { owner: 'us.ada' })).rev, 2);
    assert.equal(await recordAcls.of(tasks, 't2'), undefined);
    await assert.rejects(
      recordAcls.set(projects, 'p1', { fields: { lineage: [] } }),
      (e: unknown) => e instanceof DeveloperError && e.message.includes('never set its own'),
    );
  });

  test('[entity-t565] a child takes the lineage of its parent; inherit false cuts the allows only', async () => {
    testMatch.like(await recordAcls.set(tasks, 't1', { parent: { repo: projects, id: 'p1' } }), {
      parent: 'do.p1',
      lineage: ['do.p1'],
      inheritLineage: ['do.p1'],
    });
    testMatch.like(
      await recordAcls.set(tasks, 't2', { parent: { repo: projects, id: 'p1', inherit: false } }),
      { lineage: ['do.p1'], inheritLineage: [] },
    );
  });

  test('[entity-t566] a parent without an ACL gets an empty one; a record cannot be under itself', async () => {
    const child = await recordAcls.set(projects, 'p3', { parent: { repo: projects, id: 'p2' } });
    testMatch.same(child.lineage, ['do.p2']);
    testMatch.like(await recordAcls.of(projects, 'p2'), { allowTokens: [], parent: null });
    await assert.rejects(
      recordAcls.set(projects, 'p2', { parent: { repo: projects, id: 'p3' } }),
      RecordAclCycleError,
    );
    await assert.rejects(
      recordAcls.set(tasks, 't2', { parent: { repo: tasks, id: 't2' } }),
      RecordAclCycleError,
    );
  });

  test('[entity-t567] the parent stays when left out; another parent or inherit moves the records below', async () => {
    testMatch.like(await recordAcls.set(tasks, 't1', { owner: 'us.ada' }), {
      owner: 'us.ada',
      parent: 'do.p1',
      lineage: ['do.p1'],
    });
    testMatch.like(await recordAcls.set(tasks, 't1', { parent: { repo: projects, id: 'p2' } }), {
      owner: 'us.ada',
      parent: 'do.p2',
      lineage: ['do.p2'],
      inheritLineage: ['do.p2'],
    });
    // p1 had no parent; t2 below it keeps its inherit: false cut.
    testMatch.like(await recordAcls.set(projects, 'p1', { parent: { repo: projects, id: 'p2' } }), {
      parent: 'do.p2',
      lineage: ['do.p2'],
    });
    testMatch.like(await recordAcls.of(projects, 'p1'), { isMoving: false, movingSince: null });
    testMatch.like(await recordAcls.of(tasks, 't2'), {
      lineage: ['do.p2', 'do.p1'],
      inheritLineage: [],
      isInheriting: false,
    });
  });

  test('[entity-t568] a write between the read and the write is never overwritten; the ACL is made again', async () => {
    await tasks.insert({ id: 't3', name: 'Orbit' });
    const original = tasks.setInternal.bind(tasks);
    let raced = 0;
    tasks.setInternal = async (id, name, value, options) => {
      if (raced < 2) {
        raced++;
        // Another pod writes the ACL first, without knowing of this write.
        await original(id, name, { ...(value as object), rev: 99 });
      }
      return original(id, name, value, options);
    };
    try {
      const acl = await recordAcls.set(tasks, 't3', { owner: 'us.ada' });
      assert.equal(raced, 2);
      // The third try read the other writer's ACL, so its rev goes on from it.
      assert.equal(acl.rev, 100);
      assert.equal((await recordAcls.of(tasks, 't3'))?.owner, 'us.ada');
    } finally {
      tasks.setInternal = original;
    }
  });

  test('[entity-t569] a record that keeps changing fails after three tries', async () => {
    await tasks.insert({ id: 't4', name: 'Dock' });
    const original = tasks.setInternal.bind(tasks);
    tasks.setInternal = async (id, name, value, options) => {
      await original(id, name, value);
      return original(id, name, value, options);
    };
    try {
      await assert.rejects(recordAcls.set(tasks, 't4', { owner: 'us.ada' }), RevisionConflictError);
    } finally {
      tasks.setInternal = original;
    }
  });

  test('[entity-t570] a move rewrites every level below, top down', async () => {
    for (const id of ['p30', 'p31', 'p32', 'p33']) {
      await projects.insert({ id, name: id });
    }
    await tasks.insert({ id: 't30', name: 'Deep' });
    await recordAcls.set(projects, 'p31', { parent: { repo: projects, id: 'p30' } });
    await recordAcls.set(projects, 'p32', { parent: { repo: projects, id: 'p31' } });
    await recordAcls.set(tasks, 't30', { parent: { repo: projects, id: 'p32' } });
    await recordAcls.set(projects, 'p31', { parent: { repo: projects, id: 'p33' } });
    testMatch.like(await recordAcls.of(projects, 'p32'), { lineage: ['do.p33', 'do.p31'] });
    testMatch.like(await recordAcls.of(tasks, 't30'), {
      lineage: ['do.p33', 'do.p31', 'do.p32'],
      inheritLineage: ['do.p33', 'do.p31', 'do.p32'],
    });
  });

  test('[entity-t1030] a move rewrites every record below past one page of the list, also when one of a page it read is removed meanwhile', async () => {
    for (const id of ['pk1', 'pk2']) {
      await projects.insert({ id, name: id });
    }
    const below = Array.from({ length: 130 }, (_, i) => `k${String(i + 1).padStart(3, '0')}`);
    for (const id of below) {
      await tasks.insert({ id, name: id });
      await recordAcls.set(tasks, id, { parent: { repo: projects, id: 'pk1' } });
    }
    const listInternal = tasks.listInternal.bind(tasks);
    let reads = 0;
    tasks.listInternal = async (where, window) => {
      const page = await listInternal(where, window);
      if (++reads === 1) {
        // Another call removes a task of the first page before the second one is read.
        await tasks.remove('k001');
      }
      return page;
    };
    try {
      await recordAcls.set(projects, 'pk1', { parent: { repo: projects, id: 'pk2' } });
    } finally {
      tasks.listInternal = listInternal;
    }
    const stale: string[] = [];
    for (const id of below.slice(1)) {
      const lineage = (await recordAcls.of(tasks, id))?.lineage ?? [];
      if (lineage.join() !== 'do.pk2,do.pk1') {
        stale.push(id);
      }
    }
    // A task left with the old lineage would keep the allows of the old parents.
    testMatch.same(stale, []);
  });

  test('[entity-t651] a move past SECURITY_RECORD_ACL_MOVE_SYNC_MAX runs in the background as deferred work the stop waits for', async () => {
    config.$testReset();
    config.load({ sources: [testTool.source({ SECURITY_RECORD_ACL_MOVE_SYNC_MAX: '0' })] });
    try {
      for (const id of ['p80', 'p81', 'p82']) {
        await projects.insert({ id, name: id });
      }
      await tasks.insert({ id: 't80', name: 'Far' });
      await recordAcls.set(projects, 'p81', { parent: { repo: projects, id: 'p80' } });
      await backgroundWork.settle();
      await recordAcls.set(tasks, 't80', { parent: { repo: projects, id: 'p81' } });
      await backgroundWork.settle();
      await recordAcls.set(projects, 'p81', { parent: { repo: projects, id: 'p82' } });
      assert.equal(backgroundWork.pending, 1);
      await backgroundWork.settle();
      testMatch.like(await recordAcls.of(projects, 'p81'), { isMoving: false });
      testMatch.like(await recordAcls.of(tasks, 't80'), { lineage: ['do.p82', 'do.p81'] });
    } finally {
      config.$testReset();
      config.load({ sources: [testTool.source({})] });
    }
  });

  test('[entity-t571] resume finishes a move whose process stopped', async () => {
    await projects.insert({ id: 'p40', name: 'Left' });
    await projects.insert({ id: 'p41', name: 'Right' });
    await tasks.insert({ id: 't40', name: 'Stale' });
    await recordAcls.set(projects, 'p40', { parent: { repo: projects, id: 'p41' } });
    await recordAcls.set(tasks, 't40', { parent: { repo: projects, id: 'p40' } });
    // As a stopped process leaves it: p40 moving, t40 with the lineage before the move.
    const p40 = await recordAcls.of(projects, 'p40');
    await projects.setInternal('p40', '_auth', {
      ...p40,
      lineage: [],
      inheritLineage: [],
      parent: null,
      isMoving: true,
    });
    const t40 = await recordAcls.of(tasks, 't40');
    await tasks.setInternal('t40', '_auth', { ...t40, lineage: ['do.p41', 'do.p40'] });
    assert.equal(await recordAcls.resume(), 1);
    testMatch.like(await recordAcls.of(projects, 'p40'), { isMoving: false });
    testMatch.like(await recordAcls.of(tasks, 't40'), { lineage: ['do.p40'] });
  });

  test('[entity-t572] a move under a parent that is moving waits', async () => {
    await projects.insert({ id: 'p50', name: 'Busy' });
    await projects.insert({ id: 'p51', name: 'Old' });
    await tasks.insert({ id: 't50', name: 'Waiting' });
    await recordAcls.set(tasks, 't50', { parent: { repo: projects, id: 'p51' } });
    await projects.setInternal('p50', '_auth', {
      owner: null,
      lineage: [],
      inheritLineage: [],
      allowTokens: [],
      denyTokens: [],
      parent: null,
      isInheriting: true,
      movingSince: null,
      rev: 1,
      isMoving: true,
    });
    const error = await testTool.rejectionOf(
      recordAcls.set(tasks, 't50', { parent: { repo: projects, id: 'p50' } }),
    );
    assert.ok(error instanceof RecordAclMoveError);
    testMatch.like(error.params, { record: 'do.t50', from: 'do.p51', to: 'do.p50' });
  });

  test('[entity-t573] a move rewrites the records below that the caller cannot see', async () => {
    await projects.insert({ id: 'p60', name: 'Seen' });
    await projects.insert({ id: 'p61', name: 'Target' });
    await tasks.insert({ id: 't60', name: 'Hidden' });
    await recordAcls.set(tasks, 't60', { parent: { repo: projects, id: 'p60' } });
    queryFilters.use((q) => (q.cls === Task ? 'none' : undefined));
    try {
      await recordAcls.set(projects, 'p60', { parent: { repo: projects, id: 'p61' } });
    } finally {
      queryFilters.$testReset();
    }
    testMatch.like(await recordAcls.of(tasks, 't60'), { lineage: ['do.p61', 'do.p60'] });
  });

  test('[entity-t574] without its own names a record is named by its entity FQN and id', async () => {
    recordRefs.$testReset();
    try {
      await projects.insert({ id: 'p70', name: 'Named' });
      await tasks.insert({ id: 't70', name: 'Child' });
      testMatch.like(
        await recordAcls.set(tasks, 't70', { parent: { repo: projects, id: 'p70' } }),
        {
          parent: 'test.acl.Project:p70',
          lineage: ['test.acl.Project:p70'],
        },
      );
    } finally {
      recordRefs.use((_repo, id) => `do.${id}`);
    }
  });

  test('[entity-t675] a move keeps the owner, the grants and the fields; the record is never opened by it', async () => {
    await projects.insert({ id: 'p90', name: 'From' });
    await projects.insert({ id: 'p91', name: 'To' });
    await tasks.insert({ id: 't90', name: 'Private' });
    await recordAcls.set(tasks, 't90', {
      owner: 'us.ada',
      allowTokens: ['ro.editor~us.ada'],
      denyTokens: ['ro.viewer~us.eve'],
      parent: { repo: projects, id: 'p90' },
      fields: { team: 'red' },
    });
    // The abuse case: a move alone (parent only) used to store an open ACL, readable by everyone.
    const moved = await recordAcls.set(tasks, 't90', { parent: { repo: projects, id: 'p91' } });
    testMatch.like(moved, {
      owner: 'us.ada',
      allowTokens: ['ro.editor~us.ada'],
      denyTokens: ['ro.viewer~us.eve'],
      parent: 'do.p91',
      lineage: ['do.p91'],
      team: 'red',
    });
    testMatch.like(await recordAcls.of(tasks, 't90'), {
      owner: 'us.ada',
      allowTokens: ['ro.editor~us.ada'],
      team: 'red',
      isMoving: false,
    });
    // Only the tokens given change; the others stay.
    testMatch.like(await recordAcls.set(tasks, 't90', { allowTokens: ['ro.editor~us.bob'] }), {
      owner: 'us.ada',
      allowTokens: ['ro.editor~us.bob'],
      denyTokens: ['ro.viewer~us.eve'],
      team: 'red',
    });
  });

  test('[entity-t676] owner null, empty tokens and empty fields remove them; given fields replace the old ones', async () => {
    await tasks.insert({ id: 't91', name: 'Shared' });
    await recordAcls.set(tasks, 't91', {
      owner: 'us.ada',
      allowTokens: ['ro.editor~us.ada'],
      denyTokens: ['ro.viewer~us.eve'],
      fields: { team: 'red', level: 2 },
    });
    const replaced = await recordAcls.set(tasks, 't91', { fields: { team: 'blue' } });
    assert.equal(replaced['team'], 'blue');
    assert.equal('level' in replaced, false);
    const cleared = await recordAcls.set(tasks, 't91', {
      owner: null,
      allowTokens: [],
      denyTokens: [],
      fields: {},
    });
    testMatch.like(cleared, { owner: null, allowTokens: [], denyTokens: [] });
    assert.equal('team' in cleared, false);
  });
});
