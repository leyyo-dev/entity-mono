import { describe, expectTypeOf, test } from 'vitest';
import type {
  BaseLookup,
  DisplayLookup,
  LookupWrap,
  BaseRef,
  RecordRef,
  RecordIdentity,
  SysUser,
  SysUserView,
  SchemaFilter,
  SchemaRelation,
  EntityKeywordObject,
  FilterOp,
  RelationKind,
  RelationRole,
} from '@leyyo/entity-types';

describe('ref and lookup', () => {
  test('[entity-t515] a ref holds an id of the given type', () => {
    expectTypeOf<BaseRef>().toEqualTypeOf<{ id: string }>();
    expectTypeOf<BaseRef<number>['id']>().toEqualTypeOf<number>();
  });

  test('[entity-t516] a base lookup holds an id and a name, a display lookup adds the fixed display fields', () => {
    expectTypeOf<BaseLookup>().toEqualTypeOf<{ id: string; name: string }>();
    expectTypeOf<BaseLookup<number>['id']>().toEqualTypeOf<number>();
    expectTypeOf<DisplayLookup>().toExtend<BaseLookup>();
    expectTypeOf<DisplayLookup>().toEqualTypeOf<{
      id: string;
      name: string;
      icon?: string;
      color?: string;
      bgColor?: string;
      url?: string;
    }>();
  });
});

describe('lookup wrap', () => {
  test('[entity-t620] a wrap holds the lookup and the optional values of its use', () => {
    interface ImageLookup extends DisplayLookup {
      alt: string;
    }
    expectTypeOf<LookupWrap<ImageLookup, { caption: string }>>().toEqualTypeOf<{
      lookup: ImageLookup;
      custom?: { caption: string };
    }>();
    expectTypeOf<{ lookup: { id: 'f1'; name: 'a.png' } }>().toExtend<LookupWrap<BaseLookup>>();
    expectTypeOf<{ lookup: { id: 'f1' } }>().not.toExtend<LookupWrap<BaseLookup>>();
  });
});

describe('system user', () => {
  test('[entity-t517] every part of who wrote is optional and named', () => {
    expectTypeOf<Record<string, never>>().toExtend<SysUser>();
    expectTypeOf<{
      client: 'billing-service';
      kind: 'cron';
      source: 'nightly';
    }>().toExtend<SysUser>();
    expectTypeOf<{ user: 'u1'; client: 'web'; actor: 'a1'; kind: 'http' }>().toExtend<SysUser>();
  });

  test('[entity-t518] the stored form holds ids, the view lookups', () => {
    expectTypeOf<{ user: { id: 'u1' } }>().not.toExtend<SysUser>();
    expectTypeOf<{ user: { id: 'u1'; name: 'Ali' } }>().toExtend<SysUserView>();
    expectTypeOf<{ user: 'u1' }>().not.toExtend<SysUserView>();
  });
});

describe('record identity', () => {
  test('[entity-t519] a record is { entity, id }, the isolation optional; a polymorphic ref has none', () => {
    expectTypeOf<{ entity: 'a.B'; id: '1' }>().toExtend<RecordIdentity>();
    expectTypeOf<{
      entity: 'a.B';
      id: '1';
      isolation: { tenant: 't1' };
    }>().toExtend<RecordIdentity>();
    expectTypeOf<{ entity: 'a.B'; id: '1' }>().toExtend<RecordRef>();
    expectTypeOf<{ id: '1' }>().not.toExtend<RecordRef>();
  });
});

describe('x-leyyo of an entity field', () => {
  test('[entity-t811] the relation and filter shapes of the schema are typed by their literals', () => {
    expectTypeOf<SchemaRelation['kind']>().toEqualTypeOf<RelationKind>();
    expectTypeOf<SchemaRelation['role']>().toEqualTypeOf<RelationRole>();
    expectTypeOf<SchemaFilter['ops']>().toEqualTypeOf<readonly FilterOp[] | undefined>();
    expectTypeOf<EntityKeywordObject['filter']>().toEqualTypeOf<SchemaFilter | undefined>();
  });
});
