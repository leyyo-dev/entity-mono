import {
  auditSignal,
  BaseError,
  DeveloperError,
  hub,
  hubSigning,
  logger,
  settings,
  systemInfo,
  testResets,
} from '@leyyo/core';
import { erasePlans, type ErasePlan } from './erase-plan.ts';
import type { ErasureLeft } from './erasure-left.ts';
import { ErasureSettings } from './erasure.settings.ts';
import { RecordHoldsUnknownError } from './errors/record-holds-unknown.error.ts';
import { FQN } from './leyyo/namespace.ts';
import { recordHolds } from './record-hold.ts';
import { repositories } from './repositories.ts';

/**
 * The erasure of a person, asked for by the central application on `erasure.requested`
 * (`docs/hooks.md` of leyyo/common-mono) or by the application (`erasure.run`).
 * @see GDPR 17
 */
export interface ErasureRequest {
  /** The id of the request; its report carries it. The same request may be run again. */
  readonly id: string;
  /** The FQN of the person's entity: `velo.sales.Customer`. */
  readonly entity: string;
  /** The id of the person's record. */
  readonly person: string;
  /** The service; every service without it. */
  readonly service?: string;
  /**
   * The isolation values, by name; every isolation without it. An entity that does not have a name
   * given here is left alone, as `failed`.
   */
  readonly isolation?: Readonly<Record<string, string>>;
  /** Why, in a few words; it goes into the audit trail. */
  readonly reason?: string;
  /** Who asked for it. */
  readonly by?: string;
}

/** The records an erasure left in one entity, for one cause. */
export interface ErasureLeftover {
  readonly cause: ErasureLeft;
  readonly count: number;
  /** The first 100 of their ids; none for `kept`, which leaves every record. */
  readonly ids?: readonly string[];
  /** Why: the reason of `@DataSubject`, or the name of the error. */
  readonly reason?: string;
}

/** What an erasure did in one entity, or in what `erasure.add` added. */
export interface ErasureResult {
  /** The entity's FQN, or the name of what was added. */
  readonly entity: string;
  readonly removed: number;
  readonly anonymized: number;
  readonly left: readonly ErasureLeftover[];
}

/** What an erasure did in this service, sent up on `erasure.reported`. */
export interface ErasureReport {
  /** The id of the request. */
  readonly id: string;
  readonly service?: string;
  readonly entity: string;
  readonly person: string;
  /**
   * When it ended.
   * @see ISO 8601
   */
  readonly at: string;
  /** Whether nothing is left to ask for again: no record is held or failed. */
  readonly isDone: boolean;
  readonly results: readonly ErasureResult[];
  /**
   * The entities with personal values, or a relation to the person, that do not say whose record it
   * is (`@DataSubject`): nobody looked into them.
   */
  readonly unlinked: readonly string[];
  /** The name of the error, when nothing could be done (the holds are not known). */
  readonly error?: string;
}

/** Erases a person from something that is no entity (sessions in a cache, files of a bucket). */
export type Eraser = (request: ErasureRequest) => Promise<Omit<ErasureResult, 'entity'>>;

/**
 * The erasure of a person: every entity that says whose its records are (`@DataSubject`) removes,
 * anonymizes or keeps them, and a report tells what was done and what was left, and why. A held
 * record stays as it is (`recordHolds`). Running it again does only what is left.
 */
export interface Erasure {
  /** What every entity of the service does for an erasure. */
  plans(): readonly ErasePlan[];
  /**
   * Adds something that is no entity.
   * @returns A function that removes it.
   * @throws {DeveloperError} `leyyo.entity.eraser-taken` for a name added twice.
   */
  add(name: string, eraser: Eraser): () => void;
  /**
   * Erases a person in this service, the person's own record last. A record that fails is in the
   * report; the others go on.
   * @throws {RecordHoldsUnknownError} When the service takes holds and they are not known.
   */
  run(request: ErasureRequest): Promise<ErasureReport>;
  /** Forgets what was added. Only for tests. */
  $testReset(): void;
}

const log = logger.named(FQN.of('Erasure'));

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isOptionalText = (v: unknown): boolean => v === undefined || typeof v === 'string';

class ErasureImpl implements Erasure {
  private readonly _erasers = new Map<string, Eraser>();

  plans(): readonly ErasePlan[] {
    repositories.makeDeclared();
    return repositories
      .list()
      .flatMap((r) => erasePlans.of(r.cls) ?? [])
      .map(({ entity, field, of, onErase, reason, clears }) => ({
        entity,
        field,
        of,
        onErase,
        ...(reason === undefined ? {} : { reason }),
        clears,
      }))
      .sort((a, b) => (a.entity < b.entity ? -1 : 1));
  }

  add(name: string, eraser: Eraser): () => void {
    if (this._erasers.has(name)) {
      throw new DeveloperError('leyyo.entity.eraser-taken', `The eraser ${name} is added twice`, {
        name,
        hint: 'The report has one line per name; the second would hide the first.',
        fix: `Add ${name} once, or give the second a name of its own.`,
      });
    }
    this._erasers.set(name, eraser);
    return () => {
      if (this._erasers.get(name) === eraser) {
        this._erasers.delete(name);
      }
    };
  }

  async run(request: ErasureRequest): Promise<ErasureReport> {
    if (!(await recordHolds.refresh())) {
      throw new RecordHoldsUnknownError({ entity: request.entity, id: request.person });
    }
    repositories.makeDeclared();
    const works = repositories
      .list()
      .flatMap((repo) => {
        const work = erasePlans.of(repo.cls);
        return work?.of === request.entity ? [{ repo, work }] : [];
      })
      .sort((a, b) => Number(a.work.field === 'id') - Number(b.work.field === 'id'));
    const results: ErasureResult[] = [];
    for (const [name, eraser] of this._erasers) {
      results.push(await this._guarded(name, () => eraser(request)));
    }
    for (const { repo, work } of works) {
      results.push(
        await this._guarded(work.entity, () =>
          repo.erasePerson(work, request.person, request.isolation),
        ),
      );
    }
    const report: ErasureReport = {
      ...this._head(request),
      isDone: results.every((r) => r.left.every((l) => l.cause === 'kept')),
      results,
      unlinked: erasePlans.unlinked(request.entity),
    };
    this._tell(request, report);
    return report;
  }

  /** Runs a request of the hub and sends its report up, also when nothing could be done. */
  async answer(data: unknown): Promise<void> {
    const request = this._requestOf(data);
    if (request === undefined) {
      log.error('an erasure of the hub with a wrong shape is skipped', undefined, {
        fix: 'Send { id, entity, person, service?, isolation?, reason?, by? } on erasure.requested.',
      });
      return;
    }
    if (request.service !== undefined && request.service !== systemInfo.serviceName) {
      return;
    }
    let report: ErasureReport;
    try {
      report = await this.run(request);
    } catch (e) {
      const error = BaseError.cast(e);
      log.error('an erasure could not be run', error, { request: request.id });
      report = {
        ...this._head(request),
        isDone: false,
        results: [],
        unlinked: [],
        error: error.name,
      };
    }
    // A report that does not arrive is asked for again by the same request: it is safe to repeat.
    await hub
      .transportOf('erasure')
      ?.send('erasure.reported', await hubSigning.signReport('erasure.reported', report));
  }

  $testReset(): void {
    this._erasers.clear();
  }

  private _head(
    request: ErasureRequest,
  ): Pick<ErasureReport, 'id' | 'service' | 'entity' | 'person' | 'at'> {
    return {
      id: request.id,
      ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
      entity: request.entity,
      person: request.person,
      at: new Date().toISOString(),
    };
  }

  /** One that fails whole is in the report, and the others still run. */
  private async _guarded(
    entity: string,
    work: () => Promise<Omit<ErasureResult, 'entity'>>,
  ): Promise<ErasureResult> {
    try {
      const { removed, anonymized, left } = await work();
      return { entity, removed, anonymized, left };
    } catch (e) {
      const error = BaseError.cast(e);
      log.error('an erasure failed in an entity', error, { entity });
      return {
        entity,
        removed: 0,
        anonymized: 0,
        left: [
          {
            cause: 'failed',
            count: 0,
            reason: error instanceof DeveloperError ? error.code : error.name,
          },
        ],
      };
    }
  }

  private _tell(request: ErasureRequest, report: ErasureReport): void {
    const sum = (of: 'removed' | 'anonymized'): number =>
      report.results.reduce((n, r) => n + r[of], 0);
    // The person's id is personal data: it is in the report and the audit trail, not in the log.
    log.info('a person is erased', {
      request: request.id,
      entity: request.entity,
      removed: sum('removed'),
      anonymized: sum('anonymized'),
      isDone: report.isDone,
      unlinked: report.unlinked.length,
    });
    auditSignal.report({
      action: 'person.erase',
      kind: 'delete',
      records: [{ entity: request.entity, id: request.person }],
      ...(request.by === undefined ? {} : { user: request.by }),
      ...(request.reason === undefined ? {} : { reason: request.reason }),
    });
  }

  /** The request, when it has the shape of one; `undefined` otherwise (it comes from outside). */
  private _requestOf(data: unknown): ErasureRequest | undefined {
    if (typeof data !== 'object' || data === null) {
      return undefined;
    }
    const value = data as Readonly<Record<string, unknown>>;
    const { isolation } = value;
    return ['id', 'entity', 'person'].every((f) => isText(value[f])) &&
      ['service', 'reason', 'by'].every((f) => isOptionalText(value[f])) &&
      (isolation === undefined ||
        (typeof isolation === 'object' &&
          isolation !== null &&
          Object.values(isolation).every(isText)))
      ? (value as unknown as ErasureRequest)
      : undefined;
  }
}

const erasureImpl = new ErasureImpl();

/**
 * The erasure of a person:
 * `await erasure.run({ id: 'r-1', entity: 'velo.sales.Customer', person: 'c1' })`.
 */
export const erasure: Erasure = erasureImpl;

// One pod of the service does the work and reports; what the service would do is declared.
hub.area({
  name: 'erasure',
  declare: () => {
    const plans = erasureImpl.plans();
    const unlinked = erasePlans.unlinked();
    return plans.length === 0 && unlinked.length === 0
      ? undefined
      : {
          ...(systemInfo.serviceName === undefined ? {} : { service: systemInfo.serviceName }),
          canErase: settings.get(ErasureSettings).canEraseFromHub,
          plans,
          unlinked,
        };
  },
  channels: [
    {
      channel: 'erasure.requested',
      mode: 'shared',
      isOn: () => settings.get(ErasureSettings).canEraseFromHub,
      apply: (data) => erasureImpl.answer(data),
    },
  ],
});

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.erasure', () => {
  erasure.$testReset();
});
