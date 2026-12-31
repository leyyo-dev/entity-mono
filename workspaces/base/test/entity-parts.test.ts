import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { asl, Field, fieldGuard, fieldsOf, Transitions, ValidationError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Derived,
  Entity,
  entityContext,
  entityMeta,
  EntityPart,
  entitySchema,
  EntityWorker,
  Enum,
  FieldNotWritableError,
  Filterable,
  FilterFieldError,
  Immutable,
  InvalidRefError,
  Relation,
  RelationNotFoundError,
  repositories,
  Sortable,
  StateTransitionDeniedError,
  Unique,
  UniqueConflictError,
  type EntityDocument,
  type Repo,
} from '@leyyo/entity';
import { EntityOutbox } from '@leyyo/entity/outbox';
import { drainOutbox, repoOf } from '@leyyo/entity/testing';
import type { Outbox } from '@leyyo/outbox';
import { recordStores } from '@leyyo/record';
import { applySchema, openStores, SETUP_TIMEOUT_MS, useStoreRun } from './stores.ts';

// The catalog package: it owns the entities and knows no part.

// leyyo-define:literal
const SideItems = ['left', 'right'] as const;

@Entity('test.parts.Zone', { mode: 'current' })
class Zone {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object | undefined')
  @Enum(SideItems, { inRef: true })
  side?: unknown;
}

@Entity('test.parts.Rating', { mode: 'current' })
class Rating {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('object | undefined')
  @Relation(() => Zone, { inRef: true })
  zone?: unknown;
}

@Entity('test.parts.Part', { isolation: ['tenant'], mode: 'current' })
class Part {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  name!: string;
}

// The packages of two other developers.

@EntityPart('test.parts.DoorEng', { of: Part, at: 'extensions.doorEng.data' })
class DoorEng {
  @Field('leyyo.core.Integer')
  @Filterable()
  @Sortable()
  widthCm!: number;
  @Field('object | undefined')
  @Relation(() => Rating)
  @Filterable()
  rating?: unknown;
  @Field('object[] | undefined')
  @Relation(() => Rating, { isMany: true, onDelete: 'mark' })
  others?: unknown;
  @Field('object | undefined')
  @Enum(SideItems)
  @Filterable()
  side?: unknown;
  @Field('leyyo.core.PlainText | undefined')
  @Unique()
  plate?: string;
  @Field('leyyo.core.PlainText | undefined')
  @Unique({ with: ['widthCm'] })
  slot?: string;
  @Field('leyyo.core.PlainText | undefined')
  @Immutable()
  maker?: string;
  @Field('leyyo.core.PlainText | undefined')
  @Transitions({ draft: ['done'], done: [] })
  state?: string;
  @Field('leyyo.core.Integer | undefined')
  @Derived((d) => (d['widthCm'] as number) * 10, { from: ['widthCm'] })
  widthMm?: number;
  @Field('leyyo.core.PlainText | undefined')
  @Derived((d) => `W${String(d['widthCm'])}`, { from: ['widthCm'], when: 'read' })
  label?: string;
}

@EntityPart('test.parts.Paint', { of: Part, at: 'extensions.paint.data' })
export class Paint {
  @Field('leyyo.core.PlainText')
  @Filterable({ isRegex: true })
  color!: string;
}

const NONE = '01900000-0000-7000-8000-000000000000';
const WIDTH = 'extensions.doorEng.data.widthCm';

let tenant = 't1';
let parts: Repo;
let ratings: Repo;
let zones: Repo;
let outbox: Outbox;
let worker: EntityWorker;
let closeStores: () => Promise<void>;
let fire: EntityDocument;
let smoke: EntityDocument;

useStoreRun();

/** The data of the door part of a record. */
const doorOf = (doc: EntityDocument): EntityDocument => {
  const extensions = doc['extensions'] as { doorEng: { data: EntityDocument } };
  return extensions.doorEng.data;
};
const door = (data: EntityDocument): EntityDocument => ({ extensions: { doorEng: { data } } });
const idOf = (doc: EntityDocument): string => doc['id'] as string;

beforeAll(async () => {
  closeStores = await openStores(['parts', 'ratings', 'zones', 'leyyo_broker_outbox'], 'parts');
  entityContext.use({ user: () => 'u1', isolation: { tenant: () => tenant } });
  zones = repoOf(Zone, { collection: 'zones', ids: 'given' });
  ratings = repoOf(Rating, { collection: 'ratings' });
  parts = repoOf(Part, { collection: 'parts' });
  await applySchema();
  worker = new EntityWorker({ batchSize: 2 });
  outbox = EntityOutbox.create('relay-parts')
    .configure({ handlers: [worker] })
    .attach();
  await zones.insert({ id: 'z1', side: { id: 'left' } });
  fire = await ratings.insert({ name: 'EI60', zone: { id: 'z1' } });
  smoke = await ratings.insert({ name: 'S200' });
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  await closeStores();
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('the definition with parts', () => {
  test('[entity-t1172] the fields of a part are fields of the entity under their paths', () => {
    entityMeta.verify([Part]);
    const { fields } = entityMeta.of(Part);
    testMatch.like(fields.get(WIDTH), {
      name: WIDTH,
      part: { cls: DoorEng, path: 'extensions.doorEng.data', name: 'widthCm' },
      flags: { isFilterable: true, isSortable: true },
    });
    testMatch.same(fields.get('extensions.doorEng.data.widthMm')?.derived?.from, [WIDTH]);
    testMatch.same(
      fieldsOf(Part)
        .map((f) => f.name)
        .filter((n) => n === 'extensions'),
      ['extensions'],
    );
    testMatch.same(
      entityMeta
        .graph([Part])
        .paths.map((p) => p.path)
        .sort(),
      [
        'extensions.doorEng.data.others',
        'extensions.doorEng.data.others.zone',
        'extensions.doorEng.data.rating',
        'extensions.doorEng.data.rating.zone',
      ],
    );
  });

  test('[entity-t1173] the indexes and the unique indexes are on the paths of the part', () => {
    testMatch.same(
      entitySchema.uniques(parts).map((u) => u.index.fields),
      [
        ['tenant.id', 'extensions.doorEng.data.plate'],
        ['tenant.id', 'extensions.doorEng.data.slot', WIDTH],
      ],
    );
    const plan = entitySchema.plan().find((c) => c.collection === 'parts');
    const paths = plan?.indexes.map((i) => i.fields.join(' ')) ?? [];
    for (const path of [
      `tenant.id ${WIDTH}`,
      'tenant.id extensions.doorEng.data.rating.id',
      'tenant.id extensions.doorEng.data.side.id',
      'tenant.id extensions.paint.data.color',
      'extensions.doorEng.data.rating.id',
    ]) {
      assert.ok(paths.includes(path), path);
    }
  });

  test('[entity-t1174] the JSON Schema of a part says its relations and filters', () => {
    const schemaOf = (field: string): string => {
      const spec = fieldsOf(DoorEng).find((f) => f.name === field);
      return JSON.stringify(
        spec?.validators.map((v) =>
          v.spec.properties?.['json-schema']?.(v.options, {
            direction: 'output',
            owner: DoorEng,
            field,
            scope: v.scope,
            node: spec.node,
          }),
        ),
      );
    };
    assert.ok(schemaOf('rating').includes('test.parts.Rating'));
    assert.ok(schemaOf('widthCm').includes('"filter"'));
    assert.ok(schemaOf('widthCm').includes('"gte"'));
  });
});

describe('writes with parts', () => {
  test('[entity-t1177] a part is checked, its refs are read and its derived fields computed', async () => {
    const made = await parts.insert({
      name: 'door',
      ...door({
        widthCm: 90,
        widthMm: 1,
        rating: { id: fire['id'], name: 'sent' },
        side: { id: 'left' },
      }),
    });
    testMatch.same(doorOf(made), {
      widthCm: 90,
      widthMm: 900,
      rating: { id: fire['id'], zone: { id: 'z1', side: { id: 'left' } } },
      side: { id: 'left' },
    });
    // The required fields of a part count only where the part is.
    assert.equal((await parts.insert({ name: 'plain' }))['extensions'], undefined);
    const errorOf = (data: EntityDocument): Promise<unknown> =>
      testTool.rejectionOf(parts.insert({ name: 'x', ...door(data) }));
    assert.ok((await errorOf({ plate: 'p' })) instanceof ValidationError);
    assert.ok((await errorOf({ widthCm: 'wide' })) instanceof ValidationError);
    assert.ok((await errorOf({ widthCm: 1, side: { id: 'up' } })) instanceof InvalidRefError);
    const missing = await errorOf({ widthCm: 1, rating: { id: NONE } });
    assert.ok(missing instanceof RelationNotFoundError);
    assert.equal(missing.params['field'], 'extensions.doorEng.data.rating');
  });

  test('[entity-t1178] a unique field of a part is unique among the records that have it', async () => {
    const made = await parts.insert({
      name: 'u',
      ...door({ widthCm: 7, plate: 'A1', slot: 's' }),
    });
    const taken = await testTool.rejectionOf(
      parts.insert({ name: 'v', ...door({ widthCm: 8, plate: 'A1' }) }),
    );
    assert.ok(taken instanceof UniqueConflictError);
    assert.equal(taken.params['field'], 'extensions.doorEng.data.plate');
    await parts.insert({ name: 'w', ...door({ widthCm: 8, slot: 's' }) });
    const pair = await testTool.rejectionOf(
      parts.insert({ name: 'w', ...door({ widthCm: 8, slot: 's' }) }),
    );
    assert.ok(pair instanceof UniqueConflictError);
    const plate = 'extensions.doorEng.data.plate' as never;
    assert.equal((await parts.findBy(plate, 'A1'))?.['id'], made['id']);
    // Read again through the cache, then free after a change.
    assert.equal((await parts.findBy(plate, 'A1'))?.['id'], made['id']);
    await parts.update(idOf(made), door({ widthCm: 7, plate: 'A2', slot: 's' }));
    assert.equal(await parts.findBy(plate, 'A1'), undefined);
    await parts.insert({ name: 'z', ...door({ widthCm: 9, plate: 'A1' }) });
  });

  test('[entity-t1179] a write of one part leaves the other parts and unknown keys', async () => {
    const made = await parts.insert({
      name: 'two',
      extensions: {
        doorEng: { schema: '1.0.0', data: { widthCm: 50, rating: { id: fire['id'] } } },
        paint: { data: { color: 'red' } },
        unloaded: { keep: [1] },
      },
    });
    const id = idOf(made);
    const extensionsOf = (doc: EntityDocument): EntityDocument =>
      doc['extensions'] as EntityDocument;

    const painted = await parts.update(id, { extensions: { paint: { data: { color: 'blue' } } } });
    testMatch.same(extensionsOf(painted)['paint'], { data: { color: 'blue' } });
    testMatch.same(extensionsOf(painted)['doorEng'], extensionsOf(made)['doorEng']);
    testMatch.same(extensionsOf(painted)['unloaded'], { keep: [1] });

    // A replace by a caller that knows no parts, and one that gives one of them.
    testMatch.same(extensionsOf(await parts.replace(id, { name: 'three' })), extensionsOf(painted));
    const replaced = await parts.replace(id, { name: 'three', ...door({ widthCm: 51 }) });
    testMatch.same(extensionsOf(replaced)['doorEng'], {
      schema: '1.0.0',
      data: { widthCm: 51, widthMm: 510 },
    });
    testMatch.same(extensionsOf(replaced)['paint'], { data: { color: 'blue' } });

    // Removed only when it is named: null in an update, a merge patch or a JSON Patch.
    const without = await parts.update(id, { extensions: { paint: null } });
    assert.equal('paint' in extensionsOf(without), false);
    testMatch.same(extensionsOf(without)['unloaded'], { keep: [1] });
    const merged = await parts.merge(id, {
      extensions: { unloaded: null, doorEng: { data: { plate: 'M1' } } },
    });
    testMatch.same(extensionsOf(merged), {
      doorEng: { schema: '1.0.0', data: { widthCm: 51, widthMm: 510, plate: 'M1' } },
    });
    const patched = await parts.patch(id, [{ op: 'remove', path: '/extensions/doorEng' }]);
    testMatch.same(extensionsOf(patched), {});
    assert.equal((await parts.get(id))._revision, patched._revision);
  });

  test('[entity-t1180] immutable fields and transitions hold in a part', async () => {
    const made = await parts.insert({ name: 'i' });
    const id = idOf(made);
    // The part is new to the record: its first write may set the field.
    await parts.update(id, door({ widthCm: 1, maker: 'acme', state: 'draft' }));
    for (const change of [
      door({ widthCm: 1, maker: 'other', state: 'draft' }),
      door({ widthCm: 1, state: 'draft' }),
      { extensions: { doorEng: null } },
    ]) {
      const refused = await testTool.rejectionOf(parts.update(id, change));
      assert.ok(refused instanceof FieldNotWritableError);
      testMatch.same(refused.params['fields'], ['extensions.doorEng.data.maker']);
    }
    const kept = await parts.merge(id, door({ widthCm: 2, state: 'done' }));
    testMatch.like(doorOf(kept), { widthCm: 2, widthMm: 20, maker: 'acme', state: 'done' });
    const back = await testTool.rejectionOf(parts.merge(id, door({ state: 'draft' })));
    assert.ok(back instanceof StateTransitionDeniedError);
  });

  test('[entity-t1181] an update that changes nothing in the parts writes nothing', async () => {
    const made = await parts.insert({
      name: 'same',
      ...door({ widthCm: 3, rating: { id: fire['id'] } }),
    });
    const same = await parts.update(idOf(made), door({ widthCm: 3, rating: { id: fire['id'] } }));
    assert.equal(same._revision, made._revision);
  });
});

describe('reads with parts', () => {
  test('[entity-t1182] a view names the refs of a part and computes its fields', async () => {
    const made = await parts.insert({
      name: 'view',
      ...door({ widthCm: 4, rating: { id: fire['id'] }, side: { id: 'right' } }),
    });
    const stored = structuredClone(made);
    testMatch.like(doorOf(await parts.viewOf(made)), {
      label: 'W4',
      rating: { id: fire['id'], name: 'EI60' },
      side: { id: 'right', name: 'right' },
    });
    testMatch.same(made, stored);
    const plain = await parts.insert({ name: 'view' });
    assert.equal((await parts.viewOf(plain))['extensions'], undefined);
    // A cut record: the field itself, and the part it is in.
    for (const path of ['extensions.doorEng.data.label', 'extensions.doorEng']) {
      const select = parts.selectOf(path, 'one');
      const [cut] = await parts.views([parts.pick(made, select)]);
      assert.equal(cut === undefined ? undefined : doorOf(cut)['label'], 'W4', path);
    }
  });

  test('[entity-t1183] a list filters and sorts by the marked fields of a part only', async () => {
    tenant = 'lists';
    try {
      for (const widthCm of [30, 10, 20]) {
        await parts.insert({
          name: 'l',
          extensions: {
            doorEng: {
              data: { widthCm, rating: { id: widthCm === 10 ? smoke['id'] : fire['id'] } },
            },
            paint: { data: { color: `c${String(widthCm)}` } },
          },
        });
      }
      await parts.insert({ name: 'l' });
      const widths = async (request: Parameters<Repo['list']>[0]): Promise<unknown[]> =>
        (await parts.list(request)).items.map((d) => doorOf(d)['widthCm']);
      const byWidth = [{ name: WIDTH, direction: 'desc' as const }];
      testMatch.same(
        await widths({ where: [{ name: WIDTH, op: 'gte', values: [20] }], orderBy: byWidth }),
        [30, 20],
      );
      testMatch.same(
        await widths({
          where: [{ name: 'extensions.doorEng.data.rating.id', op: 'eq', values: [idOf(smoke)] }],
        }),
        [10],
      );
      testMatch.same(
        await widths({
          where: [{ name: 'extensions.paint.data.color', op: 'matches', values: ['/^c3/'] }],
        }),
        [30],
      );
      const report = await parts.report({
        groupBy: ['extensions.doorEng.data.rating'],
        values: [{ as: 'n', fn: 'count' }],
        where: [{ name: WIDTH, op: 'gt', values: [0] }],
        orderBy: [{ name: 'n', direction: 'desc' }],
      });
      testMatch.same(report.items, [
        { 'extensions.doorEng.data.rating': { id: fire['id'], name: 'EI60' }, n: 2 },
        { 'extensions.doorEng.data.rating': { id: smoke['id'], name: 'S200' }, n: 1 },
      ]);
      for (const name of ['extensions', 'extensions.doorEng', 'extensions.doorEng.data.plate']) {
        const refused = await testTool.rejectionOf(
          parts.list({ where: [{ name, op: 'not-null' }] }),
        );
        assert.ok(refused instanceof FilterFieldError, name);
      }
      const wrong = await testTool.rejectionOf(
        parts.list({ where: [{ name: WIDTH, op: 'starts', values: ['1'] }] }),
      );
      assert.equal((wrong as Error).name, 'InvalidFilterError');
    } finally {
      tenant = 't1';
    }
  });

  test('[entity-t1185] a field hidden from the caller is refused below a part too', async () => {
    fieldGuard.use({
      viewerOf: (cls) => (field) =>
        !(cls === DoorEng && field === 'widthCm') && !(cls === Rating && field === 'zone'),
      mayHide: () => true,
    });
    try {
      await asl.run('http', async () => {
        const errorOf = (name: string): Promise<unknown> =>
          testTool.rejectionOf(parts.list({ where: [{ name, op: 'not-null' }] }));
        assert.ok((await errorOf(WIDTH)) instanceof FilterFieldError);
        const zone = 'extensions.doorEng.data.rating.zone.id';
        assert.ok((await errorOf(zone)) instanceof FilterFieldError);
        await parts.list({
          where: [{ name: 'extensions.doorEng.data.rating.id', op: 'not-null' }],
        });
      });
    } finally {
      fieldGuard.$testReset();
    }
    await parts.list({ where: [{ name: WIDTH, op: 'not-null' }] });
  });

  test('[entity-t1186] a search document carries the lookups of the relations of a part', async () => {
    const made = await parts.insert({
      name: 's',
      ...door({ widthCm: 6, rating: { id: fire['id'] } }),
    });
    const { data } = await parts.searchDocument(made);
    testMatch.same(doorOf(data)['rating'], { id: fire['id'], name: 'EI60' });
    testMatch.like(doorOf(made)['rating'], { zone: { id: 'z1' } });
  });

  test('[entity-t1184] a changed or deleted source reaches the refs in a part', async () => {
    await zones.insert({ id: 'z2', side: { id: 'left' } });
    const source = await ratings.insert({ name: 'R', zone: { id: 'z2' } });
    const ref = { id: source['id'] };
    const made = await parts.insert({
      name: 'w',
      extensions: {
        doorEng: { data: { widthCm: 5, rating: ref, others: [{ id: smoke['id'] }, ref] } },
        paint: { data: { color: 'red' } },
      },
    });
    await zones.update('z2', { side: { id: 'right' } });
    await drainOutbox(outbox);
    const moved = await parts.get(idOf(made));
    const zone = { id: 'z2', side: { id: 'right' } };
    testMatch.like(doorOf(moved), { rating: { id: source['id'], zone } });
    testMatch.same((doorOf(moved)['others'] as EntityDocument[])[1]?.['zone'], zone);
    testMatch.like(moved['extensions'], { paint: { data: { color: 'red' } } });

    const trashId = await ratings.trash(idOf(source));
    await drainOutbox(outbox);
    const others = doorOf(await parts.get(idOf(made)))['others'] as EntityDocument[];
    assert.equal(others[0]?.['_trashId'], undefined);
    assert.equal(others[1]?.['_trashId'], trashId);
  });
});
