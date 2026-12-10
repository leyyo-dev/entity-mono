import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, fieldsOf, PartialType, type AnyClass } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { Entity, Filterable } from '@leyyo/entity';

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

describe('filter schema', () => {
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
