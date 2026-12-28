import { metricFactory, testResets, type MetricCounter, type MetricGauge } from '@leyyo/core';

/**
 * The Prometheus metrics of the reads that wait to be written, created through `metricFactory` of
 * `@leyyo/core` at their first use. The only label is the entity: no user, id or filter.
 * @internal
 */
class ReadMetrics {
  private _waiting: MetricGauge | undefined;
  private _oldest: MetricGauge | undefined;
  private _failed: MetricCounter | undefined;
  private _lost: MetricCounter | undefined;
  /** The value each gauge holds, by entity: a gauge of the core only goes up and down. */
  private readonly _waitingValues = new Map<string, number>();
  private readonly _oldestValues = new Map<string, number>();

  /** Sets the reads of an entity that wait, and the age of the oldest one. */
  waiting(entity: string, count: number, oldestSeconds: number): void {
    this._waiting ??= metricFactory.createGauge({
      name: 'entity_reads_waiting',
      help: 'Reads of an entity that wait to be written, as of the last try to write',
      labelNames: ['entity'],
    });
    this._oldest ??= metricFactory.createGauge({
      name: 'entity_reads_oldest_seconds',
      help: 'Age of the oldest read that waits, as of the last try to write',
      labelNames: ['entity'],
    });
    this._set(this._waiting, this._waitingValues, entity, count);
    this._set(this._oldest, this._oldestValues, entity, oldestSeconds);
  }

  /** Counts a write of reads that failed; 0 makes the series exist. */
  failed(entity: string, count: number): void {
    this._failed ??= metricFactory.createCounter({
      name: 'entity_reads_write_failures_total',
      help: 'Writes of the reads of an entity that failed; they are tried again',
      labelNames: ['entity'],
    });
    this._failed.inc({ entity }, count);
  }

  /** Counts reads that are lost for good; 0 makes the series exist. */
  lost(entity: string, count: number): void {
    this._lost ??= metricFactory.createCounter({
      name: 'entity_reads_lost_total',
      help: 'Reads of an entity dropped unwritten: too many waited, or the process stopped',
      labelNames: ['entity'],
    });
    this._lost.inc({ entity }, count);
  }

  /** Only for tests: forgets the metrics, so they are created again at their next use. */
  $testReset(): void {
    this._waiting = undefined;
    this._oldest = undefined;
    this._failed = undefined;
    this._lost = undefined;
    this._waitingValues.clear();
    this._oldestValues.clear();
  }

  private _set(
    gauge: MetricGauge,
    values: Map<string, number>,
    entity: string,
    value: number,
  ): void {
    const delta = value - (values.get(entity) ?? 0);
    values.set(entity, value);
    if (delta < 0) {
      gauge.dec({ entity }, -delta);
    } else {
      // Also by 0: the series exists from the first read on.
      gauge.inc({ entity }, delta);
    }
  }
}

/**
 * The metrics of the reads that wait.
 * @internal
 */
export const readMetrics = new ReadMetrics();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.read-metrics', () => {
  readMetrics.$testReset();
});
