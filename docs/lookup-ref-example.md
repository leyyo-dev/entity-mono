# Lookups and refs: a data model example

```ts
// ── Common shapes ──────────────────────────────────────────────

/** A stored relation or enum value: ids only, never names. */
interface BaseRef<Id extends string = string> {
  id: Id;
}

/** The short form of a record or an enum value, for showing it. */
interface BaseLookup {
  id: string;
  name: string;
}

/** A lookup with display keys. */
interface DisplayLookup extends BaseLookup {
  icon?: string;
  color?: string;
  bgColor?: string;
  url?: string;
}

/** Fields every record has. */
interface SystemFields {
  id: string;
  createdAt: string;
  createdBy: { user?: BaseRef; client?: BaseRef; actor?: BaseRef };
  updatedAt: string;
  updatedBy: { user?: BaseRef; client?: BaseRef; actor?: BaseRef };
  _revision: number;
}

// ── Literals ───────────────────────────────────────────────────

type Region = 'europe' | 'asia' | 'america';
type ProductStatus = 'draft' | 'active' | 'retired';
type PaymentMethod = 'card' | 'cash' | 'transfer';

// ── Refs (what other records store) ────────────────────────────

interface CountryRef extends BaseRef {
  region: BaseRef<Region>;
}

interface BrandRef extends BaseRef {
  country: CountryRef;
}

type CategoryRef = BaseRef;

interface ProductRef extends BaseRef {
  brand: BrandRef;
  status: BaseRef<ProductStatus>;
}

interface CustomerRef extends BaseRef {
  country: CountryRef;
}

type SaleRef = BaseRef;

// ── Master data (mode: current) ────────────────────────────────

interface Country extends SystemFields {
  name: string; // lookup: name
  flag?: string; // lookup: icon
  region: BaseRef<Region>; // in ref
}

interface Brand extends SystemFields {
  name: string; // lookup: name
  code: string; // unique, may be sent instead of the id
  logo?: string; // lookup: icon
  country: CountryRef; // in ref
}

interface Category extends SystemFields {
  name: string; // lookup: name
  parent?: CategoryRef; // tree, role: parent
}

interface Product extends SystemFields {
  title: string; // lookup: name
  sku: string; // unique, may be sent instead of the id
  brand: BrandRef; // in ref
  category: CategoryRef;
  status: BaseRef<ProductStatus>; // in ref; lookup color from it
  listPrice: number; // cents
}

interface Customer extends SystemFields {
  name: string; // lookup: name
  email: string; // pii, not in the lookup
  country: CountryRef; // in ref
  stripeCustomerId?: string; // plain id of another system
}

// ── Transactional (mode: historical) ───────────────────────────

interface Sale extends SystemFields {
  number: string; // unique, lookup: name
  customer: CustomerRef; // keeps the customer's country of the day
  paymentMethod: BaseRef<PaymentMethod>;
  total: number; // cents
  soldAt: string; // ISO 8601, UTC
}

interface SaleLine extends SystemFields {
  sale: SaleRef; // role: parent, onDelete: cascade
  product: ProductRef; // keeps the brand, country and status of the day; onDelete: keep
  quantity: number;
  unitPrice: number; // cents, the price of the day
}

// ── Views (refs filled with lookups, for the front end) ────────

type Filled<R> = {
  [K in keyof R]: K extends 'id' ? R[K] : R[K] extends BaseRef ? Filled<R[K]> : R[K];
} & DisplayLookup;

interface SaleLineView extends Omit<SaleLine, 'sale' | 'product'> {
  sale: Filled<SaleRef>;
  product: Filled<ProductRef>;
}
```
