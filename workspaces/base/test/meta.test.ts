import { afterEach, describe, expect, it } from 'vitest';
import { Field, getFqn, logger } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  Clonable,
  Derived,
  Entity,
  Enum,
  entityMeta,
  Filterable,
  I18n,
  InHistory,
  Relation,
  Sortable,
  Unique,
} from '@leyyo/entity';

/** The key of a developer error thrown by the call, or `undefined`. */
afterEach(() => {
  logger.$testReset();
});

@Entity('test.entity.Country', { mode: 'current' })
class Country {
  @Field('text') id!: string;
  @Field('text') @I18n() name!: string;
}

@Entity('test.entity.Brand', { mode: 'current' })
class Brand {
  @Field('text') id!: string;
  @Relation(() => Country, { inPortion: true }) country!: unknown;
}

@Entity('test.entity.Product', { isolation: ['tenant'], mode: 'historical' })
class Product {
  @Field('text') id!: string;
  @Field('text') @Filterable() @Sortable() @InHistory() name!: string;
  @Field('text') @Unique() code!: string;
  @Field('text')
  @Derived((d) => String(d['name']).toLowerCase(), { from: ['name'], when: 'insert' })
  slug!: string;
  @Relation(() => Brand, { mode: 'current' }) brand!: unknown;
  @Enum(['active', 'passive'], { inPortion: true }) @Clonable() status!: unknown;
  @Relation(() => Country, { isMany: true }) markets!: unknown;
}

@Entity('test.entity.Category', { mode: 'current' })
class Category {
  @Relation(() => Category, { inPortion: true }) parent!: unknown;
}

@Entity('test.entity.Region', { mode: 'current' })
class Region {
  @Relation(() => Region, { inPortion: true, cycleDepth: 1 }) parent!: unknown;
}

describe('[1.1] definitions', () => {
  it('[1.1.1] reads the options with their defaults and sets the FQN', () => {
    const def = entityMeta.of(Product);
    expect(getFqn(Product)).toBe('test.entity.Product');
    expect(def.fqn).toBe('test.entity.Product');
    expect(def.isolation).toEqual(['tenant']);
    expect(def.hasSoftDelete).toBe(true);
    expect(def.unknownFields).toBe('preserve');
    expect(def.schema).toBeUndefined();
    expect(entityMeta.isEntity(Product)).toBe(true);
    expect(entityMeta.isEntity(Date)).toBe(false);
  });

  it('[1.1.2] reads the flags, unique and derived fields', () => {
    const fields = entityMeta.of(Product).fields;
    expect(fields.get('name')?.flags).toEqual({
      isFilterable: true,
      isRegexFilterable: false,
      isSortable: true,
      isInHistory: true,
      isClonable: false,
      isI18n: false,
      isImmutable: false,
    });
    expect(fields.get('code')?.unique).toEqual({ with: [], isCode: false });
    expect(fields.get('slug')?.derived).toMatchObject({ from: ['name'], when: 'insert' });
    expect(fields.get('slug')?.derived?.compute({ name: 'Red Bike' })).toBe('red bike');
    expect(entityMeta.of(Country).fields.get('name')?.flags.isI18n).toBe(true);
  });

  it('[1.1.3] relations take the field mode, else the entity mode', () => {
    const fields = entityMeta.of(Product).fields;
    expect(fields.get('brand')?.relation).toMatchObject({
      target: Brand,
      mode: 'current',
      isInPortion: false,
    });
    expect(fields.get('markets')?.relation).toMatchObject({ mode: 'historical', isMany: true });
    expect(fields.get('status')?.enum).toMatchObject({
      keys: ['active', 'passive'],
      mode: 'historical',
    });
  });

  it('[1.1.4] a class without @Entity has no definition', () => {
    expect(testTool.codeOf(() => entityMeta.of(Date))).toBe('leyyo.entity.not-entity');
  });
});

describe('[1.2] portions', () => {
  it('[1.2.1] a portion holds only the relations and enums marked inPortion', () => {
    expect(entityMeta.portion(Brand)).toEqual({
      country: { kind: 'relation', target: Country, mode: 'current', isMany: false, shape: {} },
    });
    expect(entityMeta.portion(Product)).toEqual({
      status: {
        kind: 'enum',
        mode: 'historical',
        isMany: false,
        keys: ['active', 'passive'],
        shape: {},
      },
    });
    expect(entityMeta.portion(Country)).toEqual({});
  });

  it('[1.2.2] a cycle stays a basic portion by default', () => {
    expect(entityMeta.portion(Category)['parent']?.shape).toEqual({});
  });

  it('[1.2.3] cycleDepth expands the same entity that many more levels', () => {
    const parent = entityMeta.portion(Region)['parent'];
    expect(parent?.shape['parent']?.shape).toEqual({});
    expect(entityMeta.depth(entityMeta.portion(Region))).toBe(2);
  });

  it('[1.2.4] valid entities pass the verification', () => {
    expect(() => {
      entityMeta.verify([Country, Brand, Product, Category, Region]);
    }).not.toThrow();
  });
});

describe('[1.3] rules', () => {
  it('[1.3.1] checks the entity options when the class is decorated', () => {
    const define =
      (options: object): (() => unknown) =>
      () => {
        @Entity('test.entity.Bad', options)
        class Bad {}
        return Bad;
      };
    expect(testTool.codeOf(define({ isolation: ['Tenant'] }))).toBe(
      'leyyo.entity.invalid-isolation',
    );
    expect(testTool.codeOf(define({ mode: 'live' }))).toBe('leyyo.entity.invalid-mode');
    expect(testTool.codeOf(define({ unknownFields: 'keep' }))).toBe(
      'leyyo.entity.invalid-unknown-fields',
    );
    expect(testTool.codeOf(define({ schema: 0 }))).toBe('leyyo.entity.invalid-schema');
    expect(testTool.codeOf(define({ schema: 3, upgrades: { 2: () => undefined } }))).toBe(
      'leyyo.entity.invalid-upgrades',
    );
    expect(testTool.codeOf(define({ upgrades: { 2: () => undefined } }))).toBe(
      'leyyo.entity.invalid-upgrades',
    );
  });

  it('[1.3.2] a relation or enum needs a mode on the field or the entity', () => {
    @Entity('test.entity.NoMode')
    class NoMode {
      @Enum(['a']) kind!: unknown;
    }
    expect(testTool.codeOf(() => entityMeta.of(NoMode))).toBe('leyyo.entity.missing-mode');
  });

  it('[1.3.3] a relation targets an entity', () => {
    @Entity('test.entity.ToDate', { mode: 'current' })
    class ToDate {
      @Relation(() => Date) when!: unknown;
    }
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([ToDate]);
      }),
    ).toBe('leyyo.entity.invalid-relation');
  });

  it('[1.3.4] an entity embeds only global entities or its own isolation', () => {
    @Entity('test.entity.Global', { mode: 'current' })
    class Global {
      @Relation(() => Product) product!: unknown;
    }
    @Entity('test.entity.OtherIsolation', { isolation: ['region'], mode: 'current' })
    class OtherIsolation {
      @Relation(() => Product) product!: unknown;
    }
    @Entity('test.entity.SameIsolation', { isolation: ['tenant'], mode: 'current' })
    class SameIsolation {
      @Relation(() => Product) product!: unknown;
      @Relation(() => Country) country!: unknown;
    }
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([Global]);
      }),
    ).toBe('leyyo.entity.isolation-mismatch');
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([OtherIsolation]);
      }),
    ).toBe('leyyo.entity.isolation-mismatch');
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([SameIsolation]);
      }),
    ).toBeUndefined();
  });

  it('[1.3.5] fields starting with _ belong to the repository', () => {
    @Entity('test.entity.Reserved')
    class Reserved {
      @Field('integer') _revision!: number;
    }
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([Reserved]);
      }),
    ).toBe('leyyo.entity.reserved-field');
  });

  it('[1.3.6] derived and unique fields name other declared fields', () => {
    @Entity('test.entity.BadDerived')
    class BadDerived {
      @Field('text') @Derived(() => 'x', { from: ['missing'] }) slug!: string;
    }
    @Entity('test.entity.BadUnique', { isolation: ['tenant'] })
    class BadUnique {
      @Field('text') @Unique({ with: ['tenant', 'nope'] }) code!: string;
    }
    @Entity('test.entity.GoodUnique', { isolation: ['tenant'] })
    class GoodUnique {
      @Field('text') @Unique({ with: ['tenant'] }) code!: string;
    }
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([BadDerived]);
      }),
    ).toBe('leyyo.entity.invalid-derived');
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([BadUnique]);
      }),
    ).toBe('leyyo.entity.invalid-unique');
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([GoodUnique]);
      }),
    ).toBeUndefined();
  });

  it('[1.3.7] field decorators check their options', () => {
    expect(testTool.codeOf(() => Relation(() => Country, { cycleDepth: -1 }))).toBe(
      'leyyo.entity.invalid-cycle-depth',
    );
    expect(testTool.codeOf(() => Enum([]))).toBe('leyyo.entity.invalid-enum');
    expect(testTool.codeOf(() => Derived(() => 1, { from: [] }))).toBe(
      'leyyo.entity.invalid-derived',
    );
  });

  it('[1.3.8] warns about a plain text field whose name ends with Id', () => {
    const lines = logger.$testCapture();
    @Entity('test.entity.Loose')
    class Loose {
      @Field('text') brandId!: string;
    }
    entityMeta.verify([Loose]);
    expect(lines.map((l) => l.message)).toContain(
      'a plain text field ends with Id; is it a relation?',
    );
  });

  it('[1.3.9] system and isolation fields are never relations or enums', () => {
    @Entity('test.entity.SystemRelation', { mode: 'current' })
    class SystemRelation {
      @Relation(() => Country) createdBy!: unknown;
    }
    @Entity('test.entity.IsolationRelation', { isolation: ['tenant'], mode: 'current' })
    class IsolationRelation {
      @Relation(() => Country) tenant!: unknown;
    }
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([SystemRelation]);
      }),
    ).toBe('leyyo.entity.system-portion');
    expect(
      testTool.codeOf(() => {
        entityMeta.verify([IsolationRelation]);
      }),
    ).toBe('leyyo.entity.system-portion');
  });

  it('[1.3.10] mark needs a current relation; cascade a single one and an owner with a trash', () => {
    @Entity('test.entity.MarkHistorical', { mode: 'historical' })
    class MarkHistorical {
      @Relation(() => Country, { onDelete: 'mark' }) country!: unknown;
    }
    @Entity('test.entity.MarkMany', { mode: 'current' })
    class MarkMany {
      @Relation(() => Country, { onDelete: 'mark', isMany: true }) countries!: unknown;
    }
    @Entity('test.entity.CascadeMany', { mode: 'current' })
    class CascadeMany {
      @Relation(() => Country, { onDelete: 'cascade', isMany: true }) countries!: unknown;
    }
    @Entity('test.entity.CascadeNoTrash', { mode: 'current', softDelete: false })
    class CascadeNoTrash {
      @Relation(() => Country, { onDelete: 'cascade' }) country!: unknown;
    }
    expect(() => {
      entityMeta.verify([MarkMany]);
    }).not.toThrow();
    const codes = [MarkHistorical, CascadeMany, CascadeNoTrash].map((cls) =>
      testTool.codeOf(() => {
        entityMeta.verify([cls]);
      }),
    );
    expect(codes).toEqual([
      'leyyo.entity.mark-needs-current',
      'leyyo.entity.cascade-many',
      'leyyo.entity.cascade-needs-trash',
    ]);
  });
});
