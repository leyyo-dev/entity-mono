import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { sqlText } from '@leyyo/entity-sql';

describe('[2.1] shared SQL text', () => {
  test('[2.1.1] a JSON path quotes every segment', () => {
    assert.equal(sqlText.jsonPath([]), '$');
    assert.equal(sqlText.jsonPath(['address', 'city']), '$."address"."city"');
  });

  test('[2.1.2] LIKE values escape the wildcards and the escape, per dialect', () => {
    const value = 'a%b_c\\d[e!f';
    assert.equal(sqlText.likeEscaped(value), 'a\\%b\\_c\\\\d[e!f');
    // SQL Server also takes [ as a wildcard.
    assert.equal(sqlText.likeEscaped(value, '\\', '['), 'a\\%b\\_c\\\\d\\[e!f');
    // MySQL escapes with !.
    assert.equal(sqlText.likeEscaped(value, '!'), 'a!%b!_c\\d[e!!f');
  });
});
