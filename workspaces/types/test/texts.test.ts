import { describe, expect, it } from 'vitest';
import { FilterOpItems, PairKeyItems, ReportFnItems } from '@leyyo/entity-types';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value and error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[2.1] en texts', () => {
  it('[2.1.1] every literal value has a text', () => {
    const check = (fqn: string, items: readonly string[]): void => {
      expect(Object.keys(texts[fqn] ?? {}).sort(), fqn).toEqual([...items].sort());
    };
    check('leyyo.entity.FilterOp', FilterOpItems);
    check('leyyo.entity.PairKey', PairKeyItems);
    check('leyyo.entity.ReportFn', ReportFnItems);
  });
});
