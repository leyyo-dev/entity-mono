import { BaseError, logger, settings } from '@leyyo/core';
import { RecordNotFoundError } from './errors/record-not-found.error.ts';
import type { EntityLoop } from './loop-host.ts';
import type { Repo } from './repo.ts';
import { repositories } from './repositories.ts';
import { TextSettings } from './text.settings.ts';
import { FQN } from './leyyo/namespace.ts';

/** A text in every language: `{ tr: '…', en: '…' }`. */
type TextValue = Readonly<Record<string, string>>;

/** The texts of one resource, by field. */
type ResourceTexts = Readonly<Record<string, TextValue>>;

/**
 * Where the listener hears of resource changes: `i18nHub` of `@leyyo/i18n-client` fits as it is
 * (it needs the topics from the hub of `@leyyo/core`; only this method is used, so this package
 * does not depend on it).
 */
export interface ResourceTextChannel {
  listenResources(
    entities: readonly string[],
    listener: (
      entity: string,
      values: Readonly<Record<string, ResourceTexts>>,
    ) => Promise<void> | void,
  ): Promise<{ stop(): Promise<void> }>;
}

/** What `EntityTextListener` hears and how it finds a record. */
export interface EntityTextListenerOptions {
  readonly channel: ResourceTextChannel;
  /** The id of the record a resource key names; the key itself by default. */
  readonly idOf?: (entity: string, key: string) => string;
  /**
   * Runs the write of an isolated entity in the context of the record's isolation (its tenant, ...),
   * which the application reads from the resource key or its own data. Without it the resources of
   * isolated entities are skipped with a warning.
   */
  readonly within?: (entity: string, key: string, write: () => Promise<void>) => Promise<void>;
}

const log = logger.named(FQN.of('EntityTextListener'));

/**
 * Takes the texts translated on the text server into the records (roadmap item [5] of this
 * repository): for every repository of this service with `@I18n` fields it listens to the
 * resources of its entity (`{entity}.i18n-resources-changed`, the leyyo rule `nam.3.6`) and writes
 * each changed field of a resource into the field of the same name of the record, whole (every
 * language). The write is an ordinary update, so the record's revision, events and outbox follow,
 * and its `{entity}.lookup-changed` clears the lookups other services hold.
 *
 * ```ts
 * const listener = new EntityTextListener({ channel: i18nHub });
 * await listener.start(); // e.g. in @OnReady
 * await listener.stop(); // e.g. in @OnDrain
 * ```
 *
 * It listens only with `TextSettings.shouldTakeResourceTexts` on (off by default), read at `start`.
 * A removed resource (`{}`) leaves the record as it is; a resource of a record that does not exist
 * is skipped; a field that is not `@I18n` on the entity is left out.
 */
export class EntityTextListener implements EntityLoop {
  private readonly _options: EntityTextListenerOptions;
  private readonly _listenings: { stop(): Promise<void> }[] = [];
  private readonly _entities = new Set<string>();
  private _stopAdded: (() => void) | undefined;

  constructor(options: EntityTextListenerOptions) {
    this._options = options;
  }

  /** The entities listened to now. */
  get entities(): readonly string[] {
    return [...this._entities].sort();
  }

  /** Listens to the resources of every repository with `@I18n` fields, and of those made later. */
  async start(): Promise<void> {
    if (this._stopAdded !== undefined || !settings.get(TextSettings).shouldTakeResourceTexts) {
      return;
    }
    this._stopAdded = repositories.onAdded((repo) => {
      this._listen(repo).catch((e: unknown) => {
        log.warn('the text listener could not listen to a new repository', BaseError.cast(e));
      });
    });
    for (const repo of repositories.list()) {
      await this._listen(repo);
    }
  }

  /** Stops listening. */
  async stop(): Promise<void> {
    this._stopAdded?.();
    this._stopAdded = undefined;
    const listenings = this._listenings.splice(0);
    this._entities.clear();
    await Promise.all(listenings.map((l) => l.stop()));
  }

  /**
   * Nothing to do at a tick of a platform cron: it has no round of its own, only the resource changes
   * its channel hands it, so it runs no timer on any host.
   */
  tick(): Promise<void> {
    return Promise.resolve();
  }

  /** Writes the changed resources of an entity into its records; the channel calls it. */
  async handle(entity: string, values: Readonly<Record<string, ResourceTexts>>): Promise<void> {
    const repo = repositories.findByFqn(entity);
    if (repo === undefined) {
      return;
    }
    const fields = this._i18nFields(repo);
    const isIsolated = repo.definition.isolation.length > 0;
    for (const [key, texts] of Object.entries(values)) {
      const changes = Object.fromEntries(
        Object.entries(texts).filter(([field]) => fields.includes(field)),
      );
      if (Object.keys(changes).length === 0) {
        continue;
      }
      const id = this._options.idOf?.(entity, key) ?? key;
      const write = async (): Promise<void> => {
        try {
          await repo.update(id, changes);
        } catch (e) {
          if (!(e instanceof RecordNotFoundError)) {
            throw e;
          }
          log.warn('a resource of a record that does not exist is skipped', { entity, key });
        }
      };
      if (!isIsolated) {
        await write();
      } else if (this._options.within === undefined) {
        log.warn('a resource of an isolated entity is skipped: give within to the text listener', {
          entity,
          key,
        });
      } else {
        await this._options.within(entity, key, write);
      }
    }
  }

  private async _listen(repo: Repo): Promise<void> {
    const entity = repo.definition.fqn;
    if (this._entities.has(entity) || this._i18nFields(repo).length === 0) {
      return;
    }
    this._entities.add(entity);
    this._listenings.push(
      await this._options.channel.listenResources([entity], (e, values) => this.handle(e, values)),
    );
  }

  private _i18nFields(repo: Repo): string[] {
    return [...repo.definition.fields.values()].filter((f) => f.flags.isI18n).map((f) => f.name);
  }
}
