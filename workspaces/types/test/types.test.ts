import { describe, expectTypeOf, it } from 'vitest';
import type { Pair, Portion, SysUser } from '@leyyo/entity-types';

describe('[1.1] portion and pair', () => {
  it('[1.1.1] a portion holds an id of the given type', () => {
    expectTypeOf<Portion>().toEqualTypeOf<{ id: string }>();
    expectTypeOf<Portion<number>['id']>().toEqualTypeOf<number>();
  });

  it('[1.1.2] a pair holds an id, a name and the fixed display fields', () => {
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
  it('[1.2.1] only the user slot is required', () => {
    expectTypeOf<['u1']>().toExtend<SysUser>();
    expectTypeOf<[null]>().toExtend<SysUser>();
    expectTypeOf<['u1', null, 'a1']>().toExtend<SysUser>();
    expectTypeOf<['u1', 'web']>().toExtend<SysUser>();
  });

  it('[1.2.2] an empty tuple and a null actor are refused', () => {
    expectTypeOf<[]>().not.toExtend<SysUser>();
    expectTypeOf<['u1', 'web', null]>().not.toExtend<SysUser>();
  });
});
