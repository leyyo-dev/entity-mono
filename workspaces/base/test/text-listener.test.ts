import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Field, settings } from '@leyyo/core';
import { MemoryEntityStore } from '@leyyo/entity/testing';
import {
  Entity,
  entityContext,
  EntityTextListener,
  entityStores,
  I18n,
  InPair,
  Repo,
  repositories,
  TextSettings,
  type ResourceTextChannel,
} from '@leyyo/entity';

@Entity('test.text.Product')
class Product {
  @Field('text') id!: string;
  @Field('unknown') @I18n() @InPair('name') name!: unknown;
  @Field('text') sku!: string;
}

@Entity('test.text.Plain')
class Plain {
  @Field('text') id!: string;
  @Field('text') name!: string;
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
  await MemoryEntityStore.create().attach().connect();
  entityContext.use({ language: () => 'tr' });
  products = new ProductRepo();
  new PlainRepo();
});

afterAll(() => {
  settings.$testReset();
  entityStores.$testReset();
  repositories.$testReset();
  entityContext.$testReset();
});

describe('[16.1] resource texts', () => {
  it('[16.1.1] off by default: nothing is listened to', async () => {
    const channel = new FakeChannel();
    const listener = new EntityTextListener({ channel });
    await listener.start();
    expect(listener.entities).toEqual([]);
    await listener.stop();
  });

  it('[16.1.2] a changed resource is written into the I18n fields of its record', async () => {
    settings.$testSet(TextSettings, { shouldTakeResourceTexts: true });
    await products.insert({ id: '42', name: { tr: 'Eski', en: 'Old' }, sku: 'A-1' });
    const channel = new FakeChannel();
    const listener = new EntityTextListener({ channel });
    await listener.start();
    expect(listener.entities).toEqual(['test.text.Product']);
    await channel.listeners.get('test.text.Product')?.('test.text.Product', {
      '42': { name: { tr: 'Yeni', en: 'New' }, sku: { tr: 'ignored' } },
      '43': { name: { tr: 'Yok' } },
      '44': {},
    });
    const record = (await products.get('42')) as unknown as Record<string, unknown>;
    expect(record['name']).toEqual({ tr: 'Yeni', en: 'New' });
    expect(record['sku']).toBe('A-1');
    expect(products.pair(record).name).toBe('Yeni');
    await listener.stop();
    expect(channel.listeners.size).toBe(0);
  });
});
