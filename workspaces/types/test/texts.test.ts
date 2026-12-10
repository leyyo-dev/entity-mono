import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import {
  FilterOpItems,
  LookupKeyItems,
  RelationKindItems,
  RelationRoleItems,
  ReportFnItems,
} from '@leyyo/entity-types';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value and error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('en texts', () => {
  test('[entity-t514] every literal value has a text', () => {
    const check = (fqn: string, items: readonly string[]): void => {
      testMatch.same(Object.keys(texts[fqn] ?? {}).sort(), [...items].sort(), fqn);
    };
    check('leyyo.entity.FilterOp', FilterOpItems);
    check('leyyo.entity.LookupKey', LookupKeyItems);
    check('leyyo.entity.ReportFn', ReportFnItems);
    check('leyyo.entity.RelationKind', RelationKindItems);
    check('leyyo.entity.RelationRole', RelationRoleItems);
  });
});
