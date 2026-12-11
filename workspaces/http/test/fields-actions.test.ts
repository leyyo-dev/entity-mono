import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { AUTH_CLAIMS, CALL_REQUEST, Field, provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { HttpApi } from '@leyyo/common-http';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  entitySchema,
  InList,
  queryFilters,
  RecordActionDeniedError,
  Repo,
  repositories,
  type EntityDocument,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { EntityApi, EntityController } from '@leyyo/entity-http';
import {
  SecurityProvider,
  SecuritySetup,
  type SecurityOptions,
  type SecuritySetupOptions,
} from '@leyyo/security';
import type { ProviderFactory } from '@leyyo/core';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

@Entity('test.http.fields.Invoice', { mode: 'current', actions: ['share'] })
class Invoice {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InList()
  number!: string;
  @Field('leyyo.core.PlainText')
  @InList()
  status!: string;
  @Field('leyyo.core.PlainText')
  note!: string;
  @Field('object | undefined')
  customer?: { name: string; city: string };
}

class InvoiceRepo extends Repo<Invoice> {
  constructor() {
    super(Invoice, { collection: 'invoices' });
  }

  // An approved invoice is not changed any more.
  protected override actionsOf(doc: Invoice, allowed: readonly string[]): readonly string[] {
    return doc.status === 'approved' ? allowed.filter((a) => a !== 'update') : allowed;
  }
}

@HttpApi('/invoices')
class InvoiceApi extends EntityApi(Invoice) {}

@Controller()
class InvoiceController extends EntityController(InvoiceApi, Invoice) {}

/** The same invoices, read only: no create route. */
@HttpApi('/invoice-reads')
class InvoiceReadApi extends EntityApi(Invoice, { except: ['create', 'clone'] }) {}

@Controller()
class InvoiceReadController extends EntityController(InvoiceReadApi, Invoice) {}

/** An action the security provider refuses on every type; none by default. */
let deniedAction: string | undefined;

/**
 * A security provider that grants every permission on the type (but `deniedAction`), so the
 * record rules decide.
 */
class GrantAllSecurityProvider extends SecurityProvider<undefined> {
  readonly native = undefined;

  static create(): SecuritySetup<GrantAllSecurityProvider> {
    const factory: ProviderFactory<GrantAllSecurityProvider, SecuritySetupOptions> = (o, n) =>
      new GrantAllSecurityProvider(n, o.security);
    return new SecuritySetup(undefined, factory);
  }

  protected constructor(name: string | undefined, options: SecurityOptions | undefined) {
    super('grant-all', name, options);
  }

  override hasPermission(action: string): boolean {
    return action !== deniedAction;
  }
}

let http: MemoryHttpProvider;
let invoices: InvoiceRepo;
let draft: EntityDocument;
let approved: EntityDocument;

async function call(path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const reply = await http.inject({ method: 'GET', path: `/shop/invoices${path}` });
  return { status: reply.status, body: (reply.body ?? {}) as Record<string, unknown> };
}

const items = (body: Record<string, unknown>): EntityDocument[] =>
  body['items'] as EntityDocument[];

beforeAll(async () => {
  GrantAllSecurityProvider.create()
    .security({
      schemes: {
        jwt: {
          extract: (ctx) =>
            ctx.find(CALL_REQUEST)?.headers['authorization']?.slice('Bearer '.length),
          verify: (credential, ctx) => {
            ctx.set(AUTH_CLAIMS, JSON.parse(credential) as Record<string, unknown>);
          },
        },
      },
    })
    .attach();
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1' });
  invoices = new InvoiceRepo();
  await entitySchema.apply();
  draft = await invoices.insert({
    number: 'A-1',
    status: 'draft',
    note: 'long text',
    customer: { name: 'Acme', city: 'Izmir' },
  });
  approved = await invoices.insert({
    number: 'A-2',
    status: 'approved',
    note: 'more text',
    customer: { name: 'Globex', city: 'Bursa' },
  });
  http = MemoryHttpProvider.create().http({ contextPath: 'shop' }).attach();
  httpServer.mount({ controllers: [InvoiceController, InvoiceReadController] });
});

afterAll(() => {
  provider.$testClear('security');
  httpServer.$testReset();
  provider.$testClear('http-server');
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('fields', () => {
  test('[entity-t544] a list without fields sends the @InList fields with id; * sends the whole record', async () => {
    const plain = await call('?limit=10');
    testMatch.same(
      items(plain.body).map((i) => Object.keys(i).sort()),
      [
        ['id', 'number', 'status'],
        ['id', 'number', 'status'],
      ],
    );
    const whole = await call('?limit=10&fields=*');
    testMatch.like(items(whole.body)[0], {
      note: 'long text',
      customer: { name: 'Acme' },
      createdBy: { user: { id: 'u1', name: 'u1' } },
      _revision: 1,
    });
  });

  test('[entity-t545] fields names the paths, system fields too; a read by id is whole without it', async () => {
    const cut = await call('?limit=10&fields=customer.city,createdBy,_revision');
    assert.equal(cut.status, 200, JSON.stringify(cut.body));
    testMatch.same(items(cut.body)[0], {
      id: draft['id'],
      customer: { city: 'Izmir' },
      createdBy: { user: { id: 'u1', name: 'u1' } },
      _revision: 1,
    });
    const one = await call(`/${String(draft['id'])}`);
    testMatch.like(one.body, { note: 'long text', customer: { name: 'Acme', city: 'Izmir' } });
    const oneCut = await call(`/${String(draft['id'])}?fields=number`);
    testMatch.same(oneCut.body, { id: draft['id'], number: 'A-1' });
  });

  test('[entity-t546] a path the entity has not, an index or a hidden field is refused (422)', async () => {
    for (const fields of [
      'unknown',
      'customer[0].name',
      '_trashId',
      '_schema',
      'createdBy.other',
    ]) {
      const reply = await call(`?fields=${encodeURIComponent(fields)}`);
      assert.equal(reply.status, 422, fields);
      testMatch.like(reply.body, { name: 'leyyo.entity.FilterFieldError' });
    }
  });
});

describe('actions', () => {
  afterEach(() => {
    queryFilters.$testReset();
  });

  test('[entity-t547] actions=true sends what the caller may do with each record, narrowed by its state', async () => {
    const plain = await call('?limit=10');
    assert.equal(items(plain.body)[0]?.['_actions'], undefined);
    const reply = await call('?limit=10&actions=true');
    testMatch.same(
      items(reply.body).map((i) => i['_actions']),
      [
        ['update', 'delete', 'share'],
        ['delete', 'share'],
      ],
    );
    const one = await call(`/${String(approved['id'])}?actions=true&fields=number`);
    testMatch.same(one.body, { id: approved['id'], number: 'A-2', _actions: ['delete', 'share'] });
    // The same state rule refuses the write.
    await assert.rejects(
      invoices.update(approved['id'] as string, { note: 'x' }),
      RecordActionDeniedError,
    );
  });

  test('[entity-t548] the record rules of each action are asked once and matched on the records, also on paths fields leaves out', async () => {
    const asked: (string | undefined)[] = [];
    queryFilters.use(({ action }) => {
      asked.push(action);
      return action === 'delete'
        ? [{ path: 'customer.city', op: 'eq', values: ['Bursa'] }]
        : undefined;
    });
    const reply = await call('?limit=10&actions=true');
    testMatch.same(
      items(reply.body).map((i) => i['_actions']),
      [
        ['update', 'share'],
        ['delete', 'share'],
      ],
    );
    // The list itself and one ask per action.
    testMatch.same([...asked].sort(), [undefined, 'delete', 'share', 'update'].sort());
    // `customer` was read for the rule, not sent.
    assert.equal(items(reply.body)[0]?.['customer'], undefined);
  });
});

describe('list actions', () => {
  afterEach(() => {
    deniedAction = undefined;
  });

  test('[entity-t852] actions=true adds the list-level actions next to pagination: create for a caller holding it', async () => {
    const plain = await call('?limit=10');
    assert.equal(plain.body['actions'], undefined);
    const reply = await call('?limit=10&actions=true');
    testMatch.same(reply.body['actions'], ['create']);
    // The records keep their own actions, never create or clone.
    assert.ok(items(reply.body).every((i) => !(i['_actions'] as string[]).includes('create')));
    const filtered = await http.inject({
      method: 'POST',
      path: '/shop/invoices/filter?limit=10&actions=true',
      body: {},
    });
    testMatch.same((filtered.body as Record<string, unknown>)['actions'], ['create']);
    const unasked = await http.inject({ method: 'POST', path: '/shop/invoices/filter', body: {} });
    assert.equal((unasked.body as Record<string, unknown>)['actions'], undefined);
  });

  test('[entity-t853] no create without the type permission or without the create route', async () => {
    deniedAction = 'create';
    testMatch.same((await call('?limit=10&actions=true')).body['actions'], []);
    deniedAction = undefined;
    const reads = await http.inject({
      method: 'GET',
      path: '/shop/invoice-reads?limit=10&actions=true',
    });
    assert.equal(reads.status, 200);
    testMatch.same((reads.body as Record<string, unknown>)['actions'], []);
  });
});

describe('raw', () => {
  test('[entity-t549] GET /:id/raw sends the record as stored: ids, the repository fields, a trashed record too', async () => {
    const reply = await call(`/${String(draft['id'])}/raw`);
    assert.equal(reply.status, 200);
    testMatch.like(reply.body, {
      id: draft['id'],
      note: 'long text',
      customer: { name: 'Acme', city: 'Izmir' },
      createdBy: { user: 'u1' },
      _revision: 1,
    });
    const gone = await invoices.insert({ number: 'A-3', status: 'draft', note: 'x' });
    await invoices.trash(gone.id);
    const trashed = await call(`/${gone.id}/raw`);
    assert.equal(typeof trashed.body['_trashId'], 'string');
    assert.equal((await call('/nope/raw')).status, 404);
  });
});

describe('trash', () => {
  test('[entity-t787] GET /trash sends a page of the trash, the last deleted first: the trash id, when and who, the record cut by fields', async () => {
    const one = await invoices.insert({ number: 'T-1', status: 'draft', note: 'first' });
    const two = await invoices.insert({ number: 'T-2', status: 'draft', note: 'second' });
    const firstTrash = await invoices.trash(one.id);
    await new Promise((r) => setTimeout(r, 5));
    const secondTrash = await invoices.trash(two.id);
    const reply = await call('/trash?limit=2');
    assert.equal(reply.status, 200);
    // The invoice of the raw test went to the trash first.
    testMatch.like(reply.body, {
      items: [
        {
          trashId: secondTrash,
          isCascaded: false,
          deletedBy: { user: { id: 'u1' } },
          record: { id: two.id, number: 'T-2', status: 'draft' },
        },
        {
          trashId: firstTrash,
          isCascaded: false,
          deletedBy: { user: { id: 'u1' } },
          record: { id: one.id, number: 'T-1', status: 'draft' },
        },
      ],
      pagination: { limit: 2, offset: 0, total: 3 },
    });
    const [first] = items(reply.body);
    assert.equal(typeof first?.['deletedAt'], 'string');
    // A list without fields sends the @InList fields; `fields` cuts the record like a list.
    assert.equal((first?.['record'] as EntityDocument)['note'], undefined);
    const cut = await call('/trash?limit=1&fields=note');
    testMatch.same(items(cut.body)[0]?.['record'], { id: two.id, note: 'second' });
    assert.equal(
      (await http.inject({ method: 'POST', path: `/shop/invoices/${one.id}/recover` })).status,
      204,
    );
    testMatch.like((await call('/trash')).body, { pagination: { total: 2 } });
  });
});
