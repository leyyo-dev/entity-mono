import { describe, expect, it } from 'vitest';
import { DeveloperError, Field } from '@leyyo/core';
import { Entity, entityMeta, Relation } from '@leyyo/entity';

/** The key of a developer error thrown by the call, or `undefined`. */
function codeOf(call: () => unknown): string | undefined {
  try {
    call();
  } catch (e) {
    return e instanceof DeveloperError ? e.code : undefined;
  }
  return undefined;
}

@Entity('test.graph.Country', { mode: 'current' })
class Country {
  @Field('text') id!: string;
}

@Entity('test.graph.Brand', { mode: 'current' })
class Brand {
  @Relation(() => Country, { inPortion: true, onDelete: 'mark' }) country!: unknown;
}

@Entity('test.graph.Product', { mode: 'current', onDelete: 'mark' })
class Product {
  @Relation(() => Brand) brand!: unknown;
  @Relation(() => Country, { isMany: true }) markets!: unknown;
}

@Entity('test.graph.Sale', { mode: 'historical' })
class Sale {
  @Relation(() => Product) product!: unknown;
  @Relation(() => Brand) brand!: unknown;
}

@Entity('test.graph.Line', { mode: 'current' })
class Line {
  @Relation(() => Sale, { mode: 'historical', onDelete: 'cascade' }) sale!: unknown;
}

@Entity('test.graph.Category', { mode: 'current' })
class Category {
  @Relation(() => Category, { inPortion: true }) parent!: unknown;
}

const graph = entityMeta.graph([Country, Brand, Product, Sale, Line, Category]);
const summary = (source: object): string[] =>
  graph
    .pathsTo(source as typeof Country)
    .map((p) => `${p.owner.name}.${p.path} ${p.isCurrent ? 'current' : 'historical'} ${p.onDelete}`)
    .sort();

describe('[3.1] edges', () => {
  it('[3.1.1] takes the settings from the field, else the entity, else keep', () => {
    expect(graph.edgesFrom(Product).map((e) => [e.field, e.mode, e.onDelete, e.isMany])).toEqual([
      ['brand', 'current', 'mark', false],
      ['markets', 'current', 'mark', true],
    ]);
    expect(graph.edgesFrom(Sale).map((e) => e.onDelete)).toEqual(['keep', 'keep']);
    expect(graph.edgesTo(Sale).map((e) => `${e.owner.name}.${e.field} ${e.onDelete}`)).toEqual([
      'Line.sale cascade',
    ]);
  });

  it('[3.1.2] mark needs a portion that follows its source', () => {
    expect(
      codeOf(() => {
        @Entity('test.graph.BadMark', { mode: 'historical' })
        class BadMark {
          @Relation(() => Country, { onDelete: 'mark' }) country!: unknown;
        }
        return entityMeta.of(BadMark);
      }),
    ).toBe('leyyo.entity.mark-needs-current');
    expect(codeOf(() => Relation(() => Country, { onDelete: 'drop' as 'keep' }))).toBe(
      'leyyo.entity.invalid-on-delete',
    );
  });
});

describe('[3.2] paths', () => {
  it('[3.2.1] finds a source in nested portions; a historical hop stops following it', () => {
    expect(summary(Country)).toEqual([
      'Brand.country current mark',
      'Product.brand.country current mark',
      'Product.markets current mark',
      'Sale.brand.country historical mark',
    ]);
    // Product puts nothing in its own portion, so a sale stores only the product's id.
    expect(graph.pathsTo(Product).map((p) => p.path)).toEqual(['product']);
    expect(
      graph
        .currentPathsTo(Country)
        .map((p) => `${p.owner.name}.${p.path}`)
        .sort(),
    ).toEqual(['Brand.country', 'Product.brand.country', 'Product.markets']);
    expect(graph.pathsTo(Country).find((p) => p.path === 'markets')?.isMany).toBe(true);
  });

  it('[3.2.2] a cycle is cut like the portion', () => {
    expect(summary(Category)).toEqual([
      'Category.parent current keep',
      'Category.parent.parent current keep',
    ]);
  });

  it('[3.2.3] gives the id paths an owner needs indexes on', () => {
    expect(graph.indexPathsOf(Product).sort()).toEqual([
      'brand.country.id',
      'brand.id',
      'markets.id',
    ]);
  });
});
