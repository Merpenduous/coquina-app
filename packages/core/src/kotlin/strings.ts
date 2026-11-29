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
