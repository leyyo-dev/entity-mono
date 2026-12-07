import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  AUTH_CLAIMS,
  CALL_REQUEST,
  callScope,
  container,
  Field,
  inject,
  Injectable,
  Output,
  provider,
} from '@leyyo/core';
import { Get, HttpList, Post } from '@leyyo/common-http';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  entitySchema,
  queryFilters,
  Repo,
  repositories,
  type EntityDocument,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import {
  Authenticate,
  AuthorizeQuery,
  AuthorizeRecord,
  Boundary,
  PlainSecurityProvider,
  recordAccess,
  SecuritySetup,
  type AuthScheme,
  type RecordSubject,
} from '@leyyo/security';
import { securityEntity } from '@leyyo/security-entity';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

// The record rules of a whole service set up once: `securityEntity.install()` and the security
// provider that gives the subject, which can be set only once in a process, so they have a file
// of their own.

/** The branches of the callers, as the IAM of the product would give them. */
const BRANCHES: Record<string, string[]> = {
  'defne-yildirim': ['velo-istanbul'],
  'lena-fischer': ['velo-berlin'],
};

const sub = (): string => {
  const claims = callScope()?.find(AUTH_CLAIMS);
  return typeof claims?.['sub'] === 'string' ? claims['sub'] : '';
};

/** The IAM client of the service, standing in for the product's: the caller as a subject. */
const iam = {
  subject: (): RecordSubject => ({ user: sub(), boundaries: [{ branch: BRANCHES[sub()] ?? [] }] }),
};

/** The scheme of a bare @Authenticate() (jwt): the claims are the JSON after `Bearer `. */
const jwt: AuthScheme = {
  extract: (ctx) => ctx.find(CALL_REQUEST)?.headers['authorization']?.slice('Bearer '.length),
  verify: (credential, ctx) => {
    ctx.set(AUTH_CLAIMS, JSON.parse(credential) as Record<string, unknown>);
  },
};

/** The security provider of the service: the caller's branches, from its IAM. */
class WorkshopSecurityProvider extends PlainSecurityProvider {
  static override create(name?: string): SecuritySetup<WorkshopSecurityProvider> {
    return new SecuritySetup(name, (o, n) => new WorkshopSecurityProvider(n, o.security));
  }

  override recordSubject(): RecordSubject {
    return iam.subject();
  }
}

let http: MemoryHttpProvider;

async function call(
  method: string,
  path: string,
  user: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const reply = await http.inject({
    method: method as 'GET',
    path: `/workshop${path}`,
    headers: { Authorization: `Bearer ${JSON.stringify({ sub: user })}` },
  });
  return { status: reply.status, body: (reply.body ?? {}) as Record<string, unknown> };
}

beforeAll(async () => {
  // Without a subject first: the start check below fails.
  PlainSecurityProvider.create().security({ schemes: { jwt } }).attach();
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: () => sub() || undefined });
  http = MemoryHttpProvider.create().http({ contextPath: 'workshop' }).attach();
});

afterAll(() => {
  provider.$testClear('security');
  httpServer.$testReset();
  provider.$testClear('http-server');
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  queryFilters.$testReset();
  entitySchema.$testReset();
  recordAccess.$testReset();
});

describe('record rules of a service', () => {
  test('[entity-t491] a boundary marker, the install and a list of @AuthorizeQuery read only the branches of the caller (site card record-rules)', async () => {
    // leyyo-sample-start: entity#8
    @Entity('velo.workshop.RepairTicket')
    class RepairTicket {
      @Field('leyyo.core.PlainText')
      @Boundary('branch')
      branchId!: string;
    }
    // leyyo-sample-end

    @Injectable()
    class RepairTicketRepo extends Repo {
      constructor() {
        super(RepairTicket, { collection: 'repair_tickets' });
      }
    }

    @Controller()
    @Authenticate()
    class RepairTicketController {
      private readonly tickets = inject(RepairTicketRepo);

      // leyyo-sample-start: entity#10
      @Get('/repair-tickets')
      @AuthorizeQuery('see')
      @Output(HttpList.type(RepairTicket))
      list() {
        return this.tickets.list();
      }
      // leyyo-sample-end

      @Post('/repair-tickets/elsewhere')
      @AuthorizeRecord('create')
      @Output(RepairTicket)
      async elsewhere(): Promise<EntityDocument> {
        return this.tickets.insert({ branchId: 'velo-berlin' });
      }
    }

    // Without the install and a subject, a rule of the registry fails at start.
    assert.equal(
      testTool.codeOf(() => {
        recordAccess.verify();
      }),
      'leyyo.security.provider.missing-hook',
    );
    provider.$testClear('security');
    // leyyo-sample-start: entity#9
    securityEntity.install();
    WorkshopSecurityProvider.create().security({ schemes: { jwt } }).attach();
    // leyyo-sample-end
    recordAccess.verify();
    const tickets = container.get(RepairTicketRepo);
    for (const branchId of ['velo-istanbul', 'velo-istanbul', 'velo-berlin']) {
      await tickets.insert({ branchId });
    }
    httpServer.mount({ controllers: [RepairTicketController] });
    const mine = await call('GET', '/repair-tickets', 'defne-yildirim');
    assert.equal(mine.status, 200);
    testMatch.same(
      (mine.body['items'] as { branchId: string }[]).map((t) => t.branchId),
      ['velo-istanbul', 'velo-istanbul'],
    );
    testMatch.like(mine.body['pagination'], { total: 2 });
    const theirs = await call('GET', '/repair-tickets', 'lena-fischer');
    testMatch.same(
      (theirs.body['items'] as { branchId: string }[]).map((t) => t.branchId),
      ['velo-berlin'],
    );
    // A write out of the caller's reach is a 403.
    testMatch.like(await call('POST', '/repair-tickets/elsewhere', 'defne-yildirim'), {
      status: 403,
      body: { name: 'leyyo.entity.RecordOutOfReachError' },
    });
    testMatch.like(await call('POST', '/repair-tickets/elsewhere', 'lena-fischer'), {
      status: 201,
      body: { branchId: 'velo-berlin' },
    });
  });
});
