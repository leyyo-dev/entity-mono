import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { HttpApi } from '@leyyo/common-http';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  entitySchema,
  EntityView,
  InList,
  Repo,
  repositories,
  Sortable,
  type EntityDocument,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { EntityApi, EntityController } from '@leyyo/entity-http';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

@EntityView('card', { fields: ['number'], orderBy: [{ name: 'number', direction: 'desc' }] })
@Entity('test.http.views.Ticket', { mode: 'current' })
class Ticket {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @InList()
  @Sortable()
  number!: string;
  @Field('leyyo.core.PlainText')
  @InList()
  status!: string;
}

class TicketRepo extends Repo<Ticket> {
  constructor() {
    super(Ticket, { collection: 'tickets' });
  }
}

@HttpApi('/tickets')
class TicketApi extends EntityApi(Ticket) {}

@Controller()
class TicketController extends EntityController(TicketApi, Ticket) {}

let http: MemoryHttpProvider;

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => 'u1' });
  const tickets = new TicketRepo();
  await entitySchema.apply();
  await tickets.insert({ number: 'T-1', status: 'open' });
  await tickets.insert({ number: 'T-2', status: 'closed' });
  http = MemoryHttpProvider.create().attach();
  httpServer.mount({ controllers: [TicketController] });
});

afterAll(() => {
  httpServer.$testReset();
  provider.$testClear('http-server');
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

const keysOf = (body: unknown): string[][] =>
  (body as { items: EntityDocument[] }).items.map((i) =>
    Object.keys(i)
      .filter((k) => !k.startsWith('_'))
      .sort(),
  );
const numbersOf = (body: unknown): unknown[] =>
  (body as { items: EntityDocument[] }).items.map((i) => i['number']);

describe('a view chosen by Prefer', () => {
  test('[entity-t770] Prefer: view=card reads its fields in its order and says it applied it', async () => {
    for (const request of [
      { method: 'GET' as const, path: '/tickets' },
      { method: 'POST' as const, path: '/tickets/filter', body: {} },
    ]) {
      const reply = await http.inject({ ...request, headers: { Prefer: 'view=card' } });
      assert.equal(reply.status, 200);
      testMatch.same(keysOf(reply.body), [
        ['id', 'number'],
        ['id', 'number'],
      ]);
      testMatch.same(numbersOf(reply.body), ['T-2', 'T-1']);
      assert.equal(reply.headers['Preference-Applied'], 'view=card');
      assert.ok(String(reply.headers['Vary']).includes('Prefer'));
    }
  });

  test('[entity-t771] an unknown view, or fields of the call, leave the view out', async () => {
    const unknown = await http.inject({
      method: 'GET',
      path: '/tickets',
      headers: { Prefer: 'view=wide' },
    });
    testMatch.same(keysOf(unknown.body), [
      ['id', 'number', 'status'],
      ['id', 'number', 'status'],
    ]);
    assert.equal(unknown.headers['Preference-Applied'], undefined);
    assert.ok(String(unknown.headers['Vary']).includes('Prefer'));
    const own = await http.inject({
      method: 'GET',
      path: '/tickets?fields=status',
      headers: { Prefer: 'view=card' },
    });
    testMatch.same(keysOf(own.body), [
      ['id', 'status'],
      ['id', 'status'],
    ]);
    assert.equal(own.headers['Preference-Applied'], undefined);
  });
});
