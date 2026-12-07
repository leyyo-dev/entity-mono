import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { defineLiteral, Field, Injectable, packageAssets, stereotypes } from '@leyyo/core';
import { testKit, type TestFolder } from '@leyyo/test';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { texts } from '@leyyo/common-i18n';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  Enum,
  entityMeta,
  Relation,
  Repo,
  repositories,
  type EntityDocument,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';

// leyyo-define:literal
const RegionItems = ['europe', 'asia'] as const;
defineLiteral(RegionItems, 'test.labels.Region');
// leyyo-define:literal
const StatusItems = ['draft', 'active'] as const;
// leyyo-define:literal
const ToneItems = ['warm', 'cool'] as const;
defineLiteral(ToneItems, 'test.labels.Tone', {
  display: { warm: { icon: 'sun', color: '#d32f2f', url: 'https://example.com/warm' } },
});

@Entity('test.labels.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Enum(RegionItems, { inRef: true })
  region!: { id: string };
}

@Entity('test.labels.Product', { mode: 'current' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Country, { inRef: true })
  country!: { id: string };
  @Field('object[]')
  @Enum(RegionItems, { isMany: true })
  markets!: { id: string }[];
  @Field('object')
  @Enum(StatusItems)
  status!: { id: string };
  @Field('object[]')
  @Enum(ToneItems, { isMany: true })
  tones!: { id: string }[];
}

@Injectable()
class CountryRepo extends Repo {
  constructor() {
    super(Country, { collection: 'countries', ids: 'given' });
  }
}
class ProductRepo extends Repo {
  constructor() {
    super(Product, { collection: 'products' });
  }
}

let root: TestFolder;
let language = 'tr';
let products: ProductRepo;
let product: EntityDocument;

beforeAll(async () => {
  root = testKit.tempFolder({
    'i18n/tr.json': JSON.stringify({
      'test.labels.Region': { europe: 'Avrupa', asia: 'Asya' },
      'test.labels.Product': {
        meta: { title: 'Ürün', 'title#plural': 'Ürünler' },
        property: { status: 'Durum', 'status#hint': 'Satışta mı' },
        actions: { clone: 'Kopyala' },
        other: { x: 'not a group' },
      },
    }),
  });
  packageAssets.useAppDir(root.path);
  texts.load();
  await MemoryRecordStore.create().attach().connect();
  await CacheMemory.create().configure({ prefix: 'labels' }).attach().connect();
  entityContext.use({ language: () => language });
  const countries = new CountryRepo();
  products = new ProductRepo();
  await countries.insert({ id: 'TR', region: { id: 'europe' } });
  product = await products.insert({
    country: { id: 'TR' },
    markets: [{ id: 'europe' }, { id: 'asia' }],
    status: { id: 'active' },
    tones: [{ id: 'warm' }, { id: 'cool' }],
  });
});

afterAll(() => {
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  texts.$testReset();
  packageAssets.$testReset();
  root.remove();
});

describe('stereotypes', () => {
  test('[entity-t187] an entity is a dto:entity, a repository a repository even when injectable', () => {
    testMatch.like(stereotypes.of(Product), { kind: 'dto', sub: 'entity' });
    assert.equal(stereotypes.of(ProductRepo)?.kind, 'repository');
    assert.equal(stereotypes.of(CountryRepo)?.kind, 'repository');
  });
});

describe('enum labels', () => {
  test('[entity-t188] a view names enum values by their texts in the caller language, nested and listed', async () => {
    const view = await products.viewOf(product);
    testMatch.like(view['country'], { region: { id: 'europe', name: 'Avrupa' } });
    testMatch.same(view['markets'], [
      { id: 'europe', name: 'Avrupa' },
      { id: 'asia', name: 'Asya' },
    ]);
  });

  test('[entity-t189] without a text, or a list without an FQN, the value is the name', async () => {
    language = 'de';
    const view = await products.viewOf(product);
    testMatch.same(view['markets'], [
      { id: 'europe', name: 'europe' },
      { id: 'asia', name: 'asia' },
    ]);
    testMatch.same(view['status'], { id: 'active', name: 'active' });
    language = 'tr';
  });

  test('[entity-t655] a list with display fields fills them next to the name, a DisplayLookup; its values without one and other lists stay a BaseLookup', async () => {
    const view = await products.viewOf(product);
    testMatch.same(view['tones'], [
      { id: 'warm', name: 'warm', icon: 'sun', color: '#d32f2f', url: 'https://example.com/warm' },
      { id: 'cool', name: 'cool' },
    ]);
    testMatch.same(view['status'], { id: 'active', name: 'active' });
    // Stored as refs of the key only: the display fields are filled on the way out.
    const stored = await products.get(String(product['id']));
    testMatch.same(stored['tones'], [{ id: 'warm' }, { id: 'cool' }]);
  });
});

describe('entity texts', () => {
  test('[entity-t190] an entity has its meta, property and actions texts in the caller language', () => {
    testMatch.same(entityMeta.texts(Product), {
      meta: { title: 'Ürün', 'title#plural': 'Ürünler' },
      property: { status: 'Durum', 'status#hint': 'Satışta mı' },
      actions: { clone: 'Kopyala' },
    });
    testMatch.same(entityMeta.texts(Product, { language: 'en' }), {
      meta: {},
      property: {},
      actions: {},
    });
  });
});
