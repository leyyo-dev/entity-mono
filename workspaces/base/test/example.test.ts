/**
 * An example schema with refs four levels deep: a product stores its supplier, the supplier's
 * city, the city's country and the country's region. Order lines keep the product as it was sold.
 */
import { afterAll, beforeAll, describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { Field } from '@leyyo/core';
import { cache } from '@leyyo/cache';
import { CacheMemory } from '@leyyo/cache/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  entityMeta,
  Enum,
  Filterable,
  I18n,
  InLookup,
  Relation,
  Repo,
  repositories,
  Sortable,
  Unique,
  type EntityDocument,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';

// leyyo-define:literal
const RegionItems = ['europe', 'asia', 'america'] as const;
// leyyo-define:literal
const ProductStatusItems = ['draft', 'active', 'retired'] as const;

// ── Global reference data ────────────────────────────────────────────────

@Entity('velo.shop.Country', { mode: 'current' })
class Country {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('unknown')
  @I18n()
  @InLookup('name')
  name!: Record<string, string>;
  @Field('leyyo.core.PlainText')
  @InLookup('icon')
  flag!: string;
  @Field('object')
  @Enum(RegionItems, { inRef: true })
  region!: { id: string };
}

@Entity('velo.shop.City', { mode: 'current' })
class City {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('object')
  @Relation(() => Country, { inRef: true })
  country!: { id: string };
}

// ── Data of a tenant ─────────────────────────────────────────────────────

@Entity('velo.shop.Supplier', { isolation: ['tenant'], mode: 'current' })
class Supplier {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  name!: string;
  @Field('object')
  @Relation(() => City, { inRef: true })
  city!: { id: string };
}

@Entity('velo.shop.Category', { isolation: ['tenant'], mode: 'current' })
class Category {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
  @Field('object | undefined')
  @Relation(() => Category, { inRef: true, cycleDepth: 1 })
  parent?: { id: string };
}

@Entity('velo.shop.Product', { isolation: ['tenant'], mode: 'current' })
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  code!: string;
  @Field('leyyo.core.PlainText')
  @InLookup('name')
  @Filterable()
  @Sortable()
  title!: string;
  @Field('object')
  @Relation(() => Supplier, { inRef: true })
  supplier!: { id: string };
  @Field('object')
  @Relation(() => Category, { inRef: true })
  category!: { id: string };
  @Field('object')
  @Enum(ProductStatusItems, { inRef: true })
  @Filterable()
  status!: {
    id: string;
  };
}

// ── Facts: they keep history ─────────────────────────────────────────────

@Entity('velo.shop.Order', { isolation: ['tenant'], mode: 'historical' })
class Order {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  @Unique()
  number!: string;
}

@Entity('velo.shop.OrderLine', { isolation: ['tenant'], mode: 'historical' })
class OrderLine {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('object')
  @Relation(() => Order, { onDelete: 'cascade' })
  order!: { id: string };
  @Field('object')
  @Relation(() => Product)
  product!: { id: string };
  @Field('leyyo.core.Integer')
  quantity!: number;
}

// ── Repositories ─────────────────────────────────────────────────────────

class CountryRepo extends Repo {
  constructor() {
    super(Country, { collection: 'countries', cache: 'main', ids: 'given' });
  }
}
class CityRepo extends Repo {
  constructor() {
    super(City, { collection: 'cities', cache: 'main', ids: 'given' });
  }
}
class SupplierRepo extends Repo {
  constructor() {
    super(Supplier, { collection: 'suppliers', cache: 'main' });
  }
}
class CategoryRepo extends Repo {
  constructor() {
    super(Category, { collection: 'categories', cache: 'main', ids: 'given' });
  }
}
class ProductRepo extends Repo {
  constructor() {
    super(Product, { collection: 'products', cache: 'main' });
  }
}
class OrderRepo extends Repo {
  constructor() {
    super(Order, { collection: 'orders', cache: 'main' });
  }
}
class OrderLineRepo extends Repo {
  constructor() {
    super(OrderLine, { collection: 'order_lines', cache: 'main' });
  }
}

let products: ProductRepo;
let lines: OrderLineRepo;
let product: EntityDocument;
let line: EntityDocument;

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  await CacheMemory.create('main').configure({ prefix: 'example' }).attach().connect();
  entityContext.use({ user: () => 'u-1', language: () => 'tr', isolation: { tenant: () => 't1' } });

  const countries = new CountryRepo();
  const cities = new CityRepo();
  const suppliers = new SupplierRepo();
  const categories = new CategoryRepo();
  products = new ProductRepo();
  const orders = new OrderRepo();
  lines = new OrderLineRepo();

  await countries.insert({
    id: 'TR',
    name: { tr: 'Türkiye', en: 'Turkey' },
    flag: 'flag-tr.svg',
    region: { id: 'europe' },
  });
  await cities.insert({ id: 'IST', name: 'İstanbul', country: { id: 'TR' } });
  const supplier = await suppliers.insert({ name: 'Anadolu Tekstil', city: { id: 'IST' } });
  await categories.insert({ id: 'c1', name: 'Giyim' });
  await categories.insert({ id: 'c2', name: 'Erkek', parent: { id: 'c1' } });
  await categories.insert({ id: 'c3', name: 'Gömlek', parent: { id: 'c2' } });

  // Only ids go in; the repository fills every ref from the stored sources.
  product = await products.insert({
    code: 'SH-1',
    title: 'Keten Gömlek',
    supplier: { id: supplier['id'] },
    category: { id: 'c3' },
    status: { id: 'active' },
  });
  const order = await orders.insert({ number: 'O-1001' });
  line = await lines.insert({
    order: { id: order['id'] },
    product: { id: product['id'] },
    quantity: 2,
  });
});

afterAll(() => {
  recordStores.$testReset();
  cache.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('stored refs', () => {
  test('[entity-t154] a product stores its supplier four levels deep, and the category twice up', () => {
    testMatch.same(product['supplier'], {
      id: testMatch.anyOf(String),
      city: { id: 'IST', country: { id: 'TR', region: { id: 'europe' } } },
    });
    testMatch.same(product['category'], { id: 'c3', parent: { id: 'c2', parent: { id: 'c1' } } });
  });

  test('[entity-t155] an order line stores the product as it was sold, its ref included', () => {
    testMatch.same(line['product'], {
      id: product['id'],
      supplier: product['supplier'],
      category: product['category'],
      status: { id: 'active' },
    });
  });
});

describe('filled views', () => {
  test('[entity-t156] every level gets its lookup, in the caller language', async () => {
    const view = await lines.viewOf(line);
    testMatch.like(view['product'], {
      name: 'Keten Gömlek',
      supplier: {
        name: 'Anadolu Tekstil',
        city: {
          name: 'İstanbul',
          country: { id: 'TR', name: 'Türkiye', icon: 'flag-tr.svg', region: { id: 'europe' } },
        },
      },
      category: { name: 'Gömlek', parent: { name: 'Erkek', parent: { name: 'Giyim' } } },
    });
  });
});

describe('dependency graph', () => {
  test('[entity-t157] finds a country through every level, and stops following at a historical hop', () => {
    const paths = entityMeta
      .graph([Country, City, Supplier, Category, Product, Order, OrderLine])
      .pathsTo(Country)
      .map((p) => `${p.owner.name}.${p.path} ${p.isCurrent ? 'current' : 'historical'}`)
      .sort();
    testMatch.same(paths, [
      'City.country current',
      'OrderLine.product.supplier.city.country historical',
      'Product.supplier.city.country current',
      'Supplier.city.country current',
    ]);
  });

  test('[entity-t158] a deleted order takes its lines with it', () => {
    const edges = entityMeta.graph([Order, OrderLine]).edgesTo(Order);
    testMatch.same(
      edges.map((e) => `${e.owner.name}.${e.field} ${e.onDelete}`),
      ['OrderLine.order cascade'],
    );
  });
});
