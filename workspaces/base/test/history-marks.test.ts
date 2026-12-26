import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, Secret } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { Entity, entityMeta, IgnoreHistory, KeepHistory, MaskHistory } from '@leyyo/entity';

describe('what a field says about the history', () => {
  test('[entity-t1200] @KeepHistory needs a reason: the type asks for it, an empty one is refused', () => {
    // @ts-expect-error -- the reason is required
    assert.throws(() => KeepHistory());
    assert.throws(
      () => KeepHistory({ reason: ' ' }),
      testMatch.error({ code: 'leyyo.entity.keep-history-without-reason' }),
    );
  });

  test('[entity-t1201] two marks on one field, and @KeepHistory on a plain one, are developer errors', () => {
    @Entity('test.marks.Twice')
    class Twice {
      @Field('leyyo.core.PlainText')
      @Secret()
      @MaskHistory()
      @IgnoreHistory()
      code!: string;
    }
    @Entity('test.marks.Plain')
    class Plain {
      @Field('leyyo.core.PlainText')
      @KeepHistory({ reason: 'nothing to keep' })
      name!: string;
    }
    for (const cls of [Twice, Plain]) {
      assert.throws(
        () => {
          entityMeta.verify([cls]);
        },
        testMatch.error({ code: 'leyyo.entity.history-marks' }),
      );
    }
  });
});
