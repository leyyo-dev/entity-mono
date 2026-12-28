import { logger } from '@leyyo/core';
import type {
  EntityEventData,
  ExchangeEventData,
  FilesEventData,
  SchemaEventData,
} from './outbox.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('EntityEventCheck'));

/** Whether the value is a plain object (not `null`, not a list). */
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Checks the shape of the data of an entity event before a handler reads it (`EntityWorker`,
 * `EntitySearchFeeder`, `EntityLookupListener`, the ClickHouse mirror): the data comes from a broker
 * or the outbox, so a handler never assumes its shape. Data of another shape is logged (`warn`,
 * with the topic only) and skipped: delivering it again never changes it.
 */
export interface EntityEventCheck {
  /**
   * Whether `data` is an `EntityEventData`: an object with a text `entity` and `id`, a number
   * `revision`, and `isolation`, when given, an object of texts.
   */
  isRecord(topic: string, data: unknown): data is EntityEventData;
  /** Whether `data` is a `SchemaEventData`: a text `entity` and a number `schema`. */
  isSchema(topic: string, data: unknown): data is SchemaEventData;
  /** Whether `data` is an `ExchangeEventData`: a text `entity`. */
  isExchange(topic: string, data: unknown): data is ExchangeEventData;
  /**
   * Whether `data` is a `FilesEventData`: a record (`isRecord`), an owner of two texts, and a list
   * of changes, each with a text `hook` and lists of texts `claim` and `release`.
   */
  isFiles(topic: string, data: unknown): data is FilesEventData;
}

class EntityEventCheckImpl implements EntityEventCheck {
  isRecord(topic: string, data: unknown): data is EntityEventData {
    const isolation = isObject(data) ? data['isolation'] : undefined;
    const ok =
      isObject(data) &&
      typeof data['entity'] === 'string' &&
      typeof data['id'] === 'string' &&
      typeof data['revision'] === 'number' &&
      (isolation === undefined ||
        (isObject(isolation) && Object.values(isolation).every((v) => typeof v === 'string')));
    return ok || this._skip(topic);
  }

  isSchema(topic: string, data: unknown): data is SchemaEventData {
    const ok =
      isObject(data) && typeof data['entity'] === 'string' && typeof data['schema'] === 'number';
    return ok || this._skip(topic);
  }

  isExchange(topic: string, data: unknown): data is ExchangeEventData {
    const ok = isObject(data) && typeof data['entity'] === 'string';
    return ok || this._skip(topic);
  }

  isFiles(topic: string, data: unknown): data is FilesEventData {
    if (!this.isRecord(topic, data)) {
      return false;
    }
    const value = data as unknown as Record<string, unknown>;
    const owner = value['owner'];
    const changes = value['changes'];
    const texts = (v: unknown): boolean =>
      Array.isArray(v) && v.every((i) => typeof i === 'string');
    const ok =
      isObject(owner) &&
      typeof owner['urn'] === 'string' &&
      typeof owner['id'] === 'string' &&
      Array.isArray(changes) &&
      changes.every(
        (c) =>
          isObject(c) &&
          typeof c['hook'] === 'string' &&
          texts(c['claim']) &&
          texts(c['release']) &&
          (c['isReleaseAll'] === undefined || typeof c['isReleaseAll'] === 'boolean'),
      );
    return ok || this._skip(topic);
  }

  /** Logs data of another shape; never its values, which may hold anything. */
  private _skip(topic: string): false {
    log.warn('an entity event of another shape is skipped', { topic });
    return false;
  }
}

/** Checks the shape of the data of entity events. */
export const entityEventCheck: EntityEventCheck = new EntityEventCheckImpl();
