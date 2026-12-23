import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  ConflictError,
  ErrorDef,
  Field,
  Injectable,
  defineNamespace,
  inject,
  logger,
  UnprocessableContentError,
  ValidationError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { cache } from '@leyyo/cache';
import { recordStores, type StoreCollection } from '@leyyo/record';
import {
  Entity,
  entities,
  entityContext,
  EntityObserver,
  Repo,
  repositories,
  Unique,
  UniqueConflictError,
  type EntityDocument,
  type RecordBeforeHookContext,
  type RecordHookContext,
  type RecordHooks,
  type RecordWriteHookContext,
} from '@leyyo/entity';
import { applySchema, openStores } from './stores.ts';

const FQN = defineNamespace('test.hooks');

/** A ticket that is closed and may not leave. */
@ErrorDef(FQN, { message: 'The ticket is closed' })
class TicketClosedError extends ConflictError {}

/** A title the team does not take. */
@ErrorDef(FQN, { message: 'The title is not taken' })
class TitleRefusedError extends UnprocessableContentError {}

@Entity('test.hooks.Ticket')
class Ticket {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  title!: string;
  @Unique()
  @Field('leyyo.core.PlainText | undefined')
  code?: string;
  @Field('leyyo.core.PlainText | undefined')
  status?: string;
  @Field('leyyo.core.PlainText | undefined')
  slug?: string;
}

/** What the hooks heard, in order: `<source>.<hook>` with what they were given. */
interface Heard {
  readonly at: string;
  readonly record: EntityDocument;
  readonly ctx: Record<string, unknown>;
  readonly current?: EntityDocument;
}

const heard: Heard[] = [];
/** The hooks of the observer that throw, by name. */
const throwing = new Set<string>();
/** Keys the observer writes with the write through `ctx.alongside`, by hook name. */
const marks = new Map<string, string>();
let markCol: StoreCollection;

const plain = (ctx: object): Record<string, unknown> =>
  Object.fromEntries(Object.entries(ctx).filter(([, v]) => typeof v !== 'function'));

/** A service the observer injects, as an application's would. */
@Injectable()
class Slugger {
  slug(title: string): string {
    return title.trim().toLowerCase().replaceAll(' ', '-');
  }
}

@EntityObserver(Ticket)
class TicketObserver implements RecordHooks<Ticket> {
  readonly slugger = inject(Slugger);

  beforeInsert(ticket: Ticket, ctx: RecordWriteHookContext): void {
    this._hear('beforeInsert', ticket, ctx);
    ticket.slug = this.slugger.slug(ticket.title);
    if (ticket.title === 'refused') {
      ctx.issues.add('$.title', new TitleRefusedError());
    }
  }
  afterInsert(ticket: Ticket, ctx: RecordHookContext): void {
    this._hear('afterInsert', ticket, ctx);
  }
  beforeUpdate(next: Ticket, current: Ticket, ctx: RecordWriteHookContext): void {
    this._hear('beforeUpdate', next, ctx, current);
    next.slug = this.slugger.slug(next.title);
  }
  afterUpdate(next: Ticket, current: Ticket, ctx: RecordHookContext): void {
    this._hear('afterUpdate', next, ctx, current);
  }
  beforeTrash(ticket: Ticket, ctx: RecordBeforeHookContext): void {
    this._hear('beforeTrash', ticket, ctx);
    // A change of the copy is never stored.
    ticket.title = 'changed in beforeTrash';
  }
  afterTrash(ticket: Ticket, ctx: RecordHookContext): void {
    this._hear('afterTrash', ticket, ctx);
  }
  beforeRecover(ticket: Ticket, ctx: RecordBeforeHookContext): void {
    this._hear('beforeRecover', ticket, ctx);
  }
  afterRecover(ticket: Ticket, ctx: RecordHookContext): void {
    this._hear('afterRecover', ticket, ctx);
  }
  beforeRemove(ticket: Ticket, ctx: RecordBeforeHookContext): void {
    this._hear('beforeRemove', ticket, ctx);
  }
  afterRemove(ticket: Ticket, ctx: RecordHookContext): void {
    this._hear('afterRemove', ticket, ctx);
  }

  private _hear(at: string, record: Ticket, ctx: RecordHookContext, current?: Ticket): void {
    heard.push({
      at: `observer.${at}`,
      record: structuredClone(record) as unknown as EntityDocument,
      ctx: plain(ctx),
      ...(current === undefined
        ? {}
        : { current: structuredClone(current) as unknown as EntityDocument }),
    });
    const key = marks.get(at);
    if (key !== undefined && 'alongside' in ctx) {
      (ctx as RecordBeforeHookContext).alongside((tx) =>
        tx.insert(markCol, key, { id: key, at }).then(() => undefined),
      );
    }
    if (throwing.has(at)) {
      if (at.startsWith('after')) {
        throw new ConflictError('an after hook failed');
      }
      throw new TicketClosedError();
    }
  }
}

class TicketRepo extends Repo<Ticket> {
  constructor() {
    super(Ticket, { collection: 'tickets' });
  }

  // The repository's own hook runs before the observer's.
  protected override beforeInsert(ticket: Ticket & EntityDocument): void {
    heard.push({ at: 'repo.beforeInsert', record: structuredClone(ticket), ctx: {} });
    ticket.title = ticket.title.trim();
  }

  protected override beforeTrash(
    ticket: Ticket & EntityDocument,
    ctx: RecordBeforeHookContext,
  ): void {
    heard.push({ at: 'repo.beforeTrash', record: structuredClone(ticket), ctx: plain(ctx) });
    if (ticket.status === 'closed' && !ctx.isSystem) {
      throw new TicketClosedError();
    }
  }
}

let closeStores: () => Promise<void>;
let tickets: TicketRepo;

const names = (): string[] => heard.map((h) => h.at);
const find = (at: string): Heard | undefined => heard.find((h) => h.at === at);

beforeAll(async () => {
  // A reader of the lifecycle events, as an application attaches one: without it no write
  // leaves one (prd.11).
  entities.hook({ lifecycle: {} });
  closeStores = await openStores(['tickets', 'trashes', 'outbox', 'hook_marks'], 'hooks');
  entityContext.use({ user: () => 'u1' });
  tickets = new TicketRepo();
  await applySchema();
  markCol = recordStores.get().collection('hook_marks');
}, 60_000);

afterEach(() => {
  heard.length = 0;
  throwing.clear();
  marks.clear();
  logger.$testReset();
});

afterAll(async () => {
  entities.$testReset();
  await closeStores();
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

/** The lifecycle events of a record in the outbox. */
async function eventsOf(id: string): Promise<string[]> {
  const records = await recordStores.get().collection('outbox').find({ isConsistent: true });
  return records
    .map((r) => r.value)
    .filter((v) => (v['data'] as EntityDocument | undefined)?.['id'] === id)
    .map((v) => String(v['topic']))
    .filter((t) => t.includes('.record-'))
    .sort();
}

describe('insert and update hooks', () => {
  test('[entity-t899] the repository hook, then the observer; a change of the record is what is checked and stored', async () => {
    const ticket = await tickets.insert({ title: '  Broken Saddle  ' });
    testMatch.same(names(), ['repo.beforeInsert', 'observer.beforeInsert', 'observer.afterInsert']);
    // The observer saw the repository's change, and its own (from an injected service) is stored.
    assert.equal(find('observer.beforeInsert')?.record['title'], 'Broken Saddle');
    assert.equal(ticket.slug, 'broken-saddle');
    assert.equal((await tickets.get(ticket.id)).slug, 'broken-saddle');
    testMatch.like(find('observer.beforeInsert')?.ctx, {
      entity: 'test.hooks.Ticket',
      isSystem: false,
    });
    assert.ok((find('observer.beforeInsert')?.ctx['fields'] as string[]).includes('title'));
    // The after hook sees the record as stored, with its system fields.
    testMatch.like(find('observer.afterInsert')?.record, {
      id: ticket.id,
      slug: 'broken-saddle',
      _revision: 1,
    });
  });

  test('[entity-t900] beforeUpdate gets the next and the current record and the changed fields; a write that changes nothing calls no afterUpdate', async () => {
    const ticket = await tickets.insert({ title: 'Flat tyre' });
    heard.length = 0;
    const updated = await tickets.update(ticket.id, { title: 'Flat front tyre' });
    assert.equal(updated.slug, 'flat-front-tyre');
    const before = find('observer.beforeUpdate');
    assert.ok(before !== undefined);
    assert.equal(before.current?.['title'], 'Flat tyre');
    assert.equal(before.record['title'], 'Flat front tyre');
    testMatch.same(before.ctx['fields'], ['title']);
    testMatch.like(find('observer.afterUpdate')?.record, { _revision: 2, slug: 'flat-front-tyre' });
    heard.length = 0;
    await tickets.update(ticket.id, { title: 'Flat front tyre' });
    testMatch.same(names(), ['observer.beforeUpdate']);
  });

  test('[entity-t901] a before hook that throws refuses the write: the error reaches the caller as it is, nothing is stored, no event, no after hook', async () => {
    throwing.add('beforeInsert');
    marks.set('beforeInsert', 'refused-insert');
    const error = await testTool.rejectionOf(tickets.insert({ title: 'Never' }));
    assert.ok(error instanceof TicketClosedError);
    testMatch.same(names(), ['repo.beforeInsert', 'observer.beforeInsert']);
    assert.equal(await markCol.get('refused-insert'), undefined);
    const found = await recordStores
      .get()
      .collection('tickets')
      .find({ where: [{ path: 'title', op: 'eq', values: ['Never'] }], isConsistent: true });
    assert.equal(found.length, 0);
  });

  test('[entity-t902] field errors of an observer join the 422 of the input pipeline', async () => {
    const error = await testTool.rejectionOf(tickets.insert({ title: 'refused' }));
    assert.ok(error instanceof ValidationError);
    assert.ok(error.leaves.some((l) => l instanceof TitleRefusedError));
    assert.ok(!names().includes('observer.afterInsert'));
  });

  test('[entity-t903] ctx.alongside writes with the record, and a write the store refuses leaves none of it', async () => {
    marks.set('beforeInsert', 'mark-a');
    const ticket = await tickets.insert({ title: 'Loose bell', code: 'T-1' });
    testMatch.like((await markCol.get('mark-a'))?.value, { at: 'beforeInsert' });
    marks.set('beforeInsert', 'mark-b');
    const error = await testTool.rejectionOf(tickets.insert({ title: 'Loose bell', code: 'T-1' }));
    assert.ok(error instanceof UniqueConflictError);
    assert.equal(await markCol.get('mark-b'), undefined);
    marks.clear();
    marks.set('beforeUpdate', 'mark-c');
    await tickets.update(ticket.id, { title: 'Loose rear bell' });
    testMatch.like((await markCol.get('mark-c'))?.value, { at: 'beforeUpdate' });
  });

  test('[entity-t904] an after hook that throws is logged and never fails the committed write', async () => {
    throwing.add('afterInsert');
    const lines = logger.$testCapture();
    const ticket = await tickets.insert({ title: 'Squeaky brake' });
    assert.equal((await tickets.get(ticket.id)).title, 'Squeaky brake');
    const line = lines.find(
      (l) => l.message === 'an after hook of a record failed; the write stays',
    );
    testMatch.like(line, { level: 'error' });
    testMatch.like(line?.fields, {
      entity: 'test.hooks.Ticket',
      id: ticket.id,
      hook: 'afterInsert',
      by: TicketObserver.name,
    });
  });
});

describe('trash, recover and remove hooks', () => {
  test('[entity-t905] beforeTrash runs in the transaction: a refusal keeps the record live with no event; a change of its copy is not stored', async () => {
    const closed = await tickets.insert({ title: 'Done', status: 'closed' });
    heard.length = 0;
    const error = await testTool.rejectionOf(tickets.trash(closed.id));
    assert.ok(error instanceof TicketClosedError);
    testMatch.same(names(), ['repo.beforeTrash']);
    assert.equal((await tickets.get(closed.id)).title, 'Done');
    testMatch.same(await eventsOf(closed.id), ['test.hooks.ticket.record-created']);

    const open = await tickets.insert({ title: 'Open' });
    heard.length = 0;
    marks.set('beforeTrash', `trash-${open.id}`);
    const trashId = await tickets.trash(open.id);
    testMatch.same(names(), ['repo.beforeTrash', 'observer.beforeTrash', 'observer.afterTrash']);
    testMatch.like(find('observer.beforeTrash')?.ctx, { isSystem: false, trashId });
    assert.equal(find('observer.beforeTrash')?.record['_trashId'], undefined);
    testMatch.like(find('observer.afterTrash')?.record, { _trashId: trashId, title: 'Open' });
    assert.ok((await markCol.get(`trash-${open.id}`)) !== undefined);
    assert.equal(await tickets.findTrashId(open.id), trashId);
  });

  test('[entity-t906] recover hooks get the trashed record before and the live one after', async () => {
    const ticket = await tickets.insert({ title: 'Back again' });
    const trashId = await tickets.trash(ticket.id);
    heard.length = 0;
    assert.equal(await tickets.recover(trashId), 1);
    testMatch.same(names(), ['observer.beforeRecover', 'observer.afterRecover']);
    testMatch.like(find('observer.beforeRecover')?.record, { _trashId: trashId });
    testMatch.like(find('observer.beforeRecover')?.ctx, { isSystem: false, trashId });
    assert.equal(find('observer.afterRecover')?.record['_trashId'], undefined);
  });

  test('[entity-t907] a refused recover brings nothing back', async () => {
    const ticket = await tickets.insert({ title: 'Stays away' });
    const trashId = await tickets.trash(ticket.id);
    throwing.add('beforeRecover');
    const error = await testTool.rejectionOf(tickets.recover(trashId));
    assert.ok(error instanceof TicketClosedError);
    assert.equal(await tickets.findTrashId(ticket.id), trashId);
    assert.ok(!names().includes('observer.afterRecover'));
  });

  test('[entity-t908] remove hooks run for a caller and, as the system, for the trash purge', async () => {
    const kept = await tickets.insert({ title: 'Kept' });
    throwing.add('beforeRemove');
    const error = await testTool.rejectionOf(tickets.remove(kept.id));
    assert.ok(error instanceof TicketClosedError);
    assert.equal((await tickets.get(kept.id)).title, 'Kept');
    throwing.clear();
    heard.length = 0;
    await tickets.remove(kept.id);
    testMatch.same(names(), ['observer.beforeRemove', 'observer.afterRemove']);
    testMatch.like(find('observer.afterRemove')?.ctx, { isSystem: false });
    assert.equal(find('observer.afterRemove')?.ctx['trashId'], undefined);

    const old = await tickets.insert({ title: 'Old' });
    const trashId = await tickets.trash(old.id);
    heard.length = 0;
    await tickets.purgeTrash(new Date(Date.now() + 60_000));
    const removed = heard.filter((h) => h.record['id'] === old.id);
    testMatch.same(
      removed.map((h) => h.at),
      ['observer.beforeRemove', 'observer.afterRemove'],
    );
    testMatch.like(removed[0]?.ctx, { isSystem: true, trashId });
  });
});

describe('@EntityObserver', () => {
  test('[entity-t909] refuses a class that is not an entity', () => {
    class Plain {
      readonly name = 'plain';
    }
    const error = testTool.codeOf(() => {
      @EntityObserver(Plain)
      class PlainObserver {
        afterInsert(): void {
          heard.push({ at: 'plain.afterInsert', record: {}, ctx: {} });
        }
      }
      return PlainObserver;
    });
    assert.equal(error, 'leyyo.entity.observer-not-entity');
  });
});
