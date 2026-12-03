import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { Entity, entityMeta, Relation } from '@leyyo/entity';

/** The key of a developer error thrown by the call, or `undefined`. */
@Entity('test.graph.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.graph.Brand', { mode: 'current' })
class Brand {
  @Relation(() => Country, { inRef: true, onDelete: 'mark' })
  country!: unknown;
}

@Entity('test.graph.Product', { mode: 'current', onDelete: 'mark' })
class Product {
  @Relation(() => Brand)
  brand!: unknown;
  @Relation(() => Country, { isMany: true })
  markets!: unknown;
}

@Entity('test.graph.Sale', { mode: 'historical' })
class Sale {
  @Relation(() => Product)
  product!: unknown;
  @Relation(() => Brand)
  brand!: unknown;
}

@Entity('test.graph.Line', { mode: 'current' })
class Line {
  @Relation(() => Sale, { mode: 'historical', onDelete: 'cascade' })
  sale!: unknown;
}

@Entity('test.graph.Category', { mode: 'current' })
class Category {
  @Relation(() => Category, { inRef: true })
  parent!: unknown;
}

const graph = entityMeta.graph([Country, Brand, Product, Sale, Line, Category]);
const summary = (source: object): string[] =>
  graph
    .pathsTo(source as typeof Country)
    .map((p) => `${p.owner.name}.${p.path} ${p.isCurrent ? 'current' : 'historical'} ${p.onDelete}`)
    .sort();

describe('edges', () => {
  test('[entity-t165] takes the settings from the field, else the entity, else keep', () => {
    testMatch.same(
      graph.edgesFrom(Product).map((e) => [e.field, e.mode, e.onDelete, e.isMany]),
      [
        ['brand', 'current', 'mark', false],
        ['markets', 'current', 'mark', true],
      ],
    );
    testMatch.same(
      graph.edgesFrom(Sale).map((e) => e.onDelete),
      ['keep', 'keep'],
    );
    testMatch.same(
      graph.edgesTo(Sale).map((e) => `${e.owner.name}.${e.field} ${e.onDelete}`),
      ['Line.sale cascade'],
    );
  });

  test('[entity-t166] mark needs a ref that follows its source', () => {
    assert.equal(
      testTool.codeOf(() => {
        @Entity('test.graph.BadMark', { mode: 'historical' })
        class BadMark {
          @Relation(() => Country, { onDelete: 'mark' })
          country!: unknown;
        }
        return entityMeta.of(BadMark);
      }),
      'leyyo.entity.mark-needs-current',
    );
    assert.equal(
      testTool.codeOf(() => Relation(() => Country, { onDelete: 'drop' as 'keep' })),
      'leyyo.entity.invalid-on-delete',
    );
  });
});

describe('paths', () => {
  test('[entity-t167] finds a source in nested refs; a historical hop stops following it', () => {
    testMatch.same(summary(Country), [
      'Brand.country current mark',
      'Product.brand.country current mark',
      'Product.markets current mark',
      'Sale.brand.country historical mark',
    ]);
    // Product puts nothing in its own ref, so a sale stores only the product's id.
    testMatch.same(
      graph.pathsTo(Product).map((p) => p.path),
      ['product'],
    );
    testMatch.same(
      graph
        .currentPathsTo(Country)
        .map((p) => `${p.owner.name}.${p.path}`)
        .sort(),
      ['Brand.country', 'Product.brand.country', 'Product.markets'],
    );
    assert.equal(graph.pathsTo(Country).find((p) => p.path === 'markets')?.isMany, true);
  });

  test('[entity-t168] a cycle is cut like the ref', () => {
    testMatch.same(summary(Category), [
      'Category.parent current keep',
      'Category.parent.parent current keep',
    ]);
  });

  test('[entity-t169] gives the id paths an owner needs indexes on', () => {
    testMatch.same(graph.indexPathsOf(Product).sort(), [
      'brand.country.id',
      'brand.id',
      'markets.id',
    ]);
  });
});
