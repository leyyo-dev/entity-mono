import { attachGuard, DeveloperError, isHookTransport, logger, testResets } from '@leyyo/core';
import type { HookTransport } from '@leyyo/core';
import type { Pair } from '@leyyo/entity-types';

const log = logger.named('leyyo.entity.SysUserHooks');

/** How long a pair a hook gave is kept in the process (`cas.1.5`): 10 minutes. */
const TTL_MS = 600_000;
/** At most this many pairs are kept; the oldest go first. */
const MAX_KEPT = 10_000;

/**
 * Names the users (or the clients) of `createdBy` / `updatedBy` in responses: their pairs by id.
 * The users come from the service of the users, the clients from the OIDC service; one object may
 * serve both (`users.hook(iam)` and `clients.hook(iam)`).
 */
export interface SysUserHook {
  /** The pairs of the ids it knows, in any order; an id it does not know is left out. */
  pairs(ids: readonly string[]): Promise<readonly Pair[]>;
}

/**
 * What only the packages of leyyo use of the hooks of who wrote (`nam.1.6`).
 * @internal
 */
export interface SysUserHooksLeyyo {
  /**
   * The pairs of the ids, in their order: `{ id, name: id }` for every id while no hook is
   * attached, `{ id, name: '?{id}' }` for an id the hook does not know or when it fails. Never
   * rejects.
   */
  pairs(ids: readonly string[]): Promise<Pair[]>;
}

/**
 * The hook of the users or of the clients: `users.hook(...)` names `user` and `actor`,
 * `clients.hook(...)` names `client` of `createdBy` / `updatedBy` in the views.
 */
export interface SysUserHooks {
  /**
   * Attaches the hook: a `SysUserHook`, or a transport whose `request` answers
   * `entity.user-pairs` / `entity.client-pairs` with `{ ids }`. One hook answers; only the
   * application attaches.
   * @throws {DeveloperError} `leyyo.entity.sys-user-hooked-twice` for a second hook; the errors of
   * `attachGuard`.
   */
  hook(value: SysUserHook | HookTransport): void;
  /** Only for tests: forgets the hook and the pairs kept. */
  $testReset(): void;
  /**
   * The view for the packages of leyyo.
   * @internal
   */
  readonly $leyyo: SysUserHooksLeyyo;
}

/** A pair a hook gave, and until when it is kept. */
interface Kept {
  readonly pair: Pair;
  readonly until: number;
}

class SysUserHooksImpl implements SysUserHooks {
  private readonly _part: 'user' | 'client';
  private _hook: SysUserHook | HookTransport | undefined;
  private readonly _kept = new Map<string, Kept>();
  private readonly _view: SysUserHooksLeyyo;

  constructor(part: 'user' | 'client') {
    this._part = part;
    this._view = { pairs: (ids) => this._pairs(ids) };
  }

  get $leyyo(): SysUserHooksLeyyo {
    return this._view;
  }

  hook(value: SysUserHook | HookTransport): void {
    const name = `${this._part}s`;
    attachGuard.check({ kind: 'hook', name: `entity-${name}`, owner: '@leyyo/entity' });
    if (this._hook !== undefined) {
      throw new DeveloperError(
        'leyyo.entity.sys-user-hooked-twice',
        `A ${this._part} hook is attached already; ${name}.hook(...) takes one`,
        {
          part: this._part,
          hint: `The ${name} of createdBy and updatedBy are named by one hook, so one answer names an id.`,
          fix: `Attach one hook at startup: ${name}.hook(hook); the same object may serve users and clients.`,
        },
      );
    }
    this._hook = value;
  }

  $testReset(): void {
    this._hook = undefined;
    this._kept.clear();
  }

  private async _pairs(ids: readonly string[]): Promise<Pair[]> {
    const hook = this._hook;
    if (hook === undefined) {
      return ids.map((id) => ({ id, name: id }));
    }
    const now = Date.now();
    const found = new Map<string, Pair>();
    const missing: string[] = [];
    for (const id of new Set(ids)) {
      const kept = this._kept.get(id);
      if (kept !== undefined && kept.until > now) {
        found.set(id, kept.pair);
      } else {
        missing.push(id);
      }
    }
    if (missing.length > 0) {
      for (const pair of await this._ask(hook, missing)) {
        if (typeof pair.id === 'string' && missing.includes(pair.id)) {
          found.set(pair.id, pair);
          this._keep(pair, now);
        }
      }
    }
    return ids.map((id) => found.get(id) ?? { id, name: `?${id}` });
  }

  /** Asks the hook; a failure is logged and named nothing, so a view never fails because of it. */
  private async _ask(hook: SysUserHook | HookTransport, ids: string[]): Promise<readonly Pair[]> {
    try {
      const pairs = isHookTransport(hook)
        ? await hook.request<readonly Pair[]>(`entity.${this._part}-pairs`, { ids })
        : await hook.pairs(ids);
      return Array.isArray(pairs) ? (pairs as readonly Pair[]) : [];
    } catch (e) {
      log.warn('the hook could not name who wrote', e, { part: this._part, count: ids.length });
      return [];
    }
  }

  private _keep(pair: Pair, now: number): void {
    this._kept.delete(pair.id);
    this._kept.set(pair.id, { pair, until: now + TTL_MS });
    if (this._kept.size > MAX_KEPT) {
      const oldest = this._kept.keys().next().value;
      if (oldest !== undefined) {
        this._kept.delete(oldest);
      }
    }
  }
}

/** The hook that names `user` and `actor` of `createdBy` / `updatedBy` (the users service). */
export const users: SysUserHooks = new SysUserHooksImpl('user');

/** The hook that names `client` of `createdBy` / `updatedBy` (the OIDC service). */
export const clients: SysUserHooks = new SysUserHooksImpl('client');

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.entity.sys-user-hooks', () => {
  users.$testReset();
  clients.$testReset();
});
