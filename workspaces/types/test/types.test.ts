import { describe, expectTypeOf, test } from 'vitest';
import type { Pair, Portion, RecordPortion, RecordRef, SysUser } from '@leyyo/entity-types';

describe('[1.1] portion and pair', () => {
  test('[1.1.1] a portion holds an id of the given type', () => {
    expectTypeOf<Portion>().toEqualTypeOf<{ id: string }>();
    expectTypeOf<Portion<number>['id']>().toEqualTypeOf<number>();
  });

  test('[1.1.2] a pair holds an id, a name and the fixed display fields', () => {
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

describe('[1.2] system user', () => {
  test('[1.2.1] only the client slot is required: [client, user, actor]', () => {
    expectTypeOf<['web']>().toExtend<SysUser>();
    expectTypeOf<[null]>().toExtend<SysUser>();
    expectTypeOf<['web', null, 'a1']>().toExtend<SysUser>();
    expectTypeOf<['web', 'u1']>().toExtend<SysUser>();
  });

  test('[1.2.2] an empty tuple and a null actor are refused', () => {
    expectTypeOf<[]>().not.toExtend<SysUser>();
    expectTypeOf<['web', 'u1', null]>().not.toExtend<SysUser>();
  });
});

describe('[1.3] record identity', () => {
  test('[1.3.1] a record is { entity, id }, the isolation optional; a polymorphic portion has none', () => {
    expectTypeOf<{ entity: 'a.B'; id: '1' }>().toExtend<RecordRef>();
    expectTypeOf<{ entity: 'a.B'; id: '1'; isolation: { tenant: 't1' } }>().toExtend<RecordRef>();
    expectTypeOf<{ entity: 'a.B'; id: '1' }>().toExtend<RecordPortion>();
    expectTypeOf<{ id: '1' }>().not.toExtend<RecordPortion>();
  });
});
