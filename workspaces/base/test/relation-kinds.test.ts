import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Dto, Field, fieldsOf, Fqn, PartialType, type AnyClass } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  Entity,
  entityMeta,
  FileRelation,
  Filterable,
  Inverse,
  Relation,
  Unique,
} from '@leyyo/entity';

@Entity('test.kinds.Company', { mode: 'current' })
class Company {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Inverse(() => Order, 'company')
  orders?: unknown;
  @Inverse(() => Profile, 'company')
  profile?: unknown;
}

@Entity('test.kinds.Profile', { mode: 'current' })
class Profile {
  @Field('object')
  @Relation(() => Company)
  @Unique()
  company!: { id: string };
}

@Entity('test.kinds.Tag', { mode: 'current' })
class Tag {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.kinds.Order', { mode: 'historical' })
class Order {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  number!: string;
  @Field('object')
  @Relation(() => Company)
  company!: { id: string };
  @Field('object')
  @Relation(() => Company)
  @Unique({ with: ['number'] })
  issuer!: { id: string };
  @Field('object')
  @Relation(() => Tag, { isMany: true })
  tags!: { id: string }[];
}

@Entity('test.kinds.Line', { mode: 'historical' })
class Line {
  @Field('object')
  @Relation(() => Order, { role: 'parent' })
  order!: { id: string };
  @Field('object')
  @Relation(() => Order, { role: 'parent', mode: 'historical', onDelete: 'keep' })
  source!: { id: string };
  @Field('object')
  @Relation(() => Tag)
  tag!: { id: string };
}

@Entity('test.kinds.Folder', { mode: 'historical', onDelete: 'keep' })
class Folder {
  @Field('object')
  @Relation(() => Folder, { role: 'parent' })
  parent?: { id: string };
  @Inverse(() => Folder, 'parent')
  children?: unknown;
}

const relationOf = (cls: AnyClass, field: string) => entityMeta.of(cls).fields.get(field)?.relation;

/** The JSON Schema part of a field's rules, as `@leyyo/doc` reads it. */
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

describe('relation kinds', () => {
  test('[entity-t659] a relation is many-to-one, one-to-one with @Unique alone, many-to-many with isMany', () => {
    assert.equal(relationOf(Order, 'company')?.kind, 'many-to-one');
    assert.equal(relationOf(Profile, 'company')?.kind, 'one-to-one');
    // Unique together with other fields: many records may still point at one company.
    assert.equal(relationOf(Order, 'issuer')?.kind, 'many-to-one');
    assert.equal(relationOf(Order, 'tags')?.kind, 'many-to-many');
    testMatch.same(
      entityMeta
        .graph([Company, Profile, Tag, Order])
        .edgesFrom(Order)
        .map((e) => [e.field, e.kind, e.role]),
      [
        ['company', 'many-to-one', 'peer'],
        ['issuer', 'many-to-one', 'peer'],
        ['tags', 'many-to-many', 'peer'],
      ],
    );
  });

  test('[entity-t660] an inverse side mirrors the relation it names and is not stored', () => {
    entityMeta.verify([Company, Profile, Order, Folder]);
    const fields = entityMeta.of(Company).fields;
    testMatch.like(fields.get('orders')?.inverse, {
      target: Order,
      field: 'company',
      kind: 'one-to-many',
      role: 'peer',
    });
    testMatch.like(fields.get('profile')?.inverse, { kind: 'one-to-one' });
    assert.equal(fields.get('orders')?.relation, undefined);
    // Not a field of the DTO, so no input, answer or schema carries it.
    assert.equal(
      fieldsOf(Company).some((f) => f.name === 'orders'),
      false,
    );
    testMatch.like(entityMeta.of(Folder).fields.get('children')?.inverse, {
      kind: 'one-to-many',
      role: 'parent',
    });
  });

  test('[entity-t661] the start refuses an inverse that is no relation back to its entity', () => {
    @Entity('test.kinds.Shop', { mode: 'current' })
    class Shop {
      @Inverse(() => Order, 'company')
      orders?: unknown;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([Shop]);
      }),
      'leyyo.entity.invalid-inverse',
    );

    @Entity('test.kinds.Mall', { mode: 'current' })
    class Mall {
      @Inverse(() => Order, 'number')
      orders?: unknown;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([Mall]);
      }),
      'leyyo.entity.invalid-inverse',
    );

    @Entity('test.kinds.Kiosk', { mode: 'current' })
    class Kiosk {
      @Inverse(() => Date, 'company')
      orders?: unknown;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([Kiosk]);
      }),
      'leyyo.entity.invalid-inverse',
    );
    assert.equal(
      testTool.codeOf(() => entityMeta.of(Kiosk).fields.get('orders')?.inverse?.kind),
      'leyyo.entity.invalid-inverse',
    );
  });

  test('[entity-t662] an inverse carries no @Field and no other entity decorator', () => {
    @Entity('test.kinds.Holding', { mode: 'current' })
    class Holding {
      @Field('object[] | undefined')
      @Inverse(() => Order, 'company')
      orders?: unknown;
    }
    assert.equal(
      testTool.codeOf(() => {
        entityMeta.verify([Holding]);
      }),
      'leyyo.entity.invalid-inverse',
    );

    @Entity('test.kinds.Group', { mode: 'current' })
    class Group {
      @Filterable()
      @Inverse(() => Order, 'company')
      orders?: unknown;
    }
    assert.equal(
      testTool.codeOf(() => entityMeta.of(Group)),
      'leyyo.entity.invalid-inverse',
    );
    assert.equal(
      testTool.codeOf(() => Inverse(() => Order, 'Company')),
      'leyyo.entity.invalid-inverse',
    );
  });
});

describe('relation roles', () => {
  test('[entity-t663] a parent relation cascades and follows its parent; a peer keeps the defaults', () => {
    testMatch.like(relationOf(Line, 'order'), {
      role: 'parent',
      onDelete: 'cascade',
      mode: 'current',
    });
    testMatch.like(relationOf(Line, 'tag'), { role: 'peer', onDelete: 'keep', mode: 'historical' });
    // The parent's defaults win over the entity's.
    testMatch.like(relationOf(Folder, 'parent'), {
      role: 'parent',
      onDelete: 'cascade',
      mode: 'current',
    });
  });

  test('[entity-t664] the options given win over the defaults of a parent', () => {
    testMatch.like(relationOf(Line, 'source'), {
      role: 'parent',
      onDelete: 'keep',
      mode: 'historical',
    });
  });

  test('[entity-t665] a role is parent or peer, and a parent is single', () => {
    assert.equal(
      testTool.codeOf(() => Relation(() => Order, { role: 'owner' as 'parent' })),
      'leyyo.entity.invalid-role',
    );
    assert.equal(
      testTool.codeOf(() => Relation(() => Order, { role: 'parent', isMany: true })),
      'leyyo.entity.invalid-role',
    );
  });
});

describe('relation schema', () => {
  test('[entity-t666] the JSON Schema of a relation field gives its target, kind and role', () => {
    testMatch.same(schemaOf(Order, 'company'), {
      'x-leyyo': { relation: { target: 'test.kinds.Company', kind: 'many-to-one', role: 'peer' } },
    });
    testMatch.same(schemaOf(Profile, 'company'), {
      'x-leyyo': { relation: { target: 'test.kinds.Company', kind: 'one-to-one', role: 'peer' } },
    });
    testMatch.same(schemaOf(Order, 'tags'), {
      'x-leyyo': { relation: { target: 'test.kinds.Tag', kind: 'many-to-many', role: 'peer' } },
    });
    testMatch.same(schemaOf(Line, 'order'), {
      'x-leyyo': { relation: { target: 'test.kinds.Order', kind: 'many-to-one', role: 'parent' } },
    });
    // A DTO mapped from the entity (the body of an update) says the same.
    testMatch.same(schemaOf(PartialType(Line), 'order'), {
      'x-leyyo': { relation: { target: 'test.kinds.Order', kind: 'many-to-one', role: 'parent' } },
    });
  });
});

describe('file relation schema', () => {
  test('[entity-t814] a file relation gives its widget and, wrapped, the DTO of its custom values', () => {
    @Fqn('test.kinds.Caption')
    @Dto()
    class Caption {
      @Field('string')
      text!: string;
    }
    @Entity('test.kinds.Album', { mode: 'current' })
    class Album {
      @Field('leyyo.core.PlainText')
      id!: string;
      @Field('object | undefined')
      @FileRelation()
      cover?: unknown;
      @Field('object[] | undefined')
      @FileRelation({ isMany: true })
      photos?: unknown;
      @Field('object | undefined')
      @FileRelation({ isWrapped: true, custom: () => Caption })
      manual?: unknown;
    }
    testMatch.same(schemaOf(Album, 'cover'), { 'x-leyyo': { widgets: ['file'], file: {} } });
    testMatch.same(schemaOf(Album, 'photos'), {
      'x-leyyo': { widgets: ['multi-file'], file: { isMany: true } },
    });
    testMatch.same(schemaOf(Album, 'manual'), {
      'x-leyyo': { widgets: ['file'], file: { isWrapped: true, custom: 'test.kinds.Caption' } },
    });
    assert.equal(
      testTool.codeOf(() => FileRelation({ custom: () => Caption })),
      'leyyo.entity.invalid-file-relation',
    );
  });
});
