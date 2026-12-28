import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { AUTH_CLAIMS, CALL_REQUEST, callScope, Field, provider } from '@leyyo/core';
import { HttpApi } from '@leyyo/common-http';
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
import { EntityApi, EntityController, type RevisionInput, type IdInput } from '@leyyo/entity-http';
import {
  Authenticate,
  AuthorizeRecord,
  Boundary,
  Classification,
  ContainsRecord,
  Owner,
  Parent,
  PlainSecurityProvider,
  recordAccess,
  SecuritySetup,
  type RecordSubject,
} from '@leyyo/security';
import { securityEntity } from '@leyyo/security-entity';
import { Controller, httpServer, MemoryHttpProvider } from '@leyyo/server';

// The record rules of `@leyyo/security` on the write routes of an entity, applied by
// `securityEntity.install()` of `@leyyo/security-entity` (lists and reports by `@AuthorizeQuery`,
// the rest by `@AuthorizeRecord`).

@Entity('test.http.Doc', { mode: 'current' })
class Doc {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  title!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Owner()
  ownerId?: string;
  @Field('leyyo.core.PlainText | undefined')
  @Classification()
  level?: string;
  @Field('leyyo.core.PlainText | undefined')
  @Boundary('location')
  locationId?: string;
  @Field('leyyo.core.PlainText | undefined')
  @Parent()
  folderId?: string;
}

@Entity('test.http.Folder', { mode: 'current' })
@ContainsRecord(() => Doc)
class Folder {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText | undefined')
  @Owner()
  ownerId?: string;
}

class DocRepo extends Repo {
  constructor() {
    super(Doc, { collection: 'docs', ids: 'given' });
  }
}

class FolderRepo extends Repo {
  constructor() {
    super(Folder, { collection: 'folders', ids: 'given' });
  }
}

@HttpApi('/docs')
class DocApi extends EntityApi(Doc) {}

@Controller()
@Authenticate()
class DocController extends EntityController(DocApi, Doc) {
  @AuthorizeRecord('update')
  override patch(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
    return super.patch(input);
  }

  @AuthorizeRecord('update')
  override replace(input: RevisionInput & EntityDocument): Promise<EntityDocument> {
    return super.replace(input);
  }

  @AuthorizeRecord('delete')
  override remove(input: IdInput): Promise<void> {
    return super.remove(input);
  }

  @AuthorizeRecord('create')
  override create(input: EntityDocument): Promise<EntityDocument> {
    return super.create(input);
  }
}

let http: MemoryHttpProvider;
let docs: DocRepo;
let folders: FolderRepo;
/** The permissions the security provider grants in the test that runs. */
let granted: string[] = [];

/** The security provider of the test: the subjects below and the permissions of `granted`. */
class DocSecurityProvider extends PlainSecurityProvider {
  static override create(name?: string): SecuritySetup<DocSecurityProvider> {
    return new SecuritySetup(name, (o, n) => new DocSecurityProvider(n, o.security));
  }

  override recordSubject(): RecordSubject | 'none' {
    return SUBJECTS[sub() ?? ''] ?? 'none';
  }

  override hasPermission(action: string): boolean {
    return granted.includes(action);
  }
}

/** The callers as the record rules see them: an ACL token each, one location, two levels. */
const SUBJECTS: Record<string, RecordSubject> = {
  u1: {
    user: 'u1',
    tokens: ['t1'],
    classifications: ['public'],
    boundaries: [{ location: ['l1'] }],
  },
  u2: {
    user: 'u2',
    tokens: ['t2'],
    classifications: ['public'],
    boundaries: [{ location: ['l1'] }],
  },
};

const sub = (): string | undefined => {
  const claims = callScope()?.find(AUTH_CLAIMS);
  return typeof claims?.['sub'] === 'string' ? claims['sub'] : undefined;
};

async function call(
  method: string,
  path: string,
  user: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const reply = await http.inject({
    method: method as 'GET',
    path: `/shop/docs${path}`,
    ...(body === undefined ? {} : { body }),
    headers: { Authorization: `Bearer ${JSON.stringify({ sub: user })}` },
  });
  return { status: reply.status, body: (reply.body ?? {}) as Record<string, unknown> };
}

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ user: sub });
  docs = new DocRepo();
  folders = new FolderRepo();
  securityEntity.install();
  DocSecurityProvider.create()
    .security({
      // The claims are the JSON after `Bearer `.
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
  http = MemoryHttpProvider.create().http({ contextPath: 'shop' }).attach();
  httpServer.mount({ controllers: [DocController] });
});

/** The records of every test: d1 of u2 denied to u1, d2 of u2 open to everyone. */
const seed = async () => {
  for (const id of ['d1', 'd2', 'd9']) {
    await docs.remove(id).catch(() => undefined);
  }
  for (const id of ['f1', 'f2']) {
    await folders.remove(id).catch(() => undefined);
  }
  const doc = { title: 'x', ownerId: 'u2', level: 'public', locationId: 'l1' };
  await docs.insert({ id: 'd1', ...doc });
  await docs.setInternal('d1', '_auth', { denyTokens: ['t1'] });
  await docs.insert({ id: 'd2', ...doc });
  await folders.insert({ id: 'f1', ownerId: 'u2' });
  await folders.setInternal('f1', '_auth', { denyTokens: ['t1'] });
  await folders.insert({ id: 'f2', ownerId: 'u2' });
};

afterEach(() => {
  granted = [];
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

describe('record rules on writes', () => {
  test('[entity-t484] a caller the ACL hides a record from cannot patch, replace or delete it (404)', async () => {
    await seed();
    testMatch.like(await call('PATCH', '/d1', 'u1', { title: 'mine' }), { status: 404 });
    testMatch.like(
      await call('PUT', '/d1', 'u1', { title: 'mine', ownerId: 'u2', level: 'public' }),
      { status: 404 },
    );
    testMatch.like(await call('DELETE', '/d1', 'u1'), { status: 404 });
    testMatch.like(await docs.find('d1'), { title: 'x', _revision: 2 });
    // The owner is never denied.
    testMatch.like(await call('PATCH', '/d1', 'u2', { title: 'own' }), {
      status: 200,
      body: { title: 'own' },
    });
    testMatch.like(await call('DELETE', '/d1', 'u2'), { status: 204 });
  });

  test('[entity-t485] the record markers are not writable for a caller without set-marker', async () => {
    await seed();
    for (const change of [{ ownerId: 'u1' }, { level: 'secret' }, { locationId: 'l2' }]) {
      testMatch.like(await call('PATCH', '/d2', 'u1', change), {
        status: 400,
        body: { name: 'leyyo.entity.FieldNotWritableError' },
      });
    }
    testMatch.like(await call('PATCH', '/d2', 'u1', { title: 'shared' }), { status: 200 });
    testMatch.like(await docs.find('d2'), {
      title: 'shared',
      ownerId: 'u2',
      level: 'public',
      locationId: 'l1',
    });
  });

  test('[entity-t486] set-marker opens them, inside the reach of the caller', async () => {
    await seed();
    granted = ['set-marker'];
    testMatch.like(await call('PATCH', '/d2', 'u1', { ownerId: 'u1' }), {
      status: 200,
      body: { ownerId: 'u1' },
    });
    // Out of the caller's boundaries: refused even with the permission.
    testMatch.like(await call('PATCH', '/d2', 'u1', { locationId: 'l2' }), {
      status: 403,
      body: { name: 'leyyo.entity.RecordOutOfReachError' },
    });
  });

  test('[entity-t487] an insert gets the caller as its owner; another owner needs set-marker', async () => {
    await seed();
    testMatch.like(
      await call('POST', '', 'u1', { id: 'd9', title: 'n', level: 'public', locationId: 'l1' }),
      { status: 201, body: { ownerId: 'u1' } },
    );
    testMatch.like(
      await call('POST', '', 'u1', { id: 'd8', title: 'n', ownerId: 'u2', locationId: 'l1' }),
      { status: 400, body: { name: 'leyyo.entity.FieldNotWritableError' } },
    );
    assert.equal(await docs.find('d8'), undefined);
  });

  test('[entity-t488] an insert outside the boundaries or classifications of the caller is refused', async () => {
    await seed();
    for (const outside of [{ locationId: 'l2' }, { level: 'secret', locationId: 'l1' }]) {
      testMatch.like(await call('POST', '', 'u1', { id: 'd8', title: 'n', ...outside }), {
        status: 403,
        body: { name: 'leyyo.entity.RecordOutOfReachError' },
      });
    }
    assert.equal(await docs.find('d8'), undefined);
  });

  test('[entity-t489] an insert under a parent the caller may not see is refused like a missing one', async () => {
    await seed();
    const doc = { title: 'n', level: 'public', locationId: 'l1' };
    testMatch.like(await call('POST', '', 'u1', { id: 'd8', ...doc, folderId: 'f1' }), {
      status: 422,
      body: { name: 'leyyo.entity.RelationNotFoundError' },
    });
    testMatch.like(await call('POST', '', 'u1', { id: 'd8', ...doc, folderId: 'f2' }), {
      status: 201,
      body: { folderId: 'f2' },
    });
  });

  test('[entity-t490] a job without a caller writes the markers as the system', async () => {
    await seed();
    testMatch.like(await docs.update('d2', { ownerId: 'u3', locationId: 'l9' }), {
      ownerId: 'u3',
      locationId: 'l9',
    });
  });
});
