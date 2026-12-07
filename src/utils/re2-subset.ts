/**
 * Validates a regular expression against a conservative subset of Go's RE2 syntax.
 *
 * Every pattern accepted here also compiles with Go `regexp`. The reverse is not true: valid RE2
 * that is rarely needed in a name filter (`\p{...}`, `\x{...}`, octal escapes, `\Q...\E`, POSIX
 * classes, `(?<name>...)`) is rejected. Callers use it where a backend silently treats a pattern
 * that does not compile as matching nothing, so an unknown construct must fail closed.
 */

/** Escapes accepted outside a character class. */
const ESCAPES = new Set([..."dDwWsSbBAztnrfva"]);
/** Escapes accepted inside a character class (no assertions). */
const CLASS_ESCAPES = new Set([..."dDwWsStnrfva"]);
/** Zero-width escapes; repeating them is rejected. */
const ASSERTION_ESCAPES = new Set([..."bBAz"]);
const PUNCTUATION = /^[!-/:-@[-`{-~]$/;
/** Go's limit on a repeat count, and on the product of nested repeat counts. */
const MAX_REPEAT = 1000;
const MAX_LENGTH = 1000;

class Re2SubsetError extends Error {}

/** An atom's shape: whether it can be repeated, and the product of the repeat counts inside it. */
interface Atom {
  repeatable: boolean;
  repeats: number;
}

class Parser {
  private i = 0;
  private readonly names = new Set<string>();

  constructor(private readonly src: string) {}

  parse(): void {
    this.alternation();
    if (this.i < this.src.length) this.error(`unexpected "${this.src[this.i]}"`);
  }

  private error(message: string): never {
    throw new Re2SubsetError(`${message} at position ${this.i}`);
  }

  private peek(offset = 0): string | undefined {
    return this.src[this.i + offset];
  }

  /** Returns the largest product of nested repeat counts in the alternation. */
  private alternation(): number {
    let repeats = this.concatenation();
    while (this.peek() === "|") {
      this.i++;
      repeats = Math.max(repeats, this.concatenation());
    }
    return repeats;
  }

  private concatenation(): number {
    let repeats = 1;
    for (;;) {
      const c = this.peek();
      if (c === undefined || c === "|" || c === ")") return repeats;
      const atom = this.atom();
      const count = this.quantifier();
      if (count === undefined) {
        repeats = Math.max(repeats, atom.repeats);
        continue;
      }
      if (!atom.repeatable) this.error("nothing to repeat");
      if (this.isQuantifierStart()) this.error("nested repetition");
      const product = atom.repeats * count;
      if (product > MAX_REPEAT) this.error(`nested repeat counts above ${MAX_REPEAT}`);
      repeats = Math.max(repeats, product);
    }
  }

  private atom(): Atom {
    const c = this.src[this.i];
    switch (c) {
      case "(":
        return this.group();
      case "[":
        this.characterClass();
        return { repeatable: true, repeats: 1 };
      case "\\":
        return { repeatable: !ASSERTION_ESCAPES.has(this.escape(ESCAPES)), repeats: 1 };
      case "^":
      case "$":
        this.i++;
        return { repeatable: false, repeats: 1 };
      case "*":
      case "+":
      case "?":
        return this.error("nothing to repeat");
      case "{":
        // Go reads a brace that does not start a valid repeat as a literal; rejecting it makes a
        // mistyped repeat fail instead of matching a literal brace.
        return this.error('"{" must start a repeat like {2} or {1,3}');
      default:
        this.i += this.src.codePointAt(this.i)! > 0xffff ? 2 : 1;
        return { repeatable: true, repeats: 1 };
    }
  }

  private group(): Atom {
    this.i++;
    if (this.peek() === "?") {
      this.i++;
      if (this.peek() === ":") {
        this.i++;
      } else if (this.peek() === "P" && this.peek(1) === "<") {
        this.i += 2;
        this.groupName();
      } else {
        const hasFlags = this.flags();
        if (this.peek() === ")") {
          if (!hasFlags) this.error("empty flag group");
          this.i++;
          return { repeatable: false, repeats: 1 };
        }
        if (this.peek() !== ":") this.error("unsupported group syntax");
        this.i++;
      }
    }
    const repeats = this.alternation();
    if (this.peek() !== ")") this.error('missing ")"');
    this.i++;
    return { repeatable: true, repeats };
  }

  private groupName(): void {
    const start = this.i;
    while (/^[A-Za-z0-9_]$/.test(this.peek() ?? "")) this.i++;
    if (this.i === start || this.peek() !== ">") this.error("invalid group name");
    const name = this.src.slice(start, this.i);
    if (this.names.has(name)) this.error(`duplicate group name ${name}`);
    this.names.add(name);
    this.i++;
  }

  /** Parses `ims`, `-ims` or `ims-ims` flags; returns whether any flag was given. */
  private flags(): boolean {
    let any = false;
    let negated = false;
    let afterDash = false;
    for (;;) {
      const c = this.peek();
      if (c !== undefined && "imsU".includes(c)) {
        any = true;
        afterDash = false;
        this.i++;
      } else if (c === "-" && !negated) {
        negated = true;
        afterDash = true;
        this.i++;
      } else {
        if (afterDash) this.error("missing flag after -");
        return any;
      }
    }
  }

  private escape(allowed: Set<string>): string {
    const c = this.peek(1);
    if (c === undefined) this.error("trailing backslash");
    if (!PUNCTUATION.test(c) && !allowed.has(c)) this.error(`unsupported escape \\${c}`);
    this.i += 2;
    return c;
  }

  private characterClass(): void {
    this.i++;
    if (this.peek() === "^") this.i++;
    let first = true;
    for (;;) {
      const c = this.peek();
      if (c === undefined) this.error('missing "]"');
      if (c === "]" && !first) {
        this.i++;
        return;
      }
      if (c === "[" && this.peek(1) === ":") this.error("POSIX classes are not supported");
      first = false;
      const lo = this.classChar();
      if (this.peek() === "-" && this.peek(1) !== "]" && this.peek(1) !== undefined) {
        this.i++;
        const hi = this.classChar();
        if (lo === undefined || hi === undefined) this.error("invalid range endpoint");
        if (lo > hi) this.error("range out of order");
      }
    }
  }

  /** Code point of a single-character class item; undefined for an escape such as \d or \t. */
  private classChar(): number | undefined {
    if (this.peek() === "\\") {
      const escaped = this.escape(CLASS_ESCAPES);
      return PUNCTUATION.test(escaped) ? escaped.codePointAt(0) : undefined;
    }
    const cp = this.src.codePointAt(this.i)!;
    this.i += cp > 0xffff ? 2 : 1;
    return cp;
  }

  private isQuantifierStart(): boolean {
    const c = this.peek();
    return c === "*" || c === "+" || c === "?" || (c === "{" && /^\{\d/.test(this.src.slice(this.i)));
  }

  /**
   * Parses an optional quantifier and lazy `?`. Returns the count Go uses for its nested-repeat
   * limit (the upper bound, or the lower bound when unbounded; 1 for `*`, `+`, `?`), or undefined.
   */
  private quantifier(): number | undefined {
    const c = this.peek();
    let count: number;
    if (c === "*" || c === "+" || c === "?") {
      this.i++;
      count = 1;
    } else if (c === "{") {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(this.src.slice(this.i));
      if (!m) this.error('"{" must start a repeat like {2} or {1,3}');
      const min = Number(m[1]);
      const bounded = m[2] === undefined || m[3] !== "";
      const max = m[2] === undefined ? min : bounded ? Number(m[3]) : min;
      if (min > MAX_REPEAT || max > MAX_REPEAT) this.error(`repeat count above ${MAX_REPEAT}`);
      if (max < min) this.error("repeat range out of order");
      this.i += m[0].length;
      count = Math.max(max, 1);
    } else {
      return undefined;
    }
    if (this.peek() === "?") this.i++;
    return count;
  }
}

/** Returns undefined when `pattern` is in the supported RE2 subset, otherwise why it is not. */
export function re2SubsetError(pattern: string): string | undefined {
  if (pattern.length > MAX_LENGTH) return `longer than ${MAX_LENGTH} characters`;
  try {
    new Parser(pattern).parse();
    return undefined;
  } catch (err) {
    if (err instanceof Re2SubsetError) return err.message;
    throw err;
  }
}
