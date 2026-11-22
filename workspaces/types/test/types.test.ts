import { describe, expectTypeOf, test } from 'vitest';
import type { Pair, Portion, RecordPortion, RecordRef, SysUser } from '@leyyo/entity-types';

describe('portion and pair', () => {
  test('[entity-t515] a portion holds an id of the given type', () => {
    expectTypeOf<Portion>().toEqualTypeOf<{ id: string }>();
    expectTypeOf<Portion<number>['id']>().toEqualTypeOf<number>();
  });

  test('[entity-t516] a pair holds an id, a name and the fixed display fields', () => {
    expectTypeOf<Pair>().toEqualTypeOf<{
      id: string;
      name: string;
      icon?: string;
      color?: string;
      bgColor?: string;
      url?: string;
    }>();
  });
});

describe('system user', () => {
  test('[entity-t517] only the client slot is required: [client, user, actor]', () => {
    expectTypeOf<['web']>().toExtend<SysUser>();
    expectTypeOf<[null]>().toExtend<SysUser>();
    expectTypeOf<['web', null, 'a1']>().toExtend<SysUser>();
    expectTypeOf<['web', 'u1']>().toExtend<SysUser>();
  });

  test('[entity-t518] an empty tuple and a null actor are refused', () => {
    expectTypeOf<[]>().not.toExtend<SysUser>();
    expectTypeOf<['web', 'u1', null]>().not.toExtend<SysUser>();
  });
});

describe('record identity', () => {
  test('[entity-t519] a record is { entity, id }, the isolation optional; a polymorphic portion has none', () => {
    expectTypeOf<{ entity: 'a.B'; id: '1' }>().toExtend<RecordRef>();
    expectTypeOf<{ entity: 'a.B'; id: '1'; isolation: { tenant: 't1' } }>().toExtend<RecordRef>();
    expectTypeOf<{ entity: 'a.B'; id: '1' }>().toExtend<RecordPortion>();
    expectTypeOf<{ id: '1' }>().not.toExtend<RecordPortion>();
  });
});
