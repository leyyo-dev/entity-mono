import { testResets } from '@leyyo/core';

/**
 * The entities whose records a feed besides search copies elsewhere (the ClickHouse mirror of
 * `@leyyo/entity-clickhouse`): a write of such a record leaves `entity.record-written` in the
 * outbox, in the record's transaction, and a trash, recover or remove its event, as for a searched
 * entity (`docs/search.md`, section 4).
 */
export interface RecordFeeds {
  /** A feed follows the entity of the FQN from now on; returns what stops it. */
  follow(fqn: string): () => void;
  /** Whether a feed follows the entity of the FQN. */
  isFollowed(fqn: string): boolean;
  /** Only for tests: forgets every feed. */
  $testReset(): void;
}

class RecordFeedsImpl implements RecordFeeds {
  // How many feeds follow each entity, by FQN.
  private readonly _counts = new Map<string, number>();

  follow(fqn: string): () => void {
    this._counts.set(fqn, (this._counts.get(fqn) ?? 0) + 1);
    let isStopped = false;
    return () => {
      if (isStopped) {
        return;
      }
      isStopped = true;
      const count = (this._counts.get(fqn) ?? 1) - 1;
      if (count > 0) {
        this._counts.set(fqn, count);
      } else {
        this._counts.delete(fqn);
      }
    };
  }

  isFollowed(fqn: string): boolean {
    return this._counts.has(fqn);
  }

  $testReset(): void {
    this._counts.clear();
  }
}

/** The entities whose records a feed besides search copies elsewhere. */
export const recordFeeds: RecordFeeds = new RecordFeedsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.record-feeds', () => {
  recordFeeds.$testReset();
});
