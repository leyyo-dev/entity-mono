import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { defineNamespace, Field, fieldsOf, getFqn, logger, parseInput } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Clonable,
  Derived,
  Entity,
  Enum,
  entityMeta,
  Filterable,
  I18n,
  IgnoreHistory,
  PlainId,
  Relation,
  Sortable,
  SysUserDto,
  systemFieldsOf,
  Unique,
} from '@leyyo/entity';

/** The key of a developer error thrown by the call, or `undefined`. */
afterEach(() => {
  logger.$testReset();
});

@Entity('test.entity.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @I18n()
  name!: string;
}

@Entity('test.entity.Brand', { mode: 'current' })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Relation(() => Country, { inRef: true })
  country!: unknown;
}

@Entity('test.entity.Product', { isolation: ['tenant'], mode: 'historical' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Filterable()
  @Sortable()
  @IgnoreHistory()
  name!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  code!: string;
  @Field('leyyo.core.PlainText')
  @Derived((d) => String(d['name']).toLowerCase(), { from: ['name'], when: 'insert' })
  slug!: string;
  @Relation(() => Brand, { mode: 'current' })
  brand!: unknown;
  @Enum(['active', 'passive'], { inRef: true })
  @Clonable()
  status!: unknown;
  @Relation(() => Country, { isMany: true })
  markets!: unknown;
}

@Entity('test.entity.Category', { mode: 'current' })
class Category {
  @Relation(() => Category, { inRef: true })
  parent!: unknown;
}

@Entity('test.entity.Region', { mode: 'current' })
class Region {
  @Relation(() => Region, { inRef: true, cycleDepth: 1 })
  parent!: unknown;
}

describe('definitions', () => {
  test('[entity-t191] reads the options with their defaults and sets the FQN', () => {
    const def = entityMeta.of(Product);
    assert.equal(getFqn(Product), 'test.entity.Product');
    assert.equal(def.fqn, 'test.entity.Product');
    testMatch.same(def.isolation, ['tenant']);
    assert.equal(def.hasSoftDelete, true);
    assert.equal(def.unknownFields, 'preserve');
    assert.equal(def.schema, undefined);
    assert.equal(entityMeta.isEntity(Product), true);
    assert.equal(entityMeta.isEntity(Date), false);
  });

  test('[entity-t192] reads the flags, unique and derived fields', () => {
    const fields = entityMeta.of(Product).fields;
    testMatch.same(fields.get('name')?.flags, {
      isFilterable: true,
      isRegexFilterable: false,
      isFavoriteFilter: false,
      isSortable: true,
      isHistoryIgnored: true,
      isHistoryMasked: false,
      isInEvent: false,
      isInList: false,
      isClonable: false,
      isI18n: false,
      isImmutable: false,
      isEncrypted: false,
      isEncryptedSearchable: false,
      isEncryptedClearAccepted: false,
    });
    testMatch.same(fields.get('code')?.unique, { with: [], isCode: false });
    testMatch.like(fields.get('slug')?.derived, { from: ['name'], when: 'insert' });
    assert.equal(fields.get('slug')?.derived?.compute({ name: 'Red Bike' }), 'red bike');
    assert.equal(entityMeta.of(Country).fields.get('name')?.flags.isI18n, true);
  });

  test('[entity-t193] relations take the field mode, else the entity mode', () => {
    const fields = entityMeta.of(Product).fields;
    testMatch.like(fields.get('brand')?.relation, {
      target: Brand,
      mode: 'current',
      isInRef: false,
    });
    testMatch.like(fields.get('markets')?.relation, { mode: 'historical', isMany: true });
    testMatch.like(fields.get('status')?.enum, {
      keys: ['active', 'passive'],
      mode: 'historical',
    });
  });

  test('[entity-t194] a class without @Entity has no definition', () => {
    assert.equal(
      testTool.codeOf(() => entityMeta.of(Date)),
      'leyyo.entity.not-entity',
    );
  });
});

describe('system fields', () => {
  test('[entity-t581] every entity declares the system fields of its records, set by the server only', () => {
    @Entity('test.entity.Note', { mode: 'current' })
    class Note {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('leyyo.core.PlainText')
      text!: string;
      // A system field the class declares itself stays its own.
      @Field('date | undefined')
      updatedAt?: Date;
    }
    testMatch.same(systemFieldsOf(Note), ['createdAt', 'createdBy', 'updatedBy', '_revision']);
    const fields = new Map(fieldsOf(Note).map((f) => [f.name, f]));
    for (const name of systemFieldsOf(Note)) {
      assert.equal(fields.get(name)?.serverSet, true, name);
    }
    // A named type, so GraphQL and OpenAPI show who wrote with its fields.
    assert.ok(JSON.stringify(fields.get('createdBy')?.node).includes('SysUserDto'));
    assert.ok(getFqn(SysUserDto)?.startsWith('leyyo.entity.'));
    // An input never sets them; the entity's own fields are unchanged.
    const parsed = parseInput<Record<string, unknown>>(
      { id: 'n1', text: 'x', createdAt: '2020-01-01T00:00:00Z', _revision: 9 },
      Note,
    );
    assert.equal(parsed['createdAt'], undefined);
    assert.equal(parsed['_revision'], undefined);
    assert.equal(parsed['text'], 'x');
    assert.equal(entityMeta.of(Note).fields.has('createdAt'), false);
  });
});

describe('refs', () => {
  test('[entity-t195] a ref holds only the relations and enums marked inRef', () => {
    testMatch.same(entityMeta.ref(Brand), {
      country: { kind: 'relation', target: Country, mode: 'current', isMany: false, shape: {} },
    });
    testMatch.same(entityMeta.ref(Product), {
      status: {
        kind: 'enum',
        mode: 'historical',
        isMany: false,
        keys: ['active', 'passive'],
        shape: {},
      },
    });
    testMatch.same(entityMeta.ref(Country), {});
  });

  test('[entity-t196] a cycle stays a basic ref by default', () => {
    testMatch.same(entityMeta.ref(Category)['parent']?.shape, {});
  });

  test('[entity-t197] cycleDepth expands the same entity that many more levels', () => {
    const parent = entityMeta.ref(Region)['parent'];
    testMatch.same(parent?.shape['parent']?.shape, {});
    assert.equal(entityMeta.depth(entityMeta.ref(Region)), 2);
  });

  test('[entity-t198] valid entities pass the verification', () => {
    assert.doesNotThrow(() => {
      entityMeta.verify([Country, Brand, Product, Category, Region]);
    });
  });
});

describe('rules', () => {
  test('[entity-t199] checks the entity options when the class is decorated', () => {
    const define =
      (options: object): (() => unknown) =>
      () => {
        @Entity('test.entity.Bad', options)
        class Bad {}
        return Bad;
      };
    assert.equal(
      testTool.codeOf(define({ isolation: ['Tenant'] })),
      'leyyo.entity.invalid-isolation',
    );
    assert.equal(testTool.codeOf(define({ mode: 'live' })), 'leyyo.entity.invalid-mode');
    assert.equal(
      testTool.codeOf(define({ unknownFields: 'keep' })),
      'leyyo.entity.invalid-unknown-fields',
    );
    assert.equal(testTool.codeOf(define({ schema: 0 })), 'leyyo.entity.invalid-schema');
    assert.equal(
      testTool.codeOf(define({ schema: 3, upgrades: { 2: () => undefined } })),
      'leyyo.entity.invalid-upgrades',
    );
    assert.equal(
      testTool.codeOf(define({ upgrades: { 2: () => undefined } })),
      'leyyo.entity.invalid-upgrades',
    );
  });

  test('[entity-t200] a relation or enum needs a mode on the field or the entity', () => {
    @Entity('test.entity.NoMode')
    class NoMode {
      @Enum(['a'])
      kind!: unknown;
    }
    assert.equal(
      testTool.codeOf(() => entityMeta.of(NoMode)),
      'leyyo.entity.missing-mode',
    );
  });

  test('[entity-t201] a relation targets an entity', () => {
    @Entity('test.entity.ToDate', { mode: 'current' })
    class ToDate {
      @Relation(() => Date)
      when!: unknown;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([ToDate]);
      }),
      'leyyo.entity.invalid-relation',
    );
  });

  test('[entity-t202] an entity embeds only global entities or its own isolation', () => {
    @Entity('test.entity.Global', { mode: 'current' })
    class Global {
      @Relation(() => Product)
      product!: unknown;
    }
    @Entity('test.entity.OtherIsolation', { isolation: ['region'], mode: 'current' })
    class OtherIsolation {
      @Relation(() => Product)
      product!: unknown;
    }
    @Entity('test.entity.SameIsolation', { isolation: ['tenant'], mode: 'current' })
    class SameIsolation {
      @Relation(() => Product)
      product!: unknown;
      @Relation(() => Country)
      country!: unknown;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([Global]);
      }),
      'leyyo.entity.isolation-mismatch',
    );
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([OtherIsolation]);
      }),
      'leyyo.entity.isolation-mismatch',
    );
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([SameIsolation]);
      }),
      undefined,
    );
  });

  test('[entity-t203] fields starting with _ belong to the repository', () => {
    @Entity('test.entity.Reserved')
    class Reserved {
      @Field('leyyo.core.Integer')
      _revision!: number;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([Reserved]);
      }),
      'leyyo.entity.reserved-field',
    );
  });

  test('[entity-t204] derived and unique fields name other declared fields', () => {
    @Entity('test.entity.BadDerived')
    class BadDerived {
      @Field('leyyo.core.PlainText')
      @Derived(() => 'x', { from: ['missing'] })
      slug!: string;
    }
    @Entity('test.entity.BadUnique', { isolation: ['tenant'] })
    class BadUnique {
      @Field('leyyo.core.PlainText')
      @Unique({ with: ['tenant', 'nope'] })
      code!: string;
    }
    @Entity('test.entity.GoodUnique', { isolation: ['tenant'] })
    class GoodUnique {
      @Field('leyyo.core.PlainText')
      @Unique({ with: ['tenant'] })
      code!: string;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([BadDerived]);
      }),
      'leyyo.entity.invalid-derived',
    );
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([BadUnique]);
      }),
      'leyyo.entity.invalid-unique',
    );
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([GoodUnique]);
      }),
      undefined,
    );
  });

  test('[entity-t536] a field both derived and unique names the faulty option by its key', () => {
    @Entity('test.entity.DerivedBadUnique', { isolation: ['tenant'] })
    class DerivedBadUnique {
      @Field('leyyo.core.PlainText')
      name!: string;
      @Field('leyyo.core.PlainText')
      @Derived(() => 'x', { from: ['name'] })
      @Unique({ with: ['tenant', 'nope'] })
      slug!: string;
    }
    @Entity('test.entity.UniqueBadDerived', { isolation: ['tenant'] })
    class UniqueBadDerived {
      @Field('leyyo.core.PlainText')
      @Derived(() => 'x', { from: ['missing'] })
      @Unique({ with: ['tenant'] })
      slug!: string;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([DerivedBadUnique]);
      }),
      'leyyo.entity.invalid-unique',
    );
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([UniqueBadDerived]);
      }),
      'leyyo.entity.invalid-derived',
    );
  });

  test('[entity-t205] field decorators check their options', () => {
    assert.equal(
      testTool.codeOf(() => Relation(() => Country, { cycleDepth: -1 })),
      'leyyo.entity.invalid-cycle-depth',
    );
    assert.equal(
      testTool.codeOf(() => Enum([])),
      'leyyo.entity.invalid-enum',
    );
    assert.equal(
      testTool.codeOf(() => Derived(() => 1, { from: [] })),
      'leyyo.entity.invalid-derived',
    );
  });

  test('[entity-t206] warns about a plain text field whose name ends with Id', () => {
    const lines = logger.$testCapture();
    @Entity('test.entity.Loose')
    class Loose {
      @Field('leyyo.core.PlainText')
      brandId!: string;
    }
    entityMeta.verify([Loose]);
    assert.ok(
      lines.map((l) => l.message).includes('a plain text field ends with Id; is it a relation?'),
    );
  });

  test('[entity-t582] @PlainId marks an id of something that is no entity, without the warning', () => {
    const lines = logger.$testCapture();
    @Entity('test.entity.Payment')
    class Payment {
      @Field('leyyo.core.PlainText')
      @PlainId()
      stripeCustomerId!: string;
      @Field('leyyo.core.PlainText')
      orderId!: string;
    }
    entityMeta.verify([Payment]);
    const warned = lines
      .filter((l) => l.message === 'a plain text field ends with Id; is it a relation?')
      .map((l) => (l.fields as { field?: string } | undefined)?.field);
    testMatch.same(warned, ['orderId']);
  });

  test('[entity-t207] system and isolation fields are never relations or enums', () => {
    @Entity('test.entity.SystemRelation', { mode: 'current' })
    class SystemRelation {
      @Relation(() => Country)
      createdBy!: unknown;
    }
    @Entity('test.entity.IsolationRelation', { isolation: ['tenant'], mode: 'current' })
    class IsolationRelation {
      @Relation(() => Country)
      tenant!: unknown;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([SystemRelation]);
      }),
      'leyyo.entity.system-ref',
    );
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([IsolationRelation]);
      }),
      'leyyo.entity.system-ref',
    );
  });

  test('[entity-t208] mark needs a current relation; cascade a single one and an owner with a trash', () => {
    @Entity('test.entity.MarkHistorical', { mode: 'historical' })
    class MarkHistorical {
      @Relation(() => Country, { onDelete: 'mark' })
      country!: unknown;
    }
    @Entity('test.entity.MarkMany', { mode: 'current' })
    class MarkMany {
      @Relation(() => Country, { onDelete: 'mark', isMany: true })
      countries!: unknown;
    }
    @Entity('test.entity.CascadeMany', { mode: 'current' })
    class CascadeMany {
      @Relation(() => Country, { onDelete: 'cascade', isMany: true })
      countries!: unknown;
    }
    @Entity('test.entity.CascadeNoTrash', { mode: 'current', softDelete: false })
    class CascadeNoTrash {
      @Relation(() => Country, { onDelete: 'cascade' })
      country!: unknown;
    }
    assert.doesNotThrow(() => {
      entityMeta.verify([MarkMany]);
    });
    const codes = [MarkHistorical, CascadeMany, CascadeNoTrash].map((cls) =>
      testTool.codeOf(() => {
        entityMeta.verify([cls]);
      }),
    );
    testMatch.same(codes, [
      'leyyo.entity.mark-needs-current',
      'leyyo.entity.cascade-many',
      'leyyo.entity.cascade-needs-trash',
    ]);
  });
});

describe('entity names', () => {
  test('[entity-t556] @Entity takes the namespace of the package and adds the class name', () => {
    const NS = defineNamespace('velo.shop');
    @Entity(NS)
    class Basket {
      @Field('leyyo.core.PlainText')
      id!: string;
    }
    assert.equal(getFqn(Basket), 'velo.shop.Basket');
  });
});
