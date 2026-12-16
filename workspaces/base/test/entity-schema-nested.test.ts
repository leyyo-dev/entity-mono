import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import {
  Entity,
  entityContext,
  entitySchema,
  Filterable,
  Relation,
  repositories,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';
import { repoOf } from '@leyyo/entity/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';

@Entity('test.nested-schema.Region', { mode: 'current', softDelete: false })
class Region {
  @Field('leyyo.core.PlainText')
  id!: string;
}

@Entity('test.nested-schema.Country', { mode: 'current', softDelete: false })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  // In the ref, not filterable: its path stays unindexed.
  @Relation(() => Region, { inRef: true, mode: 'historical' })
  region!: unknown;
}

@Entity('test.nested-schema.Brand', { mode: 'current', softDelete: false })
class Brand {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Relation(() => Country, { inRef: true, mode: 'historical' })
  @Filterable()
  country!: unknown;
}

@Entity('test.nested-schema.Product', { isolation: ['tenant'], mode: 'current', softDelete: false })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Relation(() => Brand, { mode: 'historical' })
  @Filterable()
  brand!: unknown;
}

let main: MemoryRecordStore;

beforeAll(async () => {
  main = MemoryRecordStore.create().attach();
  await main.connect();
  entityContext.use({ user: () => 'u1', isolation: { tenant: () => 't1' } });
  repoOf(Region, { collection: 'regions' });
  repoOf(Country, { collection: 'countries' });
  repoOf(Brand, { collection: 'brands' });
  repoOf(Product, { collection: 'products' });
});

afterAll(async () => {
  await main.close();
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('the plan of nested refs', () => {
  test('[entity-t884] a nested ref whose every hop is @Filterable gets an index, isolation first', () => {
    const products = entitySchema.plan().find((c) => c.collection === 'products');
    assert.ok(products !== undefined);
    testMatch.same(products.indexes, [
      { name: 'ix_products_tenant_id_brand_id', fields: ['tenant.id', 'brand.id'] },
      {
        name: 'ix_products_tenant_id_brand_country_id',
        fields: ['tenant.id', 'brand.country.id'],
      },
    ]);
  });
});
