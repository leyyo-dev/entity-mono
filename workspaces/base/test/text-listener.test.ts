import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { Field, settings } from '@leyyo/core';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  Entity,
  entityContext,
  EntityTextListener,
  I18n,
  InLookup,
  Repo,
  repositories,
  TextSettings,
  type ResourceTextChannel,
} from '@leyyo/entity';
import { recordStores } from '@leyyo/record';

@Entity('test.text.Product')
class Product {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('unknown')
  @I18n()
  @InLookup('name')
  name!: unknown;
  @Field('leyyo.core.PlainText')
  sku!: string;
}

@Entity('test.text.Plain')
class Plain {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

class ProductRepo extends Repo {
  constructor() {
    super(Product, { collection: 'products', ids: 'given' });
  }
}

class PlainRepo extends Repo {
  constructor() {
    super(Plain, { collection: 'plains', ids: 'given' });
  }
}

type Listener = Parameters<ResourceTextChannel['listenResources']>[1];

/** A channel that keeps the listeners, so a test calls them. */
class FakeChannel implements ResourceTextChannel {
  readonly listeners = new Map<string, Listener>();

  listenResources(
    entities: readonly string[],
    listener: Listener,
  ): Promise<{ stop(): Promise<void> }> {
    entities.forEach((e) => this.listeners.set(e, listener));
    return Promise.resolve({
      stop: () => {
        entities.forEach((e) => this.listeners.delete(e));
        return Promise.resolve();
      },
    });
  }
}

let products: ProductRepo;

beforeAll(async () => {
  await MemoryRecordStore.create().attach().connect();
  entityContext.use({ language: () => 'tr' });
  products = new ProductRepo();
  new PlainRepo();
});

afterAll(() => {
  settings.$testReset();
  recordStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('resource texts', () => {
  test('[entity-t394] off by default: nothing is listened to', async () => {
    const channel = new FakeChannel();
    const listener = new EntityTextListener({ channel });
    await listener.start();
    testMatch.same(listener.entities, []);
    await listener.stop();
  });

  test('[entity-t395] a changed resource is written into the I18n fields of its record', async () => {
    settings.$testSet(TextSettings, { shouldTakeResourceTexts: true });
    await products.insert({ id: '42', name: { tr: 'Eski', en: 'Old' }, sku: 'A-1' });
    const channel = new FakeChannel();
    const listener = new EntityTextListener({ channel });
    await listener.start();
    testMatch.same(listener.entities, ['test.text.Product']);
    await channel.listeners.get('test.text.Product')?.('test.text.Product', {
      '42': { name: { tr: 'Yeni', en: 'New' }, sku: { tr: 'ignored' } },
      '43': { name: { tr: 'Yok' } },
      '44': {},
    });
    const record = (await products.get('42')) as unknown as Record<string, unknown>;
    testMatch.same(record['name'], { tr: 'Yeni', en: 'New' });
    assert.equal(record['sku'], 'A-1');
    assert.equal(products.lookup(record).name, 'Yeni');
    await listener.stop();
    assert.equal(channel.listeners.size, 0);
  });
});
