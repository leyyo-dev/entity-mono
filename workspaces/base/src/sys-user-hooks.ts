import { attachGuard, DeveloperError, isHookTransport, logger, testResets } from '@leyyo/core';
import type { HookTransport } from '@leyyo/core';
import type { DisplayLookup } from '@leyyo/entity-types';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('SysUserHooks'));

/** How long a lookup a hook gave is kept in the process (`cas.1.5`): 10 minutes. */
const TTL_MS = 600_000;
/** At most this many lookups are kept; the oldest go first. */
const MAX_KEPT = 10_000;

/**
 * Names the users (or the clients) of `createdBy` / `updatedBy` in responses: their lookups by id.
 * The users come from the service of the users, the clients from the OIDC service; one object may
 * serve both (`users.hook(iam)` and `clients.hook(iam)`).
 */
export interface SysUserHook {
  /** The lookups of the ids it knows, in any order; an id it does not know is left out. */
  lookups(ids: readonly string[]): Promise<readonly DisplayLookup[]>;
}

/**
 * What only the packages of leyyo use of the hooks of who wrote (`nam.1.6`).
 * @internal
 */
export interface SysUserHooksLeyyo {
  /**
   * The lookups of the ids, in their order: `{ id, name: id }` for every id while no hook is
   * attached, `{ id, name: '?{id}' }` for an id the hook does not know or when it fails. Never
   * rejects.
   */
  lookups(ids: readonly string[]): Promise<DisplayLookup[]>;
}

/**
 * The hook of the users or of the clients: `users.hook(...)` names `user` and `actor`,
 * `clients.hook(...)` names `client` of `createdBy` / `updatedBy` in the views.
 */
export interface SysUserHooks {
  /**
   * Attaches the hook: a `SysUserHook`, or a transport whose `request` answers
   * `entity.user-lookups` / `entity.client-lookups` with `{ ids }`. One hook answers; only the
   * application attaches.
   * @throws {DeveloperError} `leyyo.entity.sys-user-hooked-twice` for a second hook; the errors of
   * `attachGuard`.
   */
  hook(value: SysUserHook | HookTransport): void;
  /** Only for tests: forgets the hook and the lookups kept. */
  $testReset(): void;
  /**
   * The view for the packages of leyyo.
   * @internal
   */
  readonly $leyyo: SysUserHooksLeyyo;
}

/** A lookup a hook gave, and until when it is kept. */
interface Kept {
  readonly lookup: DisplayLookup;
  readonly until: number;
}

class SysUserHooksImpl implements SysUserHooks {
  private readonly _part: 'user' | 'client';
  private _hook: SysUserHook | HookTransport | undefined;
  private readonly _kept = new Map<string, Kept>();
  private readonly _view: SysUserHooksLeyyo;

  constructor(part: 'user' | 'client') {
    this._part = part;
    this._view = { lookups: (ids) => this._lookups(ids) };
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

  private async _lookups(ids: readonly string[]): Promise<DisplayLookup[]> {
    const hook = this._hook;
    if (hook === undefined) {
      return ids.map((id) => ({ id, name: id }));
    }
    const now = Date.now();
    const found = new Map<string, DisplayLookup>();
    const missing: string[] = [];
    for (const id of new Set(ids)) {
      const kept = this._kept.get(id);
      if (kept !== undefined && kept.until > now) {
        found.set(id, kept.lookup);
      } else {
        missing.push(id);
      }
    }
    if (missing.length > 0) {
      for (const lookup of await this._ask(hook, missing)) {
        if (typeof lookup.id === 'string' && missing.includes(lookup.id)) {
          found.set(lookup.id, lookup);
          this._keep(lookup, now);
        }
      }
    }
    return ids.map((id) => found.get(id) ?? { id, name: `?${id}` });
  }

  /** Asks the hook; a failure is logged and named nothing, so a view never fails because of it. */
  private async _ask(
    hook: SysUserHook | HookTransport,
    ids: string[],
  ): Promise<readonly DisplayLookup[]> {
    try {
      const lookups = isHookTransport(hook)
        ? await hook.request<readonly DisplayLookup[]>(`entity.${this._part}-lookups`, { ids })
        : await hook.lookups(ids);
      return Array.isArray(lookups) ? (lookups as readonly DisplayLookup[]) : [];
    } catch (e) {
      log.warn('the hook could not name who wrote', e, { part: this._part, count: ids.length });
      return [];
    }
  }

  private _keep(lookup: DisplayLookup, now: number): void {
    this._kept.delete(lookup.id);
    this._kept.set(lookup.id, { lookup, until: now + TTL_MS });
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
