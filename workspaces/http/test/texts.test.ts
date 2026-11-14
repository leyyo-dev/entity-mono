import { describe, expect, it } from 'vitest';
import { getFqn } from '@leyyo/core';
import { EntityRouteItems } from '@leyyo/entity-http';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[3.1] en texts', () => {
  it('[3.1.1] every literal value has a text', () => {
    const fqn = 'leyyo.entity.http.EntityRoute';
    // The list carries the FQN its texts are under.
    expect(getFqn(EntityRouteItems)).toBe(fqn);
    expect(Object.keys(texts[fqn] ?? {}).sort()).toEqual([...EntityRouteItems].sort());
  });
});
