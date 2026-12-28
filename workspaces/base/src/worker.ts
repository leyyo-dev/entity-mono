import { backgroundWork, hub, logger, settings, type AnyClass } from '@leyyo/core';
import type { CascadeAction } from './cascade-action.ts';
import type { EntityEvent } from './entity-event.ts';
import { entityNames } from './entity-names.ts';
import type { EntityGraph } from './graph.ts';
import { fieldPath } from './field-path.ts';
import { entityMeta } from './meta.ts';
import { entityEventCheck } from './entity-event-check.ts';
import { entityFiles } from './file-relations.ts';
import { entityLoops, type EntityLoop } from './loop-host.ts';
import {
  ENTITY_TOPICS,
  type EntityEventData,
  type ExchangeEventData,
  type OutboxEvent,
  type OutboxHandler,
  type SchemaEventData,
  type FilesEventData,
} from './outbox.ts';
import { BulkUnreadableError } from './errors/bulk-unreadable.error.ts';
import { WorkerStoppedError } from './errors/worker-stopped.error.ts';
import type { BulkOptions, BulkProgress, Repo } from './repo.ts';
import { polymorphicParents } from './polymorphic-parents.ts';
import { lookupSources } from './relations.ts';
import { repositories } from './repositories.ts';
import { TrashSettings } from './trash.settings.ts';
import { WorkerSettings } from './worker.settings.ts';
import { FQN } from './leyyo/namespace.ts';

/**
 * How hard the entity worker works; a batch setting left out is read from `WorkerSettings` at
 * every event, so a change of the settings is seen while running.
 */
export interface EntityWorkerOptions extends BulkOptions {
  /** Whether it removes expired trash at the intervals of `TrashSettings`; `true` by default. */
  readonly purgesTrash?: boolean;
  /**
   * Whether `start` protects the clear values of `@Encrypted` fields of every repository in the
   * background (`encryptStored`): for the deploy that made a field encrypted. Every pod that starts
   * reads every record with a value in such a field, so it is turned off again after that deploy;
   * `false` by default. Where the worker runs through `tick` (under `isolateBackgroundWorkHost`,
   * or never started under a platform cron) the ticks do it instead, awaited and within their
   * deadline, each going on where the one before ended.
   */
  readonly encryptsStored?: boolean;
}

const log = logger.named(FQN.of('EntityWorker'));

/** The events of a source whose deletes owners act on (`onDelete` other than `keep`). */
const DELETE_EVENTS: readonly EntityEvent[] = ['record-trashed', 'record-removed'];

/** The cascade action of each delete event. */
const DELETE_ACTIONS: Readonly<Record<'record-trashed' | 'record-removed', CascadeAction>> = {
  'record-trashed': 'trash',
  'record-removed': 'remove',
};

/**
 * Runs the bulk jobs that entity events start: propagation of changed refs to the owners that
 * follow them, and the `mark` and `cascade` of deleted sources. Every job reads the current state of
 * the source, never the event's copy, and works in batches that a crash or a second delivery
 * continues safely.
 *
 * It needs its topics from the hub of `@leyyo/core` (`hub.need('entity', ...)`, mode `shared`: one
 * pod of the service takes each event, and a job that fails fails the event, so the broker tries it
 * again and moves it to its dead letters at last). The application gives the hub where topics are
 * heard (`hub.useTopics(brokerHubTopics(broker))`). The topics are the shared ones of
 * `ENTITY_TOPICS`, the `{entity}.ref-changed` of every entity another one follows through a
 * `current` ref path, and the `{entity}.record-trashed` and
 * `.record-removed` of every entity a relation with an `onDelete` other than `keep` points to,
 * and of every entity a polymorphic parent that cascades may name (its closed targets, else every
 * entity the service knows: its repositories and its remotes, also those added after `start`).
 *
 * ```ts
 * const worker = new EntityWorker();
 * entityLoops.add(worker); // started when the application is ready, stopped when it drains
 * // or by hand: await worker.start() in @OnReady, await worker.stop() in @OnDrain
 * // the trash purge without a loop of its own, at a platform cron: await worker.tick(deadline)
 * ```
 *
 * Without a broker it is a handler of the outbox relay (`EntityOutbox.create().configure({ handlers: [worker] })` of `@leyyo/entity/outbox`).
 * Owners are updated only through repositories of this service; an owner entity without one is
 * left to the service that has it.
 */
export class EntityWorker implements OutboxHandler, EntityLoop {
  private readonly _options: EntityWorkerOptions;
  /** The needs of the hub, by topic. */
  private readonly _needs = new Map<string, () => void>();
  private _isStarted = false;
  private _stopAdded: (() => void) | undefined;
  private _graphCache: EntityGraph | undefined;
  private _purging: Promise<void> | undefined;
  private _encrypting: Promise<void> | undefined;
  /** The run of `encryptsStored` of a tick, so `stop` waits for it and no second tick joins it. */
  private _encryptingTick: Promise<void> | undefined;
  /** How far the ticks came with `encryptsStored`, by entity; in memory, for this worker only. */
  private readonly _encryptProgress = new Map<string, BulkProgress>();
  /** The entities whose stored values the ticks protected to the end. */
  private readonly _encrypted = new Set<string>();
  private _wake: (() => void) | undefined;
  /** When the last purge of a tick began (`Date.now()`); a tick purges again after the interval. */
  private _purgedAt: number | undefined;
  /** Aborted by `stop`, so running jobs end between two records; a new one after it. */
  private _stopper = new AbortController();

  /** Takes the batch settings. */
  constructor(options: EntityWorkerOptions = {}) {
    this._options = options;
  }

  /** The topics needed now; empty before `start`. */
  get topics(): readonly string[] {
    return [...this._needs.keys()].sort();
  }

  /**
   * Needs the entity topics from the hub, and those of the entities whose repositories are made
   * later; then asks every repository whether its stored records are older than its schema
   * (`requestUpgrade`) or lack an exchange currency (`requestExchange`): after a deploy that raised
   * a schema or added a currency, one worker of the service brings them up to date. Then it removes
   * expired trash (`purgeTrash`) at intervals, in every pod; a second pod finds nothing to do.
   * Under `isolateBackgroundWorkHost` (`entityLoops.isTickOnly`) it starts no purge loop: the
   * purge runs only at `tick`.
   * With `encryptsStored` it protects the clear values of encrypted fields in the background
   * (`encryptStored`); under `isolateBackgroundWorkHost` it starts no such job either, since a
   * job nobody awaits is frozen when the call that started the worker ends: the ticks run it.
   */
  async start(): Promise<void> {
    if (this._isStarted) {
      return;
    }
    this._isStarted = true;
    // A repository or a remote added later: a repository may come with entities defined later
    // (the graph is read again), and either is a target of an open polymorphic parent.
    this._stopAdded = lookupSources.onAdded(() => {
      this._graphCache = undefined;
      this._follow();
    });
    this._follow();
    await hub.whenSynced();
    for (const repo of repositories.list()) {
      if (await repo.requestUpgrade()) {
        log.info('stored records are older than the schema', { entity: repo.definition.fqn });
      }
      if (await repo.requestRollups()) {
        log.info('stored records lack a rollup', { entity: repo.definition.fqn });
      }
      if (await repo.requestExchange()) {
        log.info('stored exchange amounts lack a currency', { entity: repo.definition.fqn });
      }
    }
    // On an edge or function host a job that is not awaited is frozen midway: it comes at `tick`.
    if (this._options.encryptsStored === true && !entityLoops.isTickOnly) {
      // Observed at once, like the purge loop.
      this._encrypting = this._encryptAll().catch((e: unknown) => {
        log.error('protecting the clear values of encrypted fields stopped with an error', e);
      });
    }
    // On an edge or function host nothing runs between two calls: the purge comes at `tick`.
    if ((this._options.purgesTrash ?? true) && !entityLoops.isTickOnly) {
      // Observed at once: a loop that ends with an error never becomes an unhandled rejection.
      this._purging = this._purgeLoop().catch((e: unknown) => {
        log.error('the trash purge loop stopped with an error', e);
      });
    }
  }

  /** Removes expired trash of every repository once; returns how many records went. */
  async purgeTrash(): Promise<number> {
    return this._purge(undefined);
  }

  /**
   * Removes expired trash (`purgeTrash`) when `TrashSettings.intervalMs` passed since the last
   * tick that did, without a loop of its own; for a platform cron (`entityLoops.tick`). No
   * repository is started after `deadline`. Returns how many records went; does nothing
   * with `purgesTrash: false` or while the worker runs its own purge loop (`start` on Node.js;
   * under `isolateBackgroundWorkHost` a started worker has none and purges here). The events
   * still come from the hub (`start`) or the outbox relay.
   *
   * With `encryptsStored` it then protects the clear values of encrypted fields
   * (`encryptStored`) in the time left, unless the job of `start` runs or ran (Node.js): the
   * repositories one by one, none started after `deadline` and the one running ended between two
   * records when it comes; the next tick goes on after the last record handled (kept in memory,
   * so a new process starts from the first record, where protected values are only read), and a
   * repository done is not read again by this worker. Not counted in the number returned.
   */
  async tick(deadline?: Date): Promise<number> {
    const purged = await this._purgeTick(deadline);
    await this._encryptTick(deadline);
    return purged;
  }

  /** The purge of a tick: once per `TrashSettings.intervalMs`, never beside the purge loop. */
  private async _purgeTick(deadline: Date | undefined): Promise<number> {
    if (this._options.purgesTrash === false || this._purging !== undefined) {
      return 0;
    }
    const now = Date.now();
    const intervalMs = settings.get(TrashSettings).intervalMs;
    const isLate = deadline !== undefined && now >= deadline.getTime();
    if (isLate || (this._purgedAt !== undefined && now - this._purgedAt < intervalMs)) {
      return 0;
    }
    this._purgedAt = now;
    return this._purge(deadline);
  }

  /**
   * Purges the repositories one by one; none is started after `deadline`, and the one running then
   * ends between two records: the rest of its trash waits for the next round.
   */
  private async _purge(deadline: Date | undefined): Promise<number> {
    let count = 0;
    for (const repo of repositories.list()) {
      const leftMs = deadline === undefined ? undefined : deadline.getTime() - Date.now();
      if (leftMs !== undefined && leftMs <= 0) {
        break;
      }
      const bulk = this._bulk();
      const late = leftMs === undefined ? undefined : AbortSignal.timeout(leftMs);
      const signals = [bulk.signal, late].filter((s) => s !== undefined);
      const progress = { count: 0 };
      try {
        await repo.purgeTrash(undefined, { ...bulk, progress, signal: AbortSignal.any(signals) });
      } catch (e) {
        // `stop` ends the round with its error, as before; the deadline only ends the purge.
        if (!(e instanceof WorkerStoppedError) || bulk.signal?.aborted === true) {
          throw e;
        }
      }
      const purged = progress.count;
      if (purged > 0) {
        log.info('expired trash removed', { entity: repo.definition.fqn, count: purged });
      }
      count += purged;
    }
    return count;
  }

  /**
   * Drops every need and ends the running jobs and the purge loop between two records: a job left
   * this way fails with `WorkerStoppedError`, so its event is tried again later, and the rest of the
   * trash waits for the next purge.
   */
  async stop(): Promise<void> {
    this._isStarted = false;
    this._stopAdded?.();
    this._stopAdded = undefined;
    for (const drop of this._needs.values()) {
      drop();
    }
    this._needs.clear();
    this._stopper.abort();
    this._wake?.();
    await this._purging;
    this._purging = undefined;
    await this._encrypting;
    this._encrypting = undefined;
    await this._encryptingTick;
    this._stopper = new AbortController();
    await hub.whenSynced();
  }

  /**
   * Runs the jobs of one event, routed by its topic (a shared topic, or the event of an entity's
   * topic); the hub calls it, the outbox relay (without a broker) and tests may too. Data of
   * another shape is logged and skipped (`entityEventCheck`); `record-created` and
   * `record-updated` start only the stored rollups of the records they point to (entity-830).
   */
  async handle(topic: string, data: OutboxEvent['data']): Promise<void> {
    // The data comes from a broker or the outbox: its shape is checked before it is read.
    if (topic === ENTITY_TOPICS.schemaOutdated) {
      if (entityEventCheck.isSchema(topic, data)) {
        await this._upgrade(data);
      }
      return;
    }
    if (topic === ENTITY_TOPICS.rollupOutdated) {
      // The same shape as an exchange event: the entity only.
      if (entityEventCheck.isExchange(topic, data)) {
        await this._fillRollups(data);
      }
      return;
    }
    if (topic === ENTITY_TOPICS.exchangeOutdated) {
      if (entityEventCheck.isExchange(topic, data)) {
        await this._fillExchange(data);
      }
      return;
    }
    if (topic === ENTITY_TOPICS.filesChanged) {
      if (entityEventCheck.isFiles(topic, data)) {
        await this._files(data);
      }
      return;
    }
    const event = entityNames.eventOf(topic);
    if (event === undefined || !entityEventCheck.isRecord(topic, data)) {
      return;
    }
    await this._record(topic, event, data);
  }

  /** Whether it acts on a topic: the shared ones and those its graph needs. */
  handles(topic: string): boolean {
    return this._followed().has(topic);
  }

  /** Upgrades the stored records of the entity, when this service has its repository. */
  private async _upgrade(data: SchemaEventData): Promise<void> {
    const repo = repositories.list().find((r) => r.definition.fqn === data.entity);
    const count = (await repo?.upgradeStored(this._bulk())) ?? 0;
    if (count > 0) {
      log.info('stored records upgraded', { entity: data.entity, schema: data.schema, count });
    }
  }

  /**
   * Claims and releases the files of a record through the file hooks, when this service has the
   * entity's repository (the topic is shared by every service); a failed call fails the event, so
   * it is tried again: the calls are idempotent.
   */
  private async _files(data: FilesEventData): Promise<void> {
    if (repositories.list().some((r) => r.definition.fqn === data.entity)) {
      await entityFiles.apply(data);
    }
  }

  /** Fills the stored rollups the records of the entity lack, when this service has its repository. */
  private async _fillRollups(data: ExchangeEventData): Promise<void> {
    const repo = repositories.list().find((r) => r.definition.fqn === data.entity);
    const count = (await repo?.fillRollups(this._bulk())) ?? 0;
    if (count > 0) {
      log.info('stored rollups filled', { entity: data.entity, count });
    }
  }

  /** Fills the missing exchange currencies of the entity, when this service has its repository. */
  private async _fillExchange(data: ExchangeEventData): Promise<void> {
    const repo = repositories.list().find((r) => r.definition.fqn === data.entity);
    const count = (await repo?.fillExchange(this._bulk())) ?? 0;
    if (count > 0) {
      log.info('exchange currencies filled', { entity: data.entity, count });
    }
  }

  /** Protects the clear values of the encrypted fields of every repository (`encryptsStored`). */
  private async _encryptAll(): Promise<void> {
    for (const repo of repositories.list()) {
      let count: number;
      try {
        count = await repo.encryptStored(this._bulk());
      } catch (e) {
        if (e instanceof WorkerStoppedError) {
          return;
        }
        throw e;
      }
      if (count > 0) {
        log.info('clear values of encrypted fields protected', {
          entity: repo.definition.fqn,
          count,
        });
      }
    }
  }

  /**
   * The `encryptsStored` of a tick; nothing while the job of `start` runs or ran, while another
   * tick runs it, or once `deadline` passed. A failure is thrown to the tick (and logged there).
   */
  private async _encryptTick(deadline: Date | undefined): Promise<void> {
    if (
      this._options.encryptsStored !== true ||
      this._encrypting !== undefined ||
      this._encryptingTick !== undefined
    ) {
      return;
    }
    const run = this._encryptLeft(deadline);
    // `stop` waits for it without taking its failure, which goes to the tick below.
    this._encryptingTick = run.catch(() => undefined);
    try {
      await run;
    } finally {
      this._encryptingTick = undefined;
    }
  }

  /** Protects the repositories not done yet, each from where the tick before left it. */
  private async _encryptLeft(deadline: Date | undefined): Promise<void> {
    for (const repo of repositories.list()) {
      const { fqn } = repo.definition;
      if (this._encrypted.has(fqn)) {
        continue;
      }
      const leftMs = deadline === undefined ? undefined : deadline.getTime() - Date.now();
      if (leftMs !== undefined && leftMs <= 0) {
        return;
      }
      const bulk = this._bulk();
      const progress = this._encryptProgress.get(fqn) ?? { count: 0 };
      this._encryptProgress.set(fqn, progress);
      const signals = [bulk.signal, leftMs === undefined ? undefined : AbortSignal.timeout(leftMs)];
      try {
        await repo.encryptStored({
          ...bulk,
          progress,
          signal: AbortSignal.any(signals.filter((s) => s !== undefined)),
        });
      } catch (e) {
        if (e instanceof WorkerStoppedError) {
          // The deadline or `stop`: the next tick goes on after the last record handled.
          return;
        }
        throw e;
      }
      this._encrypted.add(fqn);
      this._encryptProgress.delete(fqn);
      if (progress.count > 0) {
        log.info('clear values of encrypted fields protected', {
          entity: fqn,
          count: progress.count,
        });
      }
    }
  }

  /** Purges, then waits `TrashSettings.intervalMs`, until `stop`; a failed round is logged. */
  private async _purgeLoop(): Promise<void> {
    while (this._isRunning()) {
      try {
        await this.purgeTrash();
      } catch (e) {
        if (e instanceof WorkerStoppedError) {
          return;
        }
        log.warn('trash purge failed', e instanceof Error ? e : undefined);
      }
      if (!this._isRunning()) {
        return;
      }
      // On the timers of `backgroundWork`: unref'd on Node.js, due at the next tick on an isolate.
      await new Promise<void>((resolve) => {
        const stopWait = backgroundWork.retryLater(
          'leyyo.entity.EntityWorker.wait',
          settings.get(TrashSettings).intervalMs,
          resolve,
        );
        this._wake = () => {
          stopWait();
          resolve();
        };
      });
      this._wake = undefined;
    }
  }

  /** Read through a method, so a `stop` during a round is seen after it. */
  private _isRunning(): boolean {
    return this._isStarted;
  }

  /**
   * Every topic of the graph: the shared topics, the ref topic of every source of a `current` path,
   * the delete topics of every source whose deletes owners act on.
   */
  private _followed(): ReadonlySet<string> {
    const graph = this._graph();
    const topics: string[] = Object.values(ENTITY_TOPICS);
    for (const source of graph.nodes) {
      const fqn = entityMeta.of(source).fqn;
      if (graph.currentPathsTo(source).length > 0) {
        topics.push(entityNames.eventTopic(fqn, 'ref-changed'));
      }
      if (graph.edgesTo(source).some((e) => e.onDelete !== 'keep')) {
        topics.push(...DELETE_EVENTS.map((event) => entityNames.eventTopic(fqn, event)));
      }
    }
    // The parents a polymorphic parent cascades with, also of entities known only by a remote.
    for (const fqn of polymorphicParents.deleteSources()) {
      topics.push(...DELETE_EVENTS.map((event) => entityNames.eventTopic(fqn, event)));
    }
    // Every write of a counted entity may change a stored rollup (entity-830).
    for (const target of new Set(this._rollupOwners().flatMap((o) => o.targets))) {
      const fqn = entityMeta.of(target).fqn;
      topics.push(
        ...(['record-created', 'record-updated', ...DELETE_EVENTS] as const).map((event) =>
          entityNames.eventTopic(fqn, event),
        ),
      );
    }
    return new Set(topics);
  }

  /** Needs every topic of the graph not needed yet. */
  private _follow(): void {
    for (const topic of this._followed()) {
      if (!this._needs.has(topic)) {
        this._needs.set(
          topic,
          hub.need('entity', topic, (data) => this.handle(topic, data as OutboxEvent['data']), {
            mode: 'shared',
          }),
        );
      }
    }
  }

  private async _record(topic: string, event: EntityEvent, data: EntityEventData): Promise<void> {
    // The topic names the entity; an event with another entity in it is not this topic's.
    if (topic !== entityNames.eventTopic(data.entity, event)) {
      log.debug('event of another entity on a topic', { entity: data.entity, topic });
      return;
    }
    // A counted entity of a stored rollup may be served by another service (entity-830).
    const source =
      this._graph().nodes.find((c) => entityMeta.of(c).fqn === data.entity) ??
      this._rollupOwners()
        .flatMap((o) => o.targets)
        .find((c) => entityMeta.of(c).fqn === data.entity);
    const jobs: (() => Promise<void>)[] = [];
    if (event === 'record-trashed' || event === 'record-removed') {
      jobs.push(() => this._parentDeleted(source, data, DELETE_ACTIONS[event]));
    }
    if (source === undefined) {
      log.debug('event of an unknown entity', { entity: data.entity, topic });
    } else {
      if (event !== 'ref-changed') {
        jobs.push(() => this._rollups(source, event, data));
      }
      jobs.push(() => this._sourceChanged(source, event, data));
    }
    await this._each(jobs, (job) => job());
  }

  /** What an event asks of the entities that point to its source. */
  private async _sourceChanged(
    source: AnyClass,
    event: EntityEvent,
    data: EntityEventData,
  ): Promise<void> {
    switch (event) {
      case 'ref-changed':
        await this._propagate(source, data);
        return;
      case 'record-trashed':
        await this._deleted(source, data, 'trash');
        return;
      case 'record-removed':
        await this._deleted(source, data, 'remove');
        return;
      case 'record-created':
      case 'record-updated':
        return;
    }
  }

  /**
   * Runs the jobs of one event one after another. One that left out records nobody can read keeps
   * no other from its work, else those would wait for good behind it; its error fails the event at
   * the end. Any other error ends them at once.
   * @throws {BulkUnreadableError} The first one of the jobs.
   */
  private async _each<T>(items: Iterable<T>, run: (item: T) => Promise<void>): Promise<void> {
    let left: BulkUnreadableError | undefined;
    for (const item of items) {
      try {
        await run(item);
      } catch (e) {
        if (!(e instanceof BulkUnreadableError)) {
          throw e;
        }
        left ??= e;
      }
    }
    if (left !== undefined) {
      throw left;
    }
  }

  private async _propagate(source: AnyClass, data: EntityEventData): Promise<void> {
    if (this._isIsolationMissing(source, data, 'propagate')) {
      return;
    }
    const sourceRepo = repositories.find(source);
    if (sourceRepo === undefined) {
      return;
    }
    const isolation = data.isolation ?? {};
    // From the store, never the cache, and not behind the event (`RecordBehindError` rejects it, so
    // it comes again): an older ref written into the owners would stay there for good.
    const current = await sourceRepo.readIn(isolation, data.id, { revision: data.revision });
    if (current === undefined) {
      // Deleted meanwhile; its delete event does what is left.
      return;
    }
    const refs = this._graph()
      .currentPathsTo(source)
      .flatMap((path) => (data.fields ?? []).map((field) => ({ path, field })));
    await this._each(refs, async ({ path, field }) => {
      const owner = repositories.find(path.owner);
      const count = (await owner?.refreshRefs(path, field, current, isolation, this._bulk())) ?? 0;
      if (count > 0) {
        log.info('refs refreshed', {
          entity: data.entity,
          id: data.id,
          path: path.path,
          field,
          count,
        });
      }
    });
  }

  /**
   * The repositories of this service whose entity stores a rollup (`when: 'always'`), with the
   * entities they count.
   */
  private _rollupOwners(): { readonly repo: Repo; readonly targets: readonly AnyClass[] }[] {
    return repositories.list().flatMap((repo) => {
      const targets = [...repo.definition.fields.values()].flatMap((f) =>
        f.rollup?.when === 'always' ? [f.rollup.target] : [],
      );
      return targets.length === 0 ? [] : [{ repo, targets }];
    });
  }

  /**
   * Computes again the stored rollups that count `source`, for the records the event names in
   * `rollupOwners` (entity-830); an update that changed none of a rollup's `via`, `name` and
   * `where` fields is skipped for it.
   */
  private async _rollups(
    source: AnyClass,
    event: Exclude<EntityEvent, 'ref-changed'>,
    data: EntityEventData,
  ): Promise<void> {
    const owners = this._rollupOwners().filter((o) => o.targets.includes(source));
    const given = data.rollupOwners;
    if (owners.length === 0 || given === undefined) {
      return;
    }
    if (this._isIsolationMissing(source, data, 'rollup')) {
      return;
    }
    await this._each(owners, async ({ repo }) => {
      const ids = new Set<string>();
      for (const field of repo.definition.fields.values()) {
        const rollup = field.rollup;
        if (rollup?.when !== 'always' || rollup.target !== source) {
          continue;
        }
        // An event names the changed top-level fields; one of a part (`@EntityPart`) is below one.
        const used = [
          rollup.via,
          ...(rollup.name === undefined ? [] : [rollup.name]),
          ...rollup.where.map((w) => w.name),
        ].map((n) => fieldPath.rootOf(n));
        if (event === 'record-updated' && !used.some((n) => data.fields?.includes(n) ?? true)) {
          continue;
        }
        const listed = given[rollup.via];
        for (const id of Array.isArray(listed) ? listed : []) {
          if (typeof id === 'string') {
            ids.add(id);
          }
        }
      }
      const count = await repo.refreshRollups(source, data.isolation ?? {}, [...ids], this._bulk());
      if (count > 0) {
        log.info('rollups computed again', {
          entity: repo.definition.fqn,
          counted: data.entity,
          id: data.id,
          count,
        });
      }
    });
  }

  private async _deleted(
    source: AnyClass,
    data: EntityEventData,
    action: CascadeAction,
  ): Promise<void> {
    // A delete event may be written for another reader (a feed, a declared one); without an owner
    // that acts on it there is nothing to read.
    const edges = this._graph()
      .edgesTo(source)
      .filter((e) => e.onDelete !== 'keep' && repositories.find(e.owner) !== undefined);
    if (edges.length === 0) {
      return;
    }
    if (this._isIsolationMissing(source, data, action)) {
      return;
    }
    if (await this._isStale(source, data, action)) {
      log.debug('a delete event a later write made stale is skipped', {
        entity: data.entity,
        id: data.id,
        action,
      });
      return;
    }
    await this._each(edges, async (edge) => {
      const owner = repositories.find(edge.owner);
      if (owner === undefined) {
        return;
      }
      let count = 0;
      if (edge.onDelete === 'cascade') {
        count = await owner.cascadeOwners(
          edge.field,
          data.id,
          data.isolation ?? {},
          action,
          data.trashId,
          this._bulk(),
        );
      } else if (action === 'trash' && data.trashId !== undefined) {
        // A remove keeps the marks its trash wrote.
        count = await owner.markOwners(
          edge.field,
          data.id,
          data.isolation ?? {},
          data.trashId,
          this._bulk(),
        );
      }
      if (count > 0) {
        log.info('owners changed', {
          entity: data.entity,
          id: data.id,
          field: edge.field,
          onDelete: edge.onDelete,
          action,
          count,
        });
      }
    });
  }

  /**
   * Cascades the deletion of a record to the children that name it as their polymorphic parent
   * (entity-827), in the repositories of this service: by the record's URN, in its isolation (none
   * for a global parent: its children in every isolation). The source may be known by its FQN
   * only (a remote without a class); its isolation names come from its lookup source then.
   */
  private async _parentDeleted(
    source: AnyClass | undefined,
    data: EntityEventData,
    action: CascadeAction,
  ): Promise<void> {
    const owners = polymorphicParents.ownersOf(data.entity);
    if (owners.length === 0) {
      return;
    }
    const names =
      source === undefined
        ? (lookupSources.find(data.entity)?.isolation ?? [])
        : entityMeta.of(source).isolation;
    if (this._isMissingIn(names, data, action)) {
      return;
    }
    if (source !== undefined && (await this._isStale(source, data, action))) {
      return;
    }
    const urn = polymorphicParents.urnOf(data.entity, data.id);
    await this._each(owners, async ({ owner, field }) => {
      const repo = repositories.list().find((r) => r.definition.fqn === owner);
      const count =
        (await repo?.cascadeOwners(
          field,
          urn,
          data.isolation ?? {},
          action,
          data.trashId,
          this._bulk(),
        )) ?? 0;
      if (count > 0) {
        log.info('children of a polymorphic parent changed', {
          entity: data.entity,
          id: data.id,
          owner,
          field,
          action,
          count,
        });
      }
    });
  }

  /**
   * Whether an event misses a value of its entity's isolation, and is skipped with a warning. The
   * isolation of a job comes from the source's definition: an event without one of its values
   * would reach the owners of every tenant.
   */
  private _isIsolationMissing(source: AnyClass, data: EntityEventData, job: string): boolean {
    return this._isMissingIn(entityMeta.of(source).isolation, data, job);
  }

  /** `_isIsolationMissing` for the isolation names of an entity. */
  private _isMissingIn(names: readonly string[], data: EntityEventData, job: string): boolean {
    const missing = names.filter((name) => data.isolation?.[name] === undefined);
    if (missing.length === 0) {
      return false;
    }
    log.warn('an event without the isolation of its entity is skipped', {
      entity: data.entity,
      id: data.id,
      job,
      missing,
    });
    return true;
  }

  /**
   * Whether the source's current state no longer fits the event, read from the store: a trash
   * whose record is live again (inserted again with its id) or in another trash, a remove whose
   * record exists again. The later write's own event does what is needed. A trash whose record is
   * gone is acted on: the purge may remove a marked record before its event is handled (the wait
   * of `TrashSettings` is minutes), and its owners are still marked or cascaded, then removed by
   * the remove event that follows. A source without a repository in this service cannot be read; its event is acted on.
   */
  private async _isStale(
    source: AnyClass,
    data: EntityEventData,
    action: CascadeAction,
  ): Promise<boolean> {
    const sourceRepo = repositories.find(source);
    if (sourceRepo === undefined) {
      return false;
    }
    const state = await sourceRepo.stateIn(data.isolation ?? {}, data.id);
    switch (action) {
      case 'trash':
        return state !== undefined && state.trashId !== data.trashId;
      case 'remove':
        return state !== undefined;
    }
  }

  /** The batch settings of a job: the options', else the current settings; `stop` ends it. */
  private _bulk(): BulkOptions {
    const current = settings.get(WorkerSettings);
    const own = this._options.signal;
    return {
      batchSize: Math.max(1, this._options.batchSize ?? current.batchSize),
      pauseMs: this._options.pauseMs ?? current.pauseMs,
      signal:
        own === undefined ? this._stopper.signal : AbortSignal.any([own, this._stopper.signal]),
    };
  }

  private _graph(): EntityGraph {
    this._graphCache ??= entityMeta.graph();
    return this._graphCache;
  }
}
