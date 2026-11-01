import { describe, expect, it } from 'vitest';
import {
  CascadeActionItems,
  DerivedWhenItems,
  FilterFieldError,
  InvalidPortionError,
  IsolationMissingError,
  OnDeleteItems,
  PortionModeItems,
  RecordNotFoundError,
  RelationNotFoundError,
  RevisionConflictError,
  UniqueConflictError,
  UnknownFieldError,
  UnknownFieldPolicyItems,
} from '@leyyo/entity';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value and error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('[7.1] en texts', () => {
  it('[7.1.1] every literal value has a text', () => {
    const check = (fqn: string, items: readonly string[]): void => {
      expect(Object.keys(texts[fqn] ?? {}).sort(), fqn).toEqual([...items].sort());
    };
    check('leyyo.entity.PortionMode', PortionModeItems);
    check('leyyo.entity.UnknownFieldPolicy', UnknownFieldPolicyItems);
    check('leyyo.entity.DerivedWhen', DerivedWhenItems);
    check('leyyo.entity.OnDelete', OnDeleteItems);
    check('leyyo.entity.CascadeAction', CascadeActionItems);
  });

  it('[7.1.2] every error class has a text', () => {
    const errors = texts['leyyo.entity.error'] ?? {};
    for (const cls of [
      FilterFieldError,
      InvalidPortionError,
      IsolationMissingError,
      RecordNotFoundError,
      RelationNotFoundError,
      RevisionConflictError,
      UniqueConflictError,
      UnknownFieldError,
    ]) {
      expect(errors[cls.name], cls.name).toBeTypeOf('string');
    }
  });
});
