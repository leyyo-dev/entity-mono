import { beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, fieldsOf, PartialType, type AnyClass } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { Entity, Filterable, I18n, InList, InvalidFilterError, Sortable } from '@leyyo/entity';
import type { filterCheck as FilterCheckOfSource, FilterFieldPolicy } from '../src/filter-check.ts';

// `filter-check.ts` is internal: its tests run on the sources only. Under `dist` a static import
// would load a second copy of the package beside the built one.
const IS_DIST = process.env['LEYYO_TEST_MODE'] === 'dist';
let filterCheck: typeof FilterCheckOfSource;

beforeAll(async () => {
  if (!IS_DIST) {
    ({ filterCheck } = await import('../src/filter-check.ts'));
  }
});

@Entity('test.filters.Product', { mode: 'current' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable({ isFavorite: true })
  name!: string;
  @Field('leyyo.core.PlainText')
  @Filterable({ isRegex: true })
  code!: string;
  @Field('number')
  @Filterable()
  price!: number;
  @Field('boolean')
  @Filterable()
  isActive!: boolean;
  @Field('leyyo.core.PlainText[]')
  @Filterable()
  tags!: string[];
  @Field('unknown')
  @Filterable()
  extra?: unknown;
  @Field('leyyo.core.PlainText')
  note?: string;
  @Field('leyyo.core.PlainText')
  @InList()
  @Sortable()
  title!: string;
  @Field('number')
  @Sortable()
  @Filterable()
  rank!: number;
}

/** The JSON Schema parts the rules of a field give. */
const schemaOf = (cls: AnyClass, field: string): Record<string, unknown> => {
  const spec = fieldsOf(cls).find((f) => f.name === field);
  assert.ok(spec !== undefined, field);
  return Object.assign(
    {},
    ...spec.validators.map((v) =>
      v.spec.properties?.['json-schema']?.(v.options, {
        direction: 'output',
        owner: cls,
        field,
        scope: v.scope,
        node: spec.node,
      }),
    ),
  ) as Record<string, unknown>;
};

/** `x-leyyo.filter` of a field, `undefined` without one. */
const filterOf = (cls: AnyClass, field: string): unknown =>
  (schemaOf(cls, field)['x-leyyo'] as { filter?: unknown } | undefined)?.filter;

@Entity('test.filters.Titled', { mode: 'current' })
class Titled {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('unknown')
  @I18n()
  title!: unknown;
}

describe('filter schema', () => {
  test('[entity-t1171] an @I18n field names its widget in x-leyyo.widgets', () => {
    testMatch.same(schemaOf(Titled, 'title')['x-leyyo'], { widgets: ['i18n'] });
  });

  test('[entity-t810] a @Filterable field gives the operators of its type in x-leyyo.filter, others none', () => {
    testMatch.same(filterOf(Product, 'name'), {
      ops: [
        'null',
        'not-null',
        'undefined',
        'not-undefined',
        'eq',
        'not-eq',
        'gt',
        'gte',
        'lt',
        'lte',
        'starts',
        'not-starts',
        'ends',
        'not-ends',
        'matches',
        'not-matches',
        'contains',
        'not-contains',
        'between',
        'not-between',
        'in',
        'not-in',
      ],
      isFavorite: true,
    });
    testMatch.like(filterOf(Product, 'code'), { isRegex: true });
    const price = filterOf(Product, 'price') as { ops: string[] };
    assert.ok(price.ops.includes('between') && !price.ops.includes('starts'));
    testMatch.same((filterOf(Product, 'isActive') as { ops: string[] }).ops.sort(), [
      'eq',
      'false',
      'not-eq',
      'not-null',
      'not-undefined',
      'null',
      'true',
      'undefined',
    ]);
    assert.ok((filterOf(Product, 'tags') as { ops: string[] }).ops.includes('intersects'));
    // A type that does not say its operators: filterable, any operator, its values checked.
    testMatch.same(filterOf(Product, 'extra'), {});
    assert.equal(filterOf(Product, 'note'), undefined);
    assert.equal(filterOf(Product, 'id'), undefined);
    // A DTO mapped from the entity says the same.
    testMatch.same(filterOf(PartialType(Product), 'price'), filterOf(Product, 'price'));
  });
});

describe.skipIf(IS_DIST)('the cost of a filter of a caller', () => {
  const fields: FilterFieldPolicy = { isRegex: () => false, typeOf: () => undefined };

  test('[entity-t1128] a group longer than the limit is refused before its conditions are looked at', () => {
    let looked = 0;
    const condition = {
      get name() {
        looked++;
        return 'title';
      },
      op: 'eq',
      values: ['x'],
    };
    const or = Array.from({ length: 10_000 }, () => condition);
    assert.throws(() => {
      filterCheck.where('test.Any', [{ or }], fields);
    }, InvalidFilterError);
    assert.equal(looked, 0);
  });

  test('[entity-t1129] names that are no field of the class are not kept', () => {
    assert.equal(filterCheck.typeOf(Product, 'title'), 'text');
    const kept = (
      Reflect.get(filterCheck, '_types') as WeakMap<AnyClass, Map<string, unknown>>
    ).get(Product);
    const before = kept?.size;
    for (let at = 0; at < 5000; at++) {
      assert.equal(filterCheck.typeOf(Product, `nope${String(at)}`), undefined);
    }
    assert.equal(kept?.size, before);
  });
});

/** `x-leyyo.list` of a field, `undefined` without one. */
const listOf = (cls: AnyClass, field: string): unknown =>
  (schemaOf(cls, field)['x-leyyo'] as { list?: unknown } | undefined)?.list;

describe('list schema', () => {
  test('[entity-t812] @InList and @Sortable give x-leyyo.list, once per field, next to filter', () => {
    testMatch.same(listOf(Product, 'title'), { isDefault: true, isSortable: true });
    testMatch.same(listOf(Product, 'rank'), { isSortable: true });
    assert.ok(filterOf(Product, 'rank') !== undefined);
    assert.equal(listOf(Product, 'name'), undefined);
    assert.equal(filterOf(Product, 'title'), undefined);
    // One rule per field, whichever decorators put it.
    const spec = fieldsOf(Product).find((f) => f.name === 'title');
    assert.equal(spec?.validators.filter((v) => v.spec.fqn === 'leyyo.entity.ListInfo').length, 1);
    testMatch.same(listOf(PartialType(Product), 'title'), listOf(Product, 'title'));
  });
});
