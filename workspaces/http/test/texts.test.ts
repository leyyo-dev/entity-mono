import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { getFqn } from '@leyyo/core';
import {
  EntityRouteItems,
  JsonPatchTooLongError,
  PatchMediaTypeError,
  RevisionPreconditionError,
} from '@leyyo/entity-http';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('en texts', () => {
  test('[entity-t492] every literal value has a text', () => {
    const fqn = 'leyyo.entity.http.EntityRoute';
    // The list carries the FQN its texts are under.
    assert.equal(getFqn(EntityRouteItems), fqn);
    testMatch.same(Object.keys(texts[fqn] ?? {}).sort(), [...EntityRouteItems].sort());
  });

  test('[entity-t921] every error class has a text', () => {
    const errors = texts['leyyo.entity.http.error'] ?? {};
    for (const cls of [JsonPatchTooLongError, PatchMediaTypeError, RevisionPreconditionError]) {
      assert.equal(typeof errors[cls.name], 'string', cls.name);
    }
  });
});
