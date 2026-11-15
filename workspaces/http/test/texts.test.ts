import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { getFqn } from '@leyyo/core';
import { EntityRouteItems } from '@leyyo/entity-http';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[3.1] en texts', () => {
  test('[3.1.1] every literal value has a text', () => {
    const fqn = 'leyyo.entity.http.EntityRoute';
    // The list carries the FQN its texts are under.
    assert.equal(getFqn(EntityRouteItems), fqn);
    testMatch.same(Object.keys(texts[fqn] ?? {}).sort(), [...EntityRouteItems].sort());
  });
});
