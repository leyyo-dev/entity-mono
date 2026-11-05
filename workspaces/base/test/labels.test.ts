import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineLiteral, Field, Injectable, packageAssets, stereotypes } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { MemoryCache } from '@leyyo/cache/testing';
import { texts } from '@leyyo/common-i18n';
import { documents } from '@leyyo/document';
import { MemoryDocumentStore } from '@leyyo/document/testing';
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

// samet-define:literal
const RegionItems = ['europe', 'asia'] as const;
defineLiteral(RegionItems, 'test.labels.Region');
// samet-define:literal
const StatusItems = ['draft', 'active'] as const;

@Entity('test.labels.Country', { mode: 'current' })
class Country {
  @Field('text') id!: string;
  @Field('object') @Enum(RegionItems, { inPortion: true }) region!: { id: string };
}

@Entity('test.labels.Product', { mode: 'current' })
class Product {
  @Field('text') id!: string;
  @Field('object') @Relation(() => Country, { inPortion: true }) country!: { id: string };
  @Field('object') @Enum(RegionItems, { isMany: true }) markets!: { id: string }[];
  @Field('object') @Enum(StatusItems) status!: { id: string };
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

let root = '';
let language = 'tr';
let products: ProductRepo;
let product: EntityDocument;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'leyyo-labels-'));
  mkdirSync(join(root, 'i18n'));
  writeFileSync(
    join(root, 'i18n', 'tr.json'),
    JSON.stringify({
      'test.labels.Region': { europe: 'Avrupa', asia: 'Asya' },
      'test.labels.Product': {
        meta: { title: 'Ürün', 'title#plural': 'Ürünler' },
        property: { status: 'Durum', 'status#hint': 'Satışta mı' },
        actions: { clone: 'Kopyala' },
        other: { x: 'not a group' },
      },
    }),
  );
  packageAssets.useAppDir(root);
  texts.load();
  await MemoryDocumentStore.create().attach().connect();
  await MemoryCache.create().cache({ prefix: 'labels' }).attach().connect();
  entityContext.use({ language: () => language });
  const countries = new CountryRepo();
  products = new ProductRepo();
  await countries.insert({ id: 'TR', region: { id: 'europe' } });
  product = await products.insert({
    country: { id: 'TR' },
    markets: [{ id: 'europe' }, { id: 'asia' }],
    status: { id: 'active' },
  });
});

afterAll(() => {
  documents.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
  texts.$testReset();
  packageAssets.$testReset();
  rmSync(root, { recursive: true, force: true });
});

describe('[9.1] stereotypes', () => {
  it('[9.1.1] an entity is a dto:entity, a repository a repository even when injectable', () => {
    expect(stereotypes.of(Product)).toMatchObject({ kind: 'dto', sub: 'entity' });
    expect(stereotypes.of(ProductRepo)?.kind).toBe('repository');
    expect(stereotypes.of(CountryRepo)?.kind).toBe('repository');
  });
});

describe('[9.2] enum labels', () => {
  it('[9.2.1] a view names enum values by their texts in the caller language, nested and listed', async () => {
    const view = await products.viewOf(product);
    expect(view['country']).toMatchObject({ region: { id: 'europe', name: 'Avrupa' } });
    expect(view['markets']).toEqual([
      { id: 'europe', name: 'Avrupa' },
      { id: 'asia', name: 'Asya' },
    ]);
  });

  it('[9.2.2] without a text, or a list without an FQN, the value is the name', async () => {
    language = 'de';
    const view = await products.viewOf(product);
    expect(view['markets']).toEqual([
      { id: 'europe', name: 'europe' },
      { id: 'asia', name: 'asia' },
    ]);
    expect(view['status']).toEqual({ id: 'active', name: 'active' });
    language = 'tr';
  });
});

describe('[9.3] entity texts', () => {
  it('[9.3.1] an entity has its meta, property and actions texts in the caller language', () => {
    expect(entityMeta.texts(Product)).toEqual({
      meta: { title: 'Ürün', 'title#plural': 'Ürünler' },
      property: { status: 'Durum', 'status#hint': 'Satışta mı' },
      actions: { clone: 'Kopyala' },
    });
    expect(entityMeta.texts(Product, { language: 'en' })).toEqual({
      meta: {},
      property: {},
      actions: {},
    });
  });
});
