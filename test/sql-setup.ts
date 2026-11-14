// The setup tests every SQL entity store runs without a server.
import { afterEach, describe, expect, it } from 'vitest';
import { container, DeveloperError, token } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { entityStores } from '@leyyo/entity';
import type { SqlEntityStore } from '@leyyo/entity-sql';

/** The setup of a SQL entity store, as the suite drives it. */
interface SqlStoreSetupLike {
  database(ref: never): SqlStoreSetupLike;
  schema(schema: string): SqlStoreSetupLike;
  attach(): SqlEntityStore;
}

/** What the suite needs of a driver. */
export interface SqlSetupTarget {
  /** The driver's role: `postgres`. */
  readonly role: string;
  /** `XEntityStore.create(name)`. */
  readonly create: (name: string) => SqlStoreSetupLike;
  /** The quoted table `items`, and `x` in the schema `docs`: `"items"` and `"docs"."x"`. */
  readonly tables: readonly [string, string];
  /** Whether the dialect has unique indexes. */
  readonly hasUniqueIndexes: boolean;
  /** Forgets the databases of `@leyyo/sql` after each test: `sqls.$testReset()`. */
  readonly resetDatabases: () => void;
}

/** The `[3.1]` tests of a SQL entity store without a server. */
export function sqlSetupSuite(target: SqlSetupTarget): void {
  const { create } = target;
  describe('[3.1] setup without a server', () => {
    afterEach(() => {
      entityStores.$testReset();
      target.resetDatabases();
    });

    it('[3.1.1] the database is not there before connecting', () => {
      const store = create('early').attach();
      expect(store.isConnected).toBe(false);
      expect(() => store.native).toThrow(DeveloperError);
      expect(store.collection('items').table).toBe(target.tables[0]);
      expect(store.capabilities).toEqual({
        hasUniqueIndexes: target.hasUniqueIndexes,
        hasTransactions: true,
      });
    });

    it('[3.1.2] a missing name or a token of something else is a developer error', async () => {
      expect(
        await testTool.rejectionCodeOf(() =>
          create('none')
            .database('missing' as never)
            .attach()
            .connect(),
        ),
      ).toBe('leyyo.sql.not-found');
      const key = token<object>(`test.entity.${target.role}.NotADatabase`);
      container.provide(key, { useValue: {} });
      expect(
        await testTool.rejectionCodeOf(() =>
          create('wrong')
            .database(key as never)
            .attach()
            .connect(),
        ),
      ).toBe('leyyo.entity.store.wrong-connection');
    });

    it('[3.1.3] a schema is an identifier', () => {
      expect(() => create('bad').schema('a-b').attach()).toThrow(DeveloperError);
      expect(create('own').schema('docs').attach().collection('x').table).toBe(target.tables[1]);
    });
  });
}
