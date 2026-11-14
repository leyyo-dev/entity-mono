import { describe, expect, it } from 'vitest';
import { sqlText } from '@leyyo/entity-sql';

describe('[2.1] shared SQL text', () => {
  it('[2.1.1] a JSON path quotes every segment', () => {
    expect(sqlText.jsonPath([])).toBe('$');
    expect(sqlText.jsonPath(['address', 'city'])).toBe('$."address"."city"');
  });

  it('[2.1.2] LIKE values escape the wildcards and the escape, per dialect', () => {
    const value = 'a%b_c\\d[e!f';
    expect(sqlText.likeEscaped(value)).toBe('a\\%b\\_c\\\\d[e!f');
    // SQL Server also takes [ as a wildcard.
    expect(sqlText.likeEscaped(value, '\\', '[')).toBe('a\\%b\\_c\\\\d\\[e!f');
    // MySQL escapes with !.
    expect(sqlText.likeEscaped(value, '!')).toBe('a!%b!_c\\d[e!!f');
  });
});
