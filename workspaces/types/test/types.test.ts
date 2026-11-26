import { describe, expectTypeOf, test } from 'vitest';
import type {
  Pair,
  PairWrap,
  Portion,
  RecordPortion,
  RecordRef,
  SysUser,
  SysUserView,
} from '@leyyo/entity-types';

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

describe('pair wrap', () => {
  test('[entity-t620] a wrap holds the pair and the optional values of its use', () => {
    interface ImagePair extends Pair {
      alt: string;
    }
    expectTypeOf<PairWrap<ImagePair, { caption: string }>>().toEqualTypeOf<{
      pair: ImagePair;
      custom?: { caption: string };
    }>();
    expectTypeOf<{ pair: { id: 'f1'; name: 'a.png' } }>().toExtend<PairWrap<Pair>>();
    expectTypeOf<{ pair: { id: 'f1' } }>().not.toExtend<PairWrap<Pair>>();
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

  test('[entity-t518] the stored form holds ids, the view pairs', () => {
    expectTypeOf<{ user: { id: 'u1' } }>().not.toExtend<SysUser>();
    expectTypeOf<{ user: { id: 'u1'; name: 'Ali' } }>().toExtend<SysUserView>();
    expectTypeOf<{ user: 'u1' }>().not.toExtend<SysUserView>();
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
