import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { texts as i18n } from '@leyyo/common-i18n';
import { getFqn } from '@leyyo/core';
import {
  AcrossDeniedError,
  CascadeActionItems,
  DerivedWhenItems,
  EntityEventItems,
  FilterFieldError,
  ReportSyntaxError,
  InvalidRefError,
  IsolationMissingError,
  JsonPatchMalformedError,
  JsonPatchOpItems,
  JsonPatchTargetMissingError,
  JsonPatchTestFailedError,
  OnDeleteItems,
  RefModeItems,
  RecordNotFoundError,
  RelationNotFoundError,
  RevisionConflictError,
  RevisionRequiredError,
  TrashDeniedError,
  UniqueConflictError,
  UnknownFieldError,
  UnknownFieldPolicyItems,
} from '@leyyo/entity';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported literal value and error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('en texts', () => {
  test('[entity-t396] every literal value has a text', () => {
    const check = (fqn: string, items: readonly string[]): void => {
      // The list carries the FQN its texts are under.
      assert.equal(getFqn(items), fqn, fqn);
      testMatch.same(Object.keys(texts[fqn] ?? {}).sort(), [...items].sort(), fqn);
    };
    check('leyyo.entity.RefMode', RefModeItems);
    check('leyyo.entity.UnknownFieldPolicy', UnknownFieldPolicyItems);
    check('leyyo.entity.DerivedWhen', DerivedWhenItems);
    check('leyyo.entity.OnDelete', OnDeleteItems);
    check('leyyo.entity.CascadeAction', CascadeActionItems);
    check('leyyo.entity.EntityEvent', EntityEventItems);
    check('leyyo.entity.JsonPatchOp', JsonPatchOpItems);
  });

  test('[entity-t397] every error class has a text', () => {
    const errors = texts['leyyo.entity.error'] ?? {};
    for (const cls of [
      AcrossDeniedError,
      FilterFieldError,
      ReportSyntaxError,
      InvalidRefError,
      IsolationMissingError,
      JsonPatchMalformedError,
      JsonPatchTargetMissingError,
      JsonPatchTestFailedError,
      RecordNotFoundError,
      RelationNotFoundError,
      RevisionConflictError,
      RevisionRequiredError,
      TrashDeniedError,
      UniqueConflictError,
      UnknownFieldError,
    ]) {
      assert.equal(typeof errors[cls.name], 'string', cls.name);
    }
  });
});

describe('reading', () => {
  test('[entity-t398] @leyyo/common-i18n finds the texts of this package and of entity-types', () => {
    assert.equal(i18n.find('leyyo.entity.OnDelete', 'mark', { language: 'en' }), 'Mark as deleted');
    assert.equal(i18n.find('leyyo.entity.FilterOp', 'null', { language: 'en' }), 'is null');
    assert.equal(
      typeof i18n.find('leyyo.entity.error', 'RecordNotFoundError', { language: 'en' }),
      'string',
    );
  });
});
