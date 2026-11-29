// Port of the string half of coquina_flutter lib/domain/kotlin_compat.dart (the parts the domain has needed so far):
// Kotlin String functions whose JavaScript namesakes behave differently. Indexes are UTF-16 code units, as in Kotlin.

/** Kotlin Char.isWhitespace(): U+0009..U+000D, U+001C..U+0020, Zs, Zl, Zp. Not U+0085, U+180E or U+FEFF. */
export function isKotlinWhitespace(c: number): boolean {
  return (
    (c >= 0x09 && c <= 0x0d) ||
    (c >= 0x1c && c <= 0x20) ||
    c === 0xa0 ||
    c === 0x1680 ||
    (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 ||
    c === 0x2029 ||
    c === 0x202f ||
    c === 0x205f ||
    c === 0x3000
  );
}

/** Kotlin `trim()` (JS trim also strips U+0085 and U+FEFF and keeps U+001C..U+001F). */
export function kotlinTrim(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && isKotlinWhitespace(s.charCodeAt(start))) start++;
  while (end > start && isKotlinWhitespace(s.charCodeAt(end - 1))) end--;
  return s.substring(start, end);
}

export function kotlinIsBlank(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (!isKotlinWhitespace(s.charCodeAt(i))) return false;
  return true;
}

/** Kotlin `trimEnd(vararg chars)`: each code unit of `chars` is one char to strip. */
export function trimEndChars(s: string, chars: string): string {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1]!)) end--;
  return s.substring(0, end);
}

/**
 * Kotlin `lowercase()` = Java `toLowerCase(Locale.ROOT)`. JavaScript's locale-independent toLowerCase follows the same
 * Unicode SpecialCasing rules ('İ' -> "i̇", final 'Σ' -> 'ς'); parity fixtures will flag any table difference.
 */
export const kotlinLowercase = (s: string): string => s.toLowerCase();

/** Kotlin `split(regex, limit)`: empty matches split too, and leading/trailing empty strings are kept. */
export function kotlinSplit(s: string, pattern: RegExp, limit = 0): string[] {
  if (limit < 0) throw new RangeError(`Limit must be non-negative, but was ${limit}`);
  const rx = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  const matches = [...s.matchAll(rx)];
  if (limit === 1 || matches.length === 0) return [s];
  const out: string[] = [];
  let lastStart = 0;
  const lastSplit = limit - 1;
  for (const m of matches) {
    out.push(s.substring(lastStart, m.index));
    lastStart = m.index + m[0].length;
    if (lastSplit >= 0 && out.length === lastSplit) break;
  }
  out.push(s.substring(lastStart));
  return out;
}

/** Kotlin `replace(regex, replacement)` with Java replacement syntax (`$1`, `${name}`, `\$`). */
export function kotlinReplace(s: string, regex: RegExp, replacement: string): string {
  const rx = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
  return s.replace(rx, (...args: unknown[]) => {
    const groupsAt = args.length - 1;
    const hasNamed = typeof args[groupsAt] === 'object' && args[groupsAt] !== null;
    const end = hasNamed ? groupsAt - 2 : groupsAt - 1;
    const groups = args.slice(0, end) as (string | undefined)[];
    const named = (hasNamed ? args[groupsAt] : {}) as Record<string, string | undefined>;
    return javaReplacement(groups, named, replacement);
  });
}

function javaReplacement(groups: (string | undefined)[], named: Record<string, string | undefined>, rep: string): string {
  let out = '';
  let i = 0;
  const groupCount = groups.length - 1;
  while (i < rep.length) {
    const c = rep[i]!;
    if (c === '\\') {
      i++;
      if (i >= rep.length) throw new Error('character to be escaped is missing');
      out += rep[i];
      i++;
    } else if (c === '$') {
      i++;
      if (i >= rep.length) throw new Error('Illegal group reference: group index is missing');
      if (rep[i] === '{') {
        const close = rep.indexOf('}', i);
        if (close < 0) throw new Error("named capturing group is missing trailing '}'");
        const name = rep.substring(i + 1, close);
        if (!(name in named)) throw new Error(`No group with name {${name}}`);
        out += named[name] ?? '';
        i = close + 1;
      } else {
        let ref = rep.charCodeAt(i) - 0x30;
        if (ref < 0 || ref > 9) throw new Error('Illegal group reference');
        i++;
        if (ref > groupCount) throw new RangeError(`No group ${ref}`);
        while (i < rep.length) {
          const d = rep.charCodeAt(i) - 0x30;
          if (d < 0 || d > 9) break;
          const next = ref * 10 + d;
          if (next > groupCount) break;
          ref = next;
          i++;
        }
        out += groups[ref] ?? '';
      }
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Kotlin `regex.matches(input)`: the WHOLE string must match. */
export function kotlinMatches(s: string, regex: RegExp): boolean {
  const flags = regex.flags.replace(/[gy]/g, '');
  return new RegExp(`^(?:${regex.source})$`, flags).test(s);
}

/** Java/Kotlin regex pieces that JavaScript spells differently. */
export const JavaRegex = {
  /** Java `\s`: ASCII whitespace only (JS `\s` also matches U+00A0, U+2028, U+FEFF ...). */
  whitespace: '[ \\t\\n\\x0B\\f\\r]',
  nonWhitespace: '[^ \\t\\n\\x0B\\f\\r]',
  whitespaceChars: ' \\t\\n\\x0B\\f\\r',
};

// ------------------------------------------------------------------------------------------------ Char tests

const rxLetter = /^\p{L}$/u;
const rxDigit = /^\p{Nd}$/u;
const rxUpper = /^\p{Uppercase}$/u;
const rxLower = /^\p{Lowercase}$/u;
const isSurrogate = (c: number): boolean => c >= 0xd800 && c <= 0xdfff;
const charTest = (rx: RegExp, c: number): boolean => !isSurrogate(c) && rx.test(String.fromCharCode(c));

/** Kotlin Char tests on one UTF-16 code unit (a lone surrogate is none of these, as in Java). */
export const KotlinChar = {
  isLetter: (c: number): boolean => (c < 0x80 ? (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) : charTest(rxLetter, c)),
  isDigit: (c: number): boolean => (c < 0x80 ? c >= 0x30 && c <= 0x39 : charTest(rxDigit, c)),
  isLetterOrDigit: (c: number): boolean => KotlinChar.isLetter(c) || KotlinChar.isDigit(c),
  isWhitespace: isKotlinWhitespace,
  /** Java Character.isUpperCase: Lu or Other_Uppercase. */
  isUpperCase: (c: number): boolean => (c < 0x80 ? c >= 0x41 && c <= 0x5a : charTest(rxUpper, c)),
  /** Java Character.isLowerCase: Ll or Other_Lowercase. */
  isLowerCase: (c: number): boolean => (c < 0x80 ? c >= 0x61 && c <= 0x7a : charTest(rxLower, c)),
};

/** Kotlin `trimStart(vararg chars)`. */
export function trimStartChars(s: string, chars: string): string {
  let start = 0;
  while (start < s.length && chars.includes(s[start]!)) start++;
  return s.substring(start);
}

/** Kotlin `trim(vararg chars)`. */
export const trimChars = (s: string, chars: string): string => trimEndChars(trimStartChars(s, chars), chars);

/** Kotlin `substringBefore(delimiter)`: the whole string when the delimiter is missing. */
export function substringBefore(s: string, delimiter: string): string {
  const i = s.indexOf(delimiter);
  return i < 0 ? s : s.substring(0, i);
}

/** Kotlin `replaceFirstChar { it.uppercaseChar() }` (simple one-unit mapping). */
export function replaceFirstCharUppercase(s: string): string {
  if (s === '') return s;
  const up = s[0]!.toUpperCase();
  return (up.length === 1 ? up : s[0]!) + s.substring(1);
}

/** Kotlin `lines()`: splits on \r\n, \n and \r only, and keeps a trailing empty line. */
export function kotlinLines(s: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x0a) {
      out.push(s.substring(start, i));
      start = i + 1;
    } else if (c === 0x0d) {
      out.push(s.substring(start, i));
      if (i + 1 < s.length && s.charCodeAt(i + 1) === 0x0a) i++;
      start = i + 1;
    }
  }
  out.push(s.substring(start));
  return out;
}

/** Kotlin `split(" ")` on a literal delimiter (keeps empty strings, like Kotlin). */
export const kotlinSplitLiteral = (s: string, delimiter: string): string[] => s.split(delimiter);

const LEFT = '(?<=[A-Za-z0-9_]|[\\p{L}\\p{Nd}]\\p{Mn}+)';
const NOT_LEFT = '(?<![A-Za-z0-9_]|[\\p{L}\\p{Nd}]\\p{Mn}+)';
const RIGHT = '(?=[A-Za-z0-9_]|(?<=[\\p{L}\\p{Nd}]\\p{Mn}*)\\p{Mn})';
const NOT_RIGHT = '(?![A-Za-z0-9_]|(?<=[\\p{L}\\p{Nd}]\\p{Mn}*)\\p{Mn})';

/** More Java/Kotlin regex pieces (see JavaRegex above). */
export const JavaRegexExt = {
  /** Java `$` without MULTILINE: end of input, or before ONE final line terminator. */
  dollar: '(?:$|(?=[\\r\\u0085\\u2028\\u2029]$)|(?<!\\r)(?=\\n$)|(?=\\r\\n$))',
  /** Java `.` without DOTALL. */
  dot: '[^\\n\\r\\u0085\\u2028\\u2029]',
  /** Kotlin `[A-Za-z]` under IGNORE_CASE: the ASCII letters plus 'ſ', the Kelvin sign, 'İ' and 'ı'. */
  ignoreCaseLetter: '[A-Za-z\\u017F\\u212A\\u0130\\u0131]',
  /** A lower-case fragment with each letter spelled as Kotlin IGNORE_CASE matches it (use case-sensitively). */
  ignoreCase: (fragment: string): string =>
    fragment.replace(/[a-zé]/g, (c) => {
      switch (c) {
        case 'i':
          return '[iI\\u0130\\u0131]';
        case 'k':
          return '[kK\\u212A]';
        case 's':
          return '[sS\\u017F]';
        case 'é':
          return '[éÉ]';
        default:
          return `[${c}${c.toUpperCase()}]`;
      }
    }),
  /** JDK 21 `\b`; the RegExp needs the `u` flag. */
  wordBoundary: `(?:${LEFT}${NOT_RIGHT}|${NOT_LEFT}${RIGHT})`,
};

/** Kotlin Char.uppercaseChar / lowercaseChar on one UTF-16 unit (a one-to-many mapping keeps the char). */
const upperChar = (c: string): string => {
  const u = c.toUpperCase();
  return u.length === 1 ? u : c;
};
const lowerChar = (c: string): string => {
  // Java's simple mapping takes U+0130 to 'i'; JS lower-cases it to "i" + U+0307 (the one unconditional multi-char
  // lower-case mapping). Other simple-vs-full differences (Greek with a iota subscript upper-casing) are not covered.
  if (c === 'İ') return 'i';
  const l = c.toLowerCase();
  return l.length === 1 ? l : c;
};

/** Kotlin Char.lowercaseChar on one UTF-16 unit. */
export const kotlinLowercaseChar = (c: number): number => lowerChar(String.fromCharCode(c)).charCodeAt(0);

/** Kotlin `equals(other, ignoreCase = true)`: per UTF-16 char, upper-case first and then lower-case. */
export function kotlinEqualsIgnoreCase(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x === y) continue;
    const ux = upperChar(x);
    const uy = upperChar(y);
    if (ux !== uy && lowerChar(ux) !== lowerChar(uy)) return false;
  }
  return true;
}

/** Kotlin `take(n)` on a String: the first n UTF-16 units. */
export const kotlinTake = (s: string, n: number): string => s.substring(0, n);

/** Kotlin `removePrefix` / `removeSuffix`. */
export const removePrefix = (s: string, prefix: string): string => (s.startsWith(prefix) ? s.substring(prefix.length) : s);
export const removeSuffix = (s: string, suffix: string): string => (s.endsWith(suffix) ? s.substring(0, s.length - suffix.length) : s);

/** Kotlin `trimEnd()`: strips Kotlin-whitespace chars from the end. */
export function kotlinTrimEnd(s: string): string {
  let end = s.length;
  while (end > 0 && isKotlinWhitespace(s.charCodeAt(end - 1))) end--;
  return s.substring(0, end);
}

/** Kotlin `replaceFirstChar { it.lowercaseChar() }`. */
export const replaceFirstCharLowercase = (s: string): string =>
  s === '' ? s : String.fromCharCode(kotlinLowercaseChar(s.charCodeAt(0))) + s.substring(1);

/** Kotlin `contains(other, ignoreCase = true)` (per UTF-16 char, like equals(ignoreCase)). */
export function containsIgnoreCase(s: string, other: string): boolean {
  for (let i = 0; i + other.length <= s.length; i++) if (kotlinEqualsIgnoreCase(s.substring(i, i + other.length), other)) return true;
  return false;
}

/** Java `String.hashCode()` (31 * h + char, Int32), stable across runs. `javaStringHash('hello') === 99162322`. */
export function javaStringHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

/** `java.net.URLEncoder.encode(s, UTF_8)`: unreserved `[A-Za-z0-9.*_-]` kept, space to `+`, every other UTF-8 byte
 * `%XX` (upper case). A lone surrogate becomes `?`, as Java's encoder replaces it. */
export function javaUrlEncode(s: string): string {
  const safe = s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '?');
  let out = '';
  for (const b of new TextEncoder().encode(safe)) {
    const keep = (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || b === 0x2e || b === 0x2d || b === 0x2a || b === 0x5f;
    if (keep) out += String.fromCharCode(b);
    else if (b === 0x20) out += '+';
    else out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

/** Kotlin String.trimStart(): leading whitespace (Char.isWhitespace) removed. */
export function kotlinTrimStart(s: string): string {
  let i = 0;
  while (i < s.length && isKotlinWhitespace(s.charCodeAt(i))) i++;
  return s.substring(i);
}
