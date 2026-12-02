import { DeveloperError, schemaSteps, type SchemaStep } from '@leyyo/core';
import type { RecordCollection } from './record-collection.ts';

/**
 * The schema steps of the record collections: every collection joins the step of its namespace and
 * entity store when it is defined, so `leyyo run core.schema` makes its table and indexes without
 * code of its own in the feature.
 */
interface RecordSchema {
  /**
   * The step a collection joins: `records.{namespace}.{store}`, the namespace in kebab-case
   * (`records.delayed.main`, `records.caller-session.audit`).
   */
  stepName(namespace: string, store: string): string;
  /**
   * Adds a collection to the step of its namespace and store, adding the step the first time. A
   * collection of the same namespace, name and store replaces the one there, so two features (or
   * two copies of one) that define a table on one entity store add it once.
   */
  add(collection: RecordCollection, store: string): void;
  /**
   * Runs `ensure` of a collection, up to 3 times: pods that start together race for the same
   * objects, and PostgreSQL's `CREATE ... IF NOT EXISTS` fails on its catalog against a creation
   * still running; the next try finds what the other pod made. A failure that stays (a missing
   * permission) is thrown by the last try, a developer error at once.
   */
  ensure(collection: RecordCollection): Promise<void>;
}

/** The step of one namespace on one entity store, and its collections by name. */
interface Group {
  readonly step: SchemaStep;
  readonly collections: Map<string, RecordCollection>;
}

/** How often `ensure` runs in all, when another pod made an object meanwhile. */
const ENSURE_TRIES = 3;

class RecordSchemaImpl implements RecordSchema {
  private readonly _groups = new Map<string, Group>();

  stepName(namespace: string, store: string): string {
    return `records.${namespace.replaceAll('_', '-')}.${store}`;
  }

  add(collection: RecordCollection, store: string): void {
    const name = this.stepName(collection.options.namespace, store);
    let group = this._groups.get(name);
    if (group === undefined) {
      const collections = new Map<string, RecordCollection>();
      group = {
        collections,
        step: {
          name,
          // Read when the plan runs: the table carries the prefix of the loaded config.
          plan: () => [...collections.values()].map((c) => c.plan()),
          apply: async () => {
            for (const each of collections.values()) {
              await this.ensure(each);
            }
          },
        },
      };
      this._groups.set(name, group);
    }
    group.collections.set(collection.options.name, collection);
    // Added again after `schemaSteps.$testReset()` of a test, which forgets every step.
    if (!schemaSteps.list().includes(group.step)) {
      schemaSteps.add(group.step);
    }
  }

  async ensure(collection: RecordCollection): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await collection.ensure();
        return;
      } catch (e) {
        if (e instanceof DeveloperError || attempt >= ENSURE_TRIES) {
          throw e;
        }
      }
    }
  }
}

/** The schema steps of the record collections; internal to the package. */
export const recordSchema: RecordSchema = new RecordSchemaImpl();
