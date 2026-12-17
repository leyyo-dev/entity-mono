import {
  asl,
  container,
  defineCheck,
  defineInterceptor,
  parseInput,
  settings,
  token,
  ValidationError,
  type AnyClass,
  type HandlerContext,
} from '@leyyo/core';
import { HTTP_REQUEST, HTTP_RESPONSE } from '@leyyo/common-http';
import { jsonPatch, mergePatch, type JsonPatchOperation } from '@leyyo/entity';
import { IfMatchDto } from './api.ts';
import { JsonPatchTooLongError } from './json-patch-too-long.error.ts';
import { PatchMediaTypeError } from './patch-media-type.error.ts';
import { PatchSettings } from './patch.settings.ts';

/** The media type of a JSON Merge Patch document. */
const MERGE_PATCH = 'application/merge-patch+json';
/** The media type of a JSON Patch document. */
const JSON_PATCH = 'application/json-patch+json';

/** The media types a `PATCH` of an entity takes, in the order `Accept-Patch` names them. */
const ACCEPTED: readonly string[] = [MERGE_PATCH, JSON_PATCH, 'application/json'];

/**
 * What the body of a `PATCH` of an entity is (RFC 5789):
 * - `merge`: `application/merge-patch+json`, a JSON Merge Patch (RFC 7396): `null` clears a field,
 *   an object merges into the stored one, an array replaces (`Repo.merge` of `@leyyo/entity`);
 * - `json-patch`: `application/json-patch+json`, a JSON Patch (RFC 6902): an array of operations
 *   (`Repo.patch`);
 * - `json`: `application/json`, or a call without a `Content-Type` (a call that did not come over
 *   HTTP too): the given fields replace theirs whole (`Repo.update`).
 * @internal
 */
interface PatchBody {
  readonly kind: 'merge' | 'json-patch' | 'json';
  /** The checked operations of a JSON Patch. */
  readonly operations?: readonly JsonPatchOperation[];
  /**
   * The `null`s of a merge patch body and the objects around them, nothing else: the input
   * pipeline drops a `null` on a type without `| null`, and this is where it is found again. Small
   * on purpose: it rides in the call's context, the body does not.
   */
  readonly nulls?: Readonly<Record<string, unknown>>;
}

/** The body of the running `PATCH`, put into the call's context by `PatchMediaCheck`. */
const PATCH_BODY = token<PatchBody>('leyyo.entity.http.PatchBody');

/**
 * The media types of a `PATCH` of an entity.
 * @internal
 */
export interface PatchMedia {
  /** The kind of a patch body by its `Content-Type`; `undefined` for a media type no PATCH takes. */
  kindOf(contentType: string | undefined): PatchBody['kind'] | undefined;
  /**
   * What the body of the running call is: from the call's context, where the check of the route
   * put it (a controller that overrides `patch` and calls `super.patch(input)` without the handler
   * context finds it there too), else from the request; `json` for a call that is no HTTP request.
   * @throws {PatchMediaTypeError} For a media type no PATCH takes; `Accept-Patch` names the others.
   * {JsonPatchTooLongError} for a JSON Patch longer than `PatchSettings.maxOperations`;
   * {JsonPatchMalformedError} for a malformed one.
   */
  bodyOf(ctx: HandlerContext | undefined): PatchBody;
  /** The value of `Accept-Patch`: the media types a PATCH takes. */
  readonly accepted: string;
}

class PatchMediaImpl implements PatchMedia {
  readonly accepted = ACCEPTED.join(', ');

  kindOf(contentType: string | undefined): PatchBody['kind'] | undefined {
    // Parameters (`charset`, `version`) say nothing of the kind of the document.
    const base = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (base === MERGE_PATCH) {
      return 'merge';
    }
    if (base === JSON_PATCH) {
      return 'json-patch';
    }
    return base === '' || base === 'application/json' ? 'json' : undefined;
  }

  bodyOf(ctx: HandlerContext | undefined): PatchBody {
    const found = ctx?.find(PATCH_BODY) ?? asl.find(PATCH_BODY);
    if (found !== undefined) {
      return found;
    }
    const request = ctx?.find(HTTP_REQUEST);
    if (request === undefined) {
      return { kind: 'json' };
    }
    const type = request.headers['content-type'];
    const kind = this.kindOf(type);
    if (kind === undefined) {
      ctx?.find(HTTP_RESPONSE)?.setHeader('Accept-Patch', this.accepted);
      throw new PatchMediaTypeError({ mediaType: type ?? '', accepted: this.accepted });
    }
    if (kind === 'json') {
      return { kind };
    }
    if (kind === 'json-patch') {
      return { kind, operations: this._operations(request.body) };
    }
    const nulls = this._nulls(request.body);
    return nulls === undefined ? { kind } : { kind, nulls };
  }

  /** The checked operations of a JSON Patch body, counted before they are read. */
  private _operations(body: unknown): JsonPatchOperation[] {
    const max = Math.max(0, Math.trunc(settings.get(PatchSettings).maxOperations));
    if (Array.isArray(body) && body.length > max) {
      throw new JsonPatchTooLongError({ count: body.length, max });
    }
    return jsonPatch.parse(body);
  }

  /** The `null`s of a value and the objects that lead to them; `undefined` when it has none. */
  private _nulls(value: unknown): Record<string, unknown> | undefined {
    if (!mergePatch.isObject(value)) {
      return undefined;
    }
    const out: Record<string, unknown> = {};
    for (const [name, member] of Object.entries(value)) {
      const inner = member === null ? null : this._nulls(member);
      if (inner !== undefined) {
        Object.defineProperty(out, name, { value: inner, enumerable: true, writable: true });
      }
    }
    return Object.keys(out).length === 0 ? undefined : out;
  }
}

/**
 * The media types of a `PATCH` of an entity.
 * @internal
 */
export const patchMedia: PatchMedia = new PatchMediaImpl();

/**
 * Refuses a `PATCH` body of a media type the route does not take with `PatchMediaTypeError`
 * (415) and `Accept-Patch`, before the input is read: a JSON Patch array would otherwise end as a
 * 422 of the input type, which tells the client nothing of the media type (RFC 5789 2.2). Keeps
 * what the body is in the call's context for the handler.
 */
const patchMediaDef = defineCheck({
  fqn: 'leyyo.entity.http.PatchMedia',
  contexts: ['http'],
  failure: PatchMediaTypeError,
  callback: (ctx: HandlerContext): boolean => {
    const body = patchMedia.bodyOf(ctx);
    ctx.set(PATCH_BODY, body);
    if (body.kind === 'json-patch') {
      ctx.setLocal(JSON_PATCH_CHECKED, true);
    }
    return true;
  },
});

/**
 * The media type check of the `PATCH` route of `EntityController`.
 * @internal
 */
export const PatchMediaCheck = patchMediaDef.factory(() => patchMediaDef.decorate(undefined));

/**
 * Set in the handler context (never the call scope) by `PatchMediaCheck` for a JSON Patch body:
 * the request checks of the call ran up to it.
 */
const JSON_PATCH_CHECKED = token<boolean>('leyyo.entity.http.JsonPatchChecked');

/**
 * The instances of the controllers `EntityController` made, by their class (the class a route is
 * mounted with), for `JsonPatchCallInterceptor`.
 * @internal
 */
export const entityControllers = new WeakMap<AnyClass, object>();

/**
 * Takes a JSON Patch body past the input type of the `PATCH` route. The input type is a merge
 * patch of the entity (an object) and the input pipeline of `@leyyo/core` refuses an array at `$`
 * before the handler runs, with no way for a route to take a second input type per media type.
 * This interceptor wraps the whole call: the request checks (the security of the route, then
 * `PatchMediaCheck`, which checks the operations) run as for any call; when the input pipeline
 * then refuses the array of a JSON Patch, it reads the id, `?revision` and `If-Match` through
 * their own input type and calls the handler of the route with them, which takes the operations
 * from the call (`patchMedia.bodyOf`). Every other call and error passes as it is. The input
 * checks and enrichers and the handler interceptors of the route are not run for a JSON Patch;
 * the repository checks the write itself (types, field rules, hooks, revision).
 */
const jsonPatchCallDef = defineInterceptor({
  fqn: 'leyyo.entity.http.JsonPatchCall',
  contexts: ['http'],
  wraps: 'call',
  callback: async (
    ctx: HandlerContext,
    _options: undefined,
    call: () => Promise<unknown>,
  ): Promise<unknown> => {
    try {
      return await call();
    } catch (e) {
      // Only the refusal of the input pipeline: every request check ran (they run before it).
      if (
        !(e instanceof ValidationError) ||
        ctx.hasInput ||
        ctx.find(JSON_PATCH_CHECKED) !== true ||
        patchMedia.bodyOf(ctx).kind !== 'json-patch'
      ) {
        throw e;
      }
      // The instance the handler runs on; the core makes it only after the input pipeline, so a
      // first call finds none yet and takes it from the container.
      const controller = entityControllers.get(ctx.host) ?? (container.get(ctx.host) as object);
      const handler: unknown = Reflect.get(controller, ctx.member);
      if (typeof handler !== 'function') {
        throw e;
      }
      const request = ctx.get(HTTP_REQUEST);
      const input = parseInput(
        {
          id: request.params['id'],
          ...(request.query['revision'] === undefined
            ? {}
            : { revision: request.query['revision'] }),
          ...(request.headers['if-match'] === undefined
            ? {}
            : { ifMatch: request.headers['if-match'] }),
        },
        IfMatchDto,
      );
      if (ctx.isValidateOnly) {
        return undefined;
      }
      return (handler as (input: unknown, ctx: HandlerContext) => Promise<unknown>).call(
        controller,
        input,
        ctx,
      );
    }
  },
});

/**
 * The JSON Patch path of the `PATCH` route of `EntityController`.
 * @internal
 */
export const JsonPatchCallInterceptor = jsonPatchCallDef.factory(() =>
  jsonPatchCallDef.decorate(undefined),
);
