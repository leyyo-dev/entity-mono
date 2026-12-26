import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, Field, fieldsOf } from '@leyyo/core';
import { Entity, entityMeta, EntityPart, InList, Unique } from '@leyyo/entity';

// In a file of its own: an entity with a wrong part fails the graph of every entity in the process.

describe('wrong parts', () => {
  test('[entity-t1175] a wrong part, a taken path and a part that comes late stop the start', () => {
    @Entity('test.parts.Bin')
    class Bin {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      name!: string;
    }
    class Plain {
      name = 'plain';
    }
    let seq = 0;
    const add =
      (of: new () => object, at: string): (() => void) =>
      () => {
        seq += 1;
        @EntityPart(`test.parts.Extra${String(seq)}`, { of, at })
        class Extra {
          @Field('leyyo.core.PlainText')
          note!: string;
        }
        assert.ok(Extra);
      };
    const codeOf = (work: () => unknown): string => {
      try {
        work();
      } catch (e) {
        assert.ok(e instanceof DeveloperError);
        return e.message;
      }
      return 'none';
    };
    assert.match(codeOf(add(Plain, 'more.a')), /is no entity/);
    assert.match(codeOf(add(Bin, 'more.a-b')), /no path of a part/);
    assert.match(codeOf(add(Bin, 'more.constructor')), /no path of a part/);
    assert.match(codeOf(add(Bin, 'name.a')), /declares name itself/);
    assert.equal(codeOf(add(Bin, 'more.a')), 'none');
    assert.match(codeOf(add(Bin, 'more.a')), /another part .* uses more\.a/);
    assert.match(codeOf(add(Bin, 'more.a.b')), /another part .* uses more\.a/);
    assert.match(codeOf(add(Bin, 'more')), /another part .* uses more/);
    entityMeta.of(Bin);
    assert.match(codeOf(add(Bin, 'more.b')), /after its fields were read/);

    // Something else read the fields first (a mapped DTO, an EntityApi).
    @Entity('test.parts.Crate')
    class Crate {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    fieldsOf(Crate);
    assert.equal(codeOf(add(Crate, 'more.a')), 'none');
    assert.match(
      codeOf(() => entityMeta.of(Crate)),
      /after its fields were read/,
    );
  });

  test('[entity-t1176] a decorator that a part does not take fails, it is never without effect', () => {
    @Entity('test.parts.Shelf', { mode: 'current' })
    class Shelf {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    assert.throws(() => {
      @EntityPart('test.parts.Listed', { of: Shelf, at: 'more.listed' })
      class Listed {
        @Field('leyyo.core.PlainText')
        @InList()
        note!: string;
      }
      fieldsOf(Listed);
    }, /InList/);

    @Entity('test.parts.Rack', { mode: 'current' })
    class Rack {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    @EntityPart('test.parts.Coded', { of: Rack, at: 'more.coded' })
    class Coded {
      @Field('leyyo.core.PlainText')
      @Unique({ isCode: true })
      code!: string;
    }
    assert.ok(Coded);
    assert.throws(() => entityMeta.of(Rack), /a part gives no code/);
  });
});
