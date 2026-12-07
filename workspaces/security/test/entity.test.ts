import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import {
  AUTH_CLAIMS,
  compileHandler,
  config,
  Container,
  defineEndpoint,
  defineHost,
  Field,
  Output,
  PipelineSettings,
  provider,
} from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import {
  Entity,
  entitySchema,
  queryFilters,
  Repo,
  repositories,
  type QueryUse,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Authenticate,
  AuthorizeQuery,
  AuthorizeRecord,
  Owner,
  PlainSecurityProvider,
  recordAccess,
  SecuritySetup,
  type RecordSubject,
} from '@leyyo/security';
import { securityEntity } from '@leyyo/security-entity';

const hostDef = defineHost({ fqn: 'security-entity-test.Api', context: 'http' });
const Api = hostDef.factory(() => hostDef.decorate());
const getDef = defineEndpoint<string>({ fqn: 'security-entity-test.Get', context: 'http' });
const Get = getDef.factory((path: string) => getDef.decorate(path));

/** The security provider of the test: the caller is the user of the token, with no ACL token. */
class NoteSecurityProvider extends PlainSecurityProvider {
  static override create(name?: string): SecuritySetup<NoteSecurityProvider> {
    return new SecuritySetup(name, (o, n) => new NoteSecurityProvider(n, o.security));
  }

  // Own records and open ones.
  override recordSubject(): RecordSubject {
    return { user: 'u1' };
  }
}

@Entity('security-entity-test.Note', { mode: 'current' })
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Owner()
  owner!: string;
  @Field('object')
  acl?: { allowTokens?: string[] };
}

class NoteRepo extends Repo {
  constructor() {
    super(Note, { collection: 'notes', ids: 'given' });
  }
}

let notes: NoteRepo;

@Api()
@Authenticate()
class NoteApi {
  @Get('/notes')
  @AuthorizeQuery('see')
  @Output('string')
  async list(): Promise<string> {
    const page = await notes.list({}, { limit: 1, isConsistent: true });
    return `${page.items.map((n) => String(n['id'])).join(',')}/${String(page.pagination.total)}`;
  }

  @Get('/notes/:id')
  @AuthorizeRecord('see')
  @Output('string')
  async one(): Promise<string> {
    return (await notes.find('n2'))?.['id'] === undefined ? 'hidden' : 'found';
  }

  @Get('/notes/:id/write')
  @AuthorizeRecord('update')
  @Output('string')
  async write(): Promise<string> {
    // A write of `@leyyo/entity` asks with `write`.
    const use: QueryUse = 'write';
    const answer = await queryFilters.ask({ cls: Note, entity: 'security-entity-test.Note', use });
    return answer === undefined ? 'open' : 'filtered';
  }

  @Get('/notes/n1/update')
  @AuthorizeRecord('update')
  @Output('string')
  async updateOwn(): Promise<string> {
    const note = await notes.update('n1', { acl: { allowTokens: ['x', 'y'] } });
    return String(note._revision);
  }

  @Get('/notes/n2/update')
  @AuthorizeRecord('update')
  @Output('string')
  async updateHidden(): Promise<string> {
    await notes.update('n2', { acl: { allowTokens: ['y'] } });
    return 'updated';
  }

  @Get('/notes/n2/trash')
  @AuthorizeRecord('update')
  @Output('string')
  async trashHidden(): Promise<string> {
    await notes.trash('n2');
    return 'trashed';
  }

  @Get('/notes/n2/remove')
  @AuthorizeRecord('update')
  @Output('string')
  async removeHidden(): Promise<string> {
    await notes.remove('n2');
    return 'removed';
  }

  @Get('/notes/out')
  @AuthorizeRecord('update')
  @Output('string')
  async insertOut(): Promise<string> {
    // No owner (the call has no entity user) and an ACL token the caller lacks.
    await notes.insert({ id: 'n9', acl: { allowTokens: ['x'] } });
    return 'inserted';
  }

  @Get('/notes/n1/out')
  @AuthorizeRecord('update')
  @Output('string')
  async moveOut(): Promise<string> {
    await notes.update('n3', { owner: 'u2' });
    return 'moved';
  }

  @Get('/notes/other-owner')
  @AuthorizeRecord('update')
  @Output('string')
  async insertForOther(): Promise<string> {
    await notes.insert({ id: 'n8', owner: 'u2' });
    return 'inserted';
  }

  @Get('/all')
  @Output('string')
  async all(): Promise<string> {
    return String((await notes.list({}, { isConsistent: true })).pagination.total);
  }
}

function run(member: string, sub: string) {
  return compileHandler(NoteApi, member, {
    container: new Container({ classes: [NoteApi] }),
    pipeline: new PipelineSettings(),
  }).invoke({ sub });
}

beforeAll(async () => {
  // The ACL of the records is in a declared field here; `_auth` by default.
  config.load({
    sources: [
      {
        name: 'env',
        keys: () => ['SECURITY_RECORD_ALLOW_TOKENS'],
        get: (key) => (key === 'SECURITY_RECORD_ALLOW_TOKENS' ? 'acl.allowTokens' : undefined),
      },
    ],
  });
  await MemoryRecordStore.create().attach().connect();
  await CacheMemory.create().configure({ prefix: 'security-entity' }).attach().connect();
  notes = new NoteRepo();
  await notes.insert({ id: 'n1', owner: 'u1', acl: { allowTokens: ['x'] } });
  await notes.insert({ id: 'n2', owner: 'u2', acl: { allowTokens: ['x'] } });
  await notes.insert({ id: 'n3', owner: 'u1' });
  securityEntity.install();
  // The claims of the call are its raw input.
  NoteSecurityProvider.create()
    .security({
      defaultSchemes: ['test'],
      schemes: {
        test: {
          extract: () => 'test',
          verify: (_credential, ctx) => {
            ctx.set(AUTH_CLAIMS, (ctx.raw as Record<string, unknown> | undefined) ?? {});
          },
        },
      },
    })
    .attach();
});

afterAll(() => {
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  queryFilters.$testReset();
  entitySchema.$testReset();
  recordAccess.$testReset();
  provider.$testClear('security');
});

describe('record rules on repositories', () => {
  test('[entity-t497] a list of @AuthorizeQuery reads only what the caller may see, paged', async () => {
    testMatch.like(await run('list', 'u1'), { ok: true, body: 'n1/2' });
    testMatch.like(await run('all', 'u1'), { ok: true, body: '3' });
  });

  test('[entity-t498] a read of @AuthorizeRecord does not find a record the caller may not see', async () => {
    testMatch.like(await run('one', 'u1'), { ok: true, body: 'hidden' });
  });

  test('[entity-t499] installed once', () => {
    assert.throws(
      () => {
        securityEntity.install();
      },
      testMatch.error({ code: 'leyyo.security.record.applier-set' }),
    );
  });
});

describe('list indexes of the record ACL', () => {
  test('[entity-t500] every record collection gets a list index per token list of the config', () => {
    const notesPlan = entitySchema.plan().find((c) => c.collection === 'notes');
    const lists = (notesPlan?.indexes ?? []).filter((i) => i.isList === true);
    testMatch.same(
      lists.map((i) => i.fields),
      [['acl.allowTokens'], ['_auth.denyTokens'], ['_auth.inheritLineage'], ['_auth.lineage']],
    );
    testMatch.same(
      lists.map((i) => i.name),
      [
        'ix_notes_acl_allow_tokens',
        'ix_notes_auth_deny_tokens',
        'ix_notes_auth_inherit_lineage',
        'ix_notes_auth_lineage',
      ],
    );
  });

  test('[entity-t501] the plan text marks them as list indexes', () => {
    const text = entitySchema.format(entitySchema.plan());
    assert.match(text, /ix_notes_acl_allow_tokens +list \(acl\.allowTokens\)/);
    assert.match(text, /ix_notes_auth_lineage +list \(_auth\.lineage\)/);
  });
});

describe('record rules on writes', () => {
  test('[entity-t502] a write of @AuthorizeRecord is filtered with its action', async () => {
    testMatch.like(await run('write', 'u1'), { ok: true, body: 'filtered' });
  });
});

describe('record rules on writes through a repository', () => {
  test('[entity-t503] an update of a record the caller may act on is stored', async () => {
    testMatch.like(await run('updateOwn', 'u1'), { ok: true, body: '2' });
  });

  test('[entity-t504] an update, a trash and a remove of a hidden record do not find it', async () => {
    for (const member of ['updateHidden', 'trashHidden', 'removeHidden']) {
      testMatch.like(await run(member, 'u1'), {
        ok: false,
        status: 404,
        error: { name: 'RecordNotFoundError' },
      });
    }
    // Still there, unchanged, for a call without the rules.
    testMatch.like(await run('all', 'u1'), { ok: true, body: '3' });
  });

  test('[entity-t505] an insert outside the reach of the caller is refused and not stored', async () => {
    testMatch.like(await run('insertOut', 'u1'), {
      ok: false,
      status: 403,
      error: { name: 'RecordOutOfReachError' },
    });
    testMatch.like(await run('all', 'u1'), { ok: true, body: '3' });
  });

  test('[entity-t506] the caller cannot give a record to another owner', async () => {
    for (const member of ['moveOut', 'insertForOther']) {
      testMatch.like(await run(member, 'u1'), {
        ok: false,
        status: 400,
        error: { name: 'FieldNotWritableError', params: { fields: ['owner'] } },
      });
    }
    testMatch.like(await run('all', 'u1'), { ok: true, body: '3' });
  });
});
