/**
 * The most a regular expression of the linear subset may hold; more is outside the subset.
 */
const LIMITS = Object.freeze({
  /** The number of a counted repeat: `{n}`, `{n,}`, `{n,m}`. */
  count: 100,
  /** The characters one match can take, an unbounded repeat counted once: the steps of a run. */
  width: 100,
  /**
   * The ways the repeats of a varying count can share a text: the product of `max - min + 1` of
   * every `?` and `{n,m}`. A backtracking engine tries at most this many per place of the text.
   */
  ways: 16,
  /** Expressions kept parsed. */
  cached: 64,
});

/** The characters with a meaning of their own; a literal one is written with a backslash. */
const SPECIAL = '\\^$.|?*+()[]{}';
const BACKSLASH = 92;

/** The characters of `\d`, `\w` and `\s` as JavaScript reads them without the `u` flag. */
const isDigit = (code: number): boolean => code >= 48 && code <= 57;
const isWord = (code: number): boolean =>
  isDigit(code) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
const isSpace = (code: number): boolean =>
  (code >= 9 && code <= 13) ||
  code === 32 ||
  code === 0xa0 ||
  code === 0x1680 ||
  (code >= 0x2000 && code <= 0x200a) ||
  code === 0x2028 ||
  code === 0x2029 ||
  code === 0x202f ||
  code === 0x205f ||
  code === 0x3000 ||
  code === 0xfeff;
/** `.`: every character but a line end. */
const isNotLineEnd = (code: number): boolean =>
  code !== 10 && code !== 13 && code !== 0x2028 && code !== 0x2029;
const isSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdfff;
/** A punctuation character of ASCII: the only ones a backslash makes literal. */
const isPunctuation = (code: number): boolean =>
  code > 32 && code < 127 && !isWord(code) && code !== 95;

/** Whether a UTF-16 code unit is one of the characters of an atom. */
type CharTest = (code: number) => boolean;

/** The shorthand classes: `\d`, `\w`, `\s` and their opposites. */
const SHORTHANDS: Readonly<Record<string, CharTest>> = {
  d: isDigit,
  w: isWord,
  s: isSpace,
  D: (code) => !isDigit(code),
  W: (code) => !isWord(code),
  S: (code) => !isSpace(code),
};

/** A step of a run: one character, taken once, at most once, or any number of times. */
interface Step {
  readonly accepts: CharTest;
  readonly kind: 'one' | 'optional' | 'many';
}

/** An expression of the linear subset, ready to run. */
interface Program {
  readonly steps: readonly Step[];
  /** `^`: a match starts at the start of the text. */
  readonly isFromStart: boolean;
  /** `$`: a match ends at the end of the text. */
  readonly isToEnd: boolean;
}

/** An atom with its repeat, as parsed. */
interface Atom {
  readonly accepts: CharTest;
  readonly min: number;
  /** `Infinity` for `*`, `+` and `{n,}`. */
  readonly max: number;
}

/** What is wrong with an expression, as a caller reads it. */
class PatternProblem {
  constructor(readonly text: string) {}
}

/**
 * The regular expressions a caller may send (`matches` with `/.../` on a field of
 * `@Filterable({ isRegex: true })`): a subset whose matching takes a time linear in the text on
 * every engine, also on a backtracking one (V8, PCRE of MongoDB and Cosmos DB, ICU of MySQL,
 * Oracle), and that means the same on all of them.
 *
 * The subset, a list of what is allowed (everything else is outside it):
 * - a sequence of atoms: a literal character, `.`, `\d` `\w` `\s` (and `\D` `\W` `\S`), a
 *   punctuation character after a backslash (`\.`), a class `[a-z0-9_]` or `[^,;]`;
 * - a repeat after an atom: `?`, `*`, `+`, `{n}`, `{n,}`, `{n,m}`, numbers up to 100;
 * - `^` as the first character and `$` as the last.
 *
 * No groups, alternatives, backreferences, lookarounds, lazy or possessive repeats, word
 * boundaries or flags. And three bounds that keep a backtracking engine linear:
 * - one unbounded repeat (`*`, `+`, `{n,}`) at most, and only in an expression that starts with
 *   `^`: one start, and at most text-length ways to share the text;
 * - the ways the repeats of a varying count (`?`, `{n,m}`) can share a text, the product of
 *   their `max - min + 1`, is at most 16;
 * - a match takes at most 100 characters besides the unbounded repeat.
 *
 * So a backtracking engine does at most 16 × 100 steps per place of the text. In the process the
 * expression never reaches the engine of JavaScript: `test` runs it as a state machine, every
 * state at once, in text × steps.
 */
export interface LinearPattern {
  /**
   * What keeps an expression (the text between the slashes) out of the subset, as a sentence for
   * the caller; `undefined` for an expression of the subset.
   */
  problemOf(source: string): string | undefined;
  /**
   * Whether the expression matches somewhere in the text, in at most text × 100 steps;
   * `undefined` for an expression outside the subset, which this never runs.
   */
  test(source: string, text: string): boolean | undefined;
}

class LinearPatternImpl implements LinearPattern {
  /** The last expressions, parsed; the oldest leaves first. */
  private readonly _parsed = new Map<string, Program | PatternProblem>();

  problemOf(source: string): string | undefined {
    const parsed = this._of(source);
    return parsed instanceof PatternProblem ? parsed.text : undefined;
  }

  test(source: string, text: string): boolean | undefined {
    const parsed = this._of(source);
    return parsed instanceof PatternProblem ? undefined : this._run(parsed, text);
  }

  private _of(source: string): Program | PatternProblem {
    let parsed = this._parsed.get(source);
    if (parsed === undefined) {
      parsed = this._parse(source);
      if (this._parsed.size >= LIMITS.cached) {
        const [oldest] = this._parsed.keys();
        this._parsed.delete(oldest ?? source);
      }
      this._parsed.set(source, parsed);
    }
    return parsed;
  }

  /** Every state of the expression at once: no path is tried twice, whatever the text. */
  private _run(program: Program, text: string): boolean {
    const { steps, isFromStart, isToEnd } = program;
    const end = steps.length;
    let active = new Uint8Array(end + 1);
    let next = new Uint8Array(end + 1);
    // A state and the ones reached from it without a character: past the steps that may be skipped.
    const add = (states: Uint8Array, from: number): void => {
      for (let at = from; states[at] !== 1; at++) {
        states[at] = 1;
        if (at === end || steps[at]?.kind === 'one') {
          return;
        }
      }
    };
    add(active, 0);
    for (let at = 0; at < text.length; at++) {
      if (!isToEnd && active[end] === 1) {
        return true;
      }
      const code = text.charCodeAt(at);
      next.fill(0);
      for (let state = 0; state < end; state++) {
        const step = steps[state];
        if (active[state] === 1 && step?.accepts(code) === true) {
          add(next, step.kind === 'many' ? state : state + 1);
        }
      }
      if (!isFromStart) {
        add(next, 0);
      }
      [active, next] = [next, active];
    }
    return active[end] === 1;
  }

  private _parse(source: string): Program | PatternProblem {
    const isFromStart = source.startsWith('^');
    const hasEnd = source.endsWith('$') && !this._isEscapedAt(source, source.length - 1);
    const body = source.slice(isFromStart ? 1 : 0, hasEnd ? -1 : undefined);
    const atoms: Atom[] = [];
    let at = 0;
    while (at < body.length) {
      const atom = this._atom(body, at);
      if (atom instanceof PatternProblem) {
        return atom;
      }
      const repeat = this._repeat(body, atom.end);
      if (repeat instanceof PatternProblem) {
        return repeat;
      }
      if (repeat.end > atom.end && atom.end - at === 1 && isSurrogate(body.charCodeAt(at))) {
        return new PatternProblem('a repeat follows a character outside the basic plane');
      }
      atoms.push({ accepts: atom.accepts, min: repeat.min, max: repeat.max });
      at = repeat.end;
    }
    return this._bounded(atoms, isFromStart) ?? this._program(atoms, isFromStart, hasEnd);
  }

  /** The bounds that keep a backtracking engine linear; see `LinearPattern`. */
  private _bounded(atoms: readonly Atom[], isFromStart: boolean): PatternProblem | undefined {
    const unbounded = atoms.filter((a) => a.max === Infinity);
    if (unbounded.length > 1) {
      return new PatternProblem('the regular expression has at most one of *, + and {n,}');
    }
    if (unbounded.length === 1 && !isFromStart) {
      return new PatternProblem('a regular expression with *, + or {n,} starts with ^');
    }
    let ways = 1;
    let width = 0;
    for (const atom of atoms) {
      const max = atom.max === Infinity ? atom.min + 1 : atom.max;
      ways *= atom.max === Infinity ? 1 : atom.max - atom.min + 1;
      width += max;
      if (ways > LIMITS.ways) {
        return new PatternProblem(
          `the repeats ? and {n,m} of the regular expression vary in at most ${String(LIMITS.ways)} ways together`,
        );
      }
      if (width > LIMITS.width) {
        return new PatternProblem(
          `the regular expression matches at most ${String(LIMITS.width)} characters besides its * or +`,
        );
      }
    }
    return undefined;
  }

  private _program(atoms: readonly Atom[], isFromStart: boolean, isToEnd: boolean): Program {
    const steps: Step[] = [];
    for (const { accepts, min, max } of atoms) {
      for (let i = 0; i < min; i++) {
        steps.push({ accepts, kind: 'one' });
      }
      if (max === Infinity) {
        steps.push({ accepts, kind: 'many' });
      } else {
        for (let i = min; i < max; i++) {
          steps.push({ accepts, kind: 'optional' });
        }
      }
    }
    return { steps, isFromStart, isToEnd };
  }

  /** Whether the character at `at` stands after an odd number of backslashes. */
  private _isEscapedAt(source: string, at: number): boolean {
    let count = 0;
    for (let i = at - 1; i >= 0 && source.charCodeAt(i) === BACKSLASH; i--) {
      count++;
    }
    return count % 2 === 1;
  }

  /** The atom at `at`: its characters and where it ends. */
  private _atom(
    body: string,
    at: number,
  ): { readonly accepts: CharTest; readonly end: number } | PatternProblem {
    const c = body.charAt(at);
    if (c === '\\') {
      const escaped = this._escape(body, at);
      return escaped ?? new PatternProblem(this._escapeProblem(body, at));
    }
    if (c === '[') {
      return this._class(body, at);
    }
    if (c === '.') {
      return { accepts: isNotLineEnd, end: at + 1 };
    }
    if (c === '(' || c === ')' || c === '|') {
      return new PatternProblem('the regular expression has no groups and no alternatives');
    }
    if (c === '^' || c === '$') {
      return new PatternProblem('^ stands only first and $ only last in the regular expression');
    }
    if (SPECIAL.includes(c)) {
      return new PatternProblem(
        `${c} of the regular expression follows a character, or is written \\${c}`,
      );
    }
    const code = body.charCodeAt(at);
    return { accepts: (other) => other === code, end: at + 1 };
  }

  /** `\d` and the like, or a punctuation character after a backslash. */
  private _escape(
    body: string,
    at: number,
  ): { readonly accepts: CharTest; readonly end: number } | undefined {
    const c = body.charAt(at + 1);
    const shorthand = SHORTHANDS[c];
    if (c !== '' && shorthand !== undefined && Object.hasOwn(SHORTHANDS, c)) {
      return { accepts: shorthand, end: at + 2 };
    }
    const code = body.charCodeAt(at + 1);
    return c !== '' && isPunctuation(code)
      ? { accepts: (other) => other === code, end: at + 2 }
      : undefined;
  }

  private _escapeProblem(body: string, at: number): string {
    const c = body.charAt(at + 1);
    return c === ''
      ? 'the regular expression ends with a backslash'
      : `\\${c} is not allowed in the regular expression: only \\d, \\w, \\s, \\D, \\W, \\S and a punctuation character`;
  }

  /** A class: `[abc]`, `[a-z0-9_]`, `[^,;]`, with `\d` and the like and escaped punctuation. */
  private _class(
    body: string,
    start: number,
  ): { readonly accepts: CharTest; readonly end: number } | PatternProblem {
    const isNegated = body.charAt(start + 1) === '^';
    const tests: CharTest[] = [];
    let at = start + (isNegated ? 2 : 1);
    for (;;) {
      const c = body.charAt(at);
      if (c === '') {
        return new PatternProblem('a class of the regular expression is not closed');
      }
      if (c === ']') {
        break;
      }
      const low = this._classChar(body, at);
      if (low instanceof PatternProblem) {
        return low;
      }
      at = low.end;
      if (low.code === undefined) {
        tests.push(low.accepts);
        continue;
      }
      const from = low.code;
      // A range: `a-z`; a `-` before the end of the class is a character.
      if (body.charAt(at) === '-' && body.charAt(at + 1) !== ']' && body.charAt(at + 1) !== '') {
        const high = this._classChar(body, at + 1);
        if (high instanceof PatternProblem) {
          return high;
        }
        const to = high.code;
        if (to === undefined || to < from) {
          return new PatternProblem('a range of a class goes from a character to a later one');
        }
        tests.push((code) => code >= from && code <= to);
        at = high.end;
      } else {
        tests.push((code) => code === from);
      }
    }
    if (tests.length === 0) {
      return new PatternProblem('a class of the regular expression has characters');
    }
    return {
      accepts: (code) => tests.some((t) => t(code)) !== isNegated,
      end: at + 1,
    };
  }

  /** A member of a class: a character (`code`) or a shorthand (`accepts` only). */
  private _classChar(
    body: string,
    at: number,
  ):
    | { readonly accepts: CharTest; readonly code: number | undefined; readonly end: number }
    | PatternProblem {
    const c = body.charAt(at);
    const code = body.charCodeAt(at);
    if (c === '[') {
      return new PatternProblem('[ inside a class of the regular expression is written \\[');
    }
    if (isSurrogate(code)) {
      return new PatternProblem('a class holds no character outside the basic plane');
    }
    if (c !== '\\') {
      return { accepts: (other) => other === code, code, end: at + 1 };
    }
    const escaped = this._escape(body, at);
    if (escaped === undefined) {
      return new PatternProblem(this._escapeProblem(body, at));
    }
    const next = body.charAt(at + 1);
    return {
      accepts: escaped.accepts,
      code: Object.hasOwn(SHORTHANDS, next) ? undefined : body.charCodeAt(at + 1),
      end: escaped.end,
    };
  }

  /** The repeat at `at`, if one stands there: its counts and where it ends. */
  private _repeat(
    body: string,
    at: number,
  ): { readonly min: number; readonly max: number; readonly end: number } | PatternProblem {
    const c = body.charAt(at);
    let found: { min: number; max: number; end: number };
    if (c === '?') {
      found = { min: 0, max: 1, end: at + 1 };
    } else if (c === '*') {
      found = { min: 0, max: Infinity, end: at + 1 };
    } else if (c === '+') {
      found = { min: 1, max: Infinity, end: at + 1 };
    } else if (c === '{') {
      const counted = /^\{(\d{1,3})(?:(,)(\d{1,3})?)?\}/.exec(body.slice(at, at + 10));
      if (counted === null) {
        return new PatternProblem(
          'a repeat in braces is {n}, {n,} or {n,m}; a brace is written \\{',
        );
      }
      const min = Number(counted[1]);
      const max =
        counted[2] === undefined ? min : counted[3] === undefined ? Infinity : Number(counted[3]);
      if (min > LIMITS.count || (max !== Infinity && max > LIMITS.count) || max < min) {
        return new PatternProblem(
          `a repeat in braces counts up to ${String(LIMITS.count)}, the smaller number first`,
        );
      }
      found = { min, max, end: at + counted[0].length };
    } else {
      return { min: 1, max: 1, end: at };
    }
    // Lazy (`*?`) and possessive (`*+`) repeats, and a repeat of a repeat.
    if ('?*+{'.includes(body.charAt(found.end)) && body.charAt(found.end) !== '') {
      return new PatternProblem('a repeat of the regular expression follows a character, once');
    }
    return found;
  }
}

/**
 * The regular expressions of callers: the subset that is linear on every engine.
 * @internal
 */
export const linearPattern: LinearPattern = new LinearPatternImpl();
