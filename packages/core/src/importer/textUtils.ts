// Port of coquina_flutter lib/importer/text_utils.dart (Kotlin importer/TextUtils.kt): small text helpers shared by the
// three web extractors. Pure functions, no state.
//
// Regex notes: Java `\s` is ASCII-only, so it is spelled out; IGNORE_CASE letters go through JavaRegexExt.ignoreCase
// (ASCII letters also match ſ, the Kelvin sign and İ/ı, as on the JVM); an inline `(?i)` folds ASCII only, so those
// letters are spelled `[sS]`; Java `\b` is Unicode-aware (JavaRegexExt.wordBoundary, needs the `u` flag).
import { kotlinRoundToInt, kotlinToIntOrNull } from '../kotlin/numbers';
import { JavaRegex, JavaRegexExt, KotlinChar, kotlinEqualsIgnoreCase, kotlinIsBlank, kotlinLowercase, kotlinMatches, kotlinTrim, removePrefix, trimChars } from '../kotlin/strings';
import { HttpUrl } from './httpUrl';
import { J, Jsoup } from './jsoup';

const S = JavaRegex.whitespace;
const IC = JavaRegexExt.ignoreCase;
const WB = JavaRegexExt.wordBoundary;

/** `[\s   ﻿]+`. */
const WHITESPACE = new RegExp(`[${JavaRegex.whitespaceChars}\\u00A0\\u2007\\u202F\\uFEFF]+`, 'g');

const HTML_TAGS = new Set(
  ('a abbr acronym address article aside b base big blockquote body br button center cite code col colgroup data dd del details dfn dir div dl dt em embed fieldset figcaption figure font ' +
    'footer form h1 h2 h3 h4 h5 h6 head header hr html i iframe img input ins kbd label legend li link main map mark menu meta nav nobr noscript object ol optgroup option p param picture pre q s samp script section select small ' +
    'source span strike strong style sub summary sup svg table tbody td textarea tfoot th thead time title tr track tt u ul var video wbr').split(' '),
);

/** Everything after one of these is swallowed unless it is closed. */
const SWALLOWING = new Set(['script', 'style', 'title', 'textarea', 'noscript', 'iframe', 'select', 'svg']);
const BARE_ATTRIBUTES = new Set(['hidden', 'disabled', 'checked', 'selected', 'readonly', 'nowrap', 'noshade', 'compact', 'itemscope', 'async', 'defer', 'controls', 'open', 'reversed']);

function nameEnd(s: string, from: number): number {
  let i = from;
  while (i < s.length && i - from < 40) {
    const c = s.charCodeAt(i);
    if (!(KotlinChar.isLetterOrDigit(c) || c === 0x2d || c === 0x3a)) break;
    i++;
  }
  return i;
}

function afterSpace(s: string, from: number): number {
  let i = from;
  while (i < s.length && KotlinChar.isWhitespace(s.charCodeAt(i))) i++;
  return i;
}

const charAt = (s: string, i: number): number | null => (i >= 0 && i < s.length ? s.charCodeAt(i) : null);
const regionIgnoreCase = (s: string, start: number, prefix: string): boolean =>
  start + prefix.length <= s.length && kotlinEqualsIgnoreCase(s.substring(start, start + prefix.length), prefix);

/** s with each `<` that starts no tag escaped, or null when there is no tag: `1 egg <large or x-large>` is words. */
function markup(s: string): string | null {
  const lastEnd = s.lastIndexOf('>');
  const start = s.indexOf('<');
  if (start < 0 || start > lastEnd) return null;
  const lastComment = s.lastIndexOf('-->');
  const closed = new Set<string>();
  for (let at = s.indexOf('</'); at >= 0; at = s.indexOf('</', at + 2)) closed.add(kotlinLowercase(s.substring(at + 2, nameEnd(s, at + 2))));
  const isTag = (i: number): boolean => {
    if (i + 2 >= s.length || i > lastEnd) return false;
    switch (s.charCodeAt(i + 1)) {
      case 0x21: // '!'
        return s.startsWith('<!--', i) ? i + 3 < lastComment : regionIgnoreCase(s, i, '<!doctype') || s.startsWith('<![CDATA[', i);
      case 0x2f: {
        // '/'
        const e = nameEnd(s, i + 2);
        return e > i + 2 && charAt(s, afterSpace(s, e)) === 0x3e;
      }
    }
    const c1 = s.charCodeAt(i + 1);
    if (!((c1 >= 0x61 && c1 <= 0x7a) || (c1 >= 0x41 && c1 <= 0x5a))) return false;
    const e = nameEnd(s, i + 1);
    const name = kotlinLowercase(s.substring(i + 1, e));
    if (!closed.has(name) && (SWALLOWING.has(name) || (!HTML_TAGS.has(name) && !name.includes(':')))) return false;
    const j = afterSpace(s, e);
    const cj = charAt(s, j);
    if (cj === null) return false;
    if (cj === 0x3e) return true;
    if (cj === 0x2f) return charAt(s, afterSpace(s, j + 1)) === 0x3e;
    if (j === e) return false;
    let k = j;
    while (k < s.length && k - j < 60) {
      const c = s.charCodeAt(k);
      if (!(KotlinChar.isLetterOrDigit(c) || '-_:.@'.includes(s[k]!))) break;
      k++;
    }
    if (k === j) return false;
    return charAt(s, afterSpace(s, k)) === 0x3d || BARE_ATTRIBUTES.has(kotlinLowercase(s.substring(j, k)));
  };
  let out = '';
  let any = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c !== 0x3c) out += s[i];
    else if (isTag(i)) {
      out += '<';
      any = true;
    } else out += '&lt;';
  }
  return any ? out : null;
}

const LINE_BREAKS = new RegExp(`<br${S}{0,9}/?>|</p${S}{0,9}>|</li${S}{0,9}>|</h[1-6]${S}{0,9}>|</div${S}{0,9}>`, 'gi');

// "10 - 12 minutes" is an amount, so a hyphen only counts after the word "step".
const LEADING_NUMBER = new RegExp(`^(?:(?:${IC('step')}${S}*)?\\d{1,2}${S}*[.):]|${IC('step')}${S}*\\d{1,2}${S}*-)${S}+`);
const INLINE_NUMBERED = new RegExp(`(?:^|${S})(\\d{1,2})[.)]${S}+(?=${JavaRegex.nonWhitespace})`, 'g');

const DEC = '(\\d+(?:\\.\\d+)?)';
const ISO_DURATION = new RegExp(
  `^${IC('p')}(?:${DEC}${IC('y')})?(?:${DEC}${IC('m')})?(?:${DEC}${IC('w')})?(?:${DEC}${IC('d')})?(?:${IC('t')}(?:${DEC}${IC('h')})?(?:${DEC}${IC('m')})?(?:${DEC}${IC('s')})?)?$`,
);
const HUMAN_HOURS = new RegExp(`${DEC}${S}*(?:${IC('h|hr|hrs|hour|hours')})${WB}`, 'u');
const HUMAN_MINUTES = new RegExp(`${DEC}${S}*(?:${IC('m|min|mins|minute|minutes')})${WB}`, 'u');

const GLYPHS = '½⅓⅔¼¾⅛⅜⅝⅞';
const FRACTION = new RegExp(`\\d${S}?[/⁄]${S}?\\d|[${GLYPHS}]`);
const PLAIN_NUMBER = /\d{1,7}(?:\.\d{1,6})?/;
const GLYPH_VALUES = [1 / 2.0, 1 / 3.0, 2 / 3.0, 1 / 4.0, 3 / 4.0, 1 / 8.0, 3 / 8.0, 5 / 8.0, 7 / 8.0];
const NUMBER = `(\\d{1,4}(?:\\.\\d{1,3})?|\\d{1,2} \\d{1,2}/\\d{1,2}|\\d{1,2}/\\d{1,2}|\\d{0,2} ?[${GLYPHS}])`;
const HOURS_RX = new RegExp(`${NUMBER} ?(?:hours?|hrs?|h)\\.?(?:,? ?(?:and |& ?)?${NUMBER} ?(minutes?|mins?|m)?\\.?)?`);
const MINUTES_RX = new RegExp(`${NUMBER} ?(?:minutes?|mins?|m)\\.?`);

/** Kotlin `regex.matchEntire(input)`. */
const matchEntire = (rx: RegExp, s: string): RegExpExecArray | null => new RegExp(`^(?:${rx.source})$`, rx.flags.replace(/[gy]/g, '')).exec(s);

/** Kotlin `String.toDoubleOrNull()` for the digit strings these patterns capture. */
function toDoubleOrNull(s: string | null | undefined): number | null {
  if (s === null || s === undefined || s === '') return null;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  return Number(s);
}

function numberOf(s: string): number | null {
  const glyph = s === '' ? -1 : GLYPHS.indexOf(s[s.length - 1]!);
  if (glyph >= 0) {
    const whole = kotlinTrim(s.substring(0, s.length - 1));
    const v = toDoubleOrNull(whole === '' ? '0' : whole);
    if (v === null) return null;
    return v + GLYPH_VALUES[glyph]!;
  }
  if (!s.includes('/')) return toDoubleOrNull(s);
  const bottom = Number(s.substring(s.indexOf('/') + 1));
  if (!(bottom > 0)) return null;
  const top = s.substring(0, s.indexOf('/')).split(' ');
  return top.length === 2 ? Number(top[0]) + Number(top[1]) / bottom : Number(top[0]) / bottom;
}

function whole(v: number | null): number | null {
  if (v === null || !(v < 1e8)) return null;
  const r = kotlinRoundToInt(v);
  return r > 0 ? r : null;
}

/** An inline `(?i)` (no UNICODE_CASE) folds ASCII letters only. */
const ci = (text: string): string => text.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);

const SERVING_WORDS = new RegExp(`${WB}(${ci('serves|serving|servings|people|persons|portions?|guests')})${WB}`, 'u');
const MAKES_PREFIX = new RegExp(`^(${ci('makes|yields?|yield:|makes:')})${S}*:?${S}*`);
const SERVES_BEFORE = new RegExp(
  `${WB}(?:${ci('serves|servings?|feeds|portions?')})${WB}[:${JavaRegex.whitespaceChars}]{0,4}(?:${ci('about |approx\\.? |up to ')})?(\\d{1,3})(?!\\d|/|\\.\\d)`,
  'u',
);
const SERVES_AFTER = new RegExp(
  `(?<![\\d./])(\\d{1,3})(?: ?(?:-|–|${ci('to|or')}) ?\\d{1,3})? ?(?:(?:${ci('large|small|generous|hearty|big|main|side|adult')}) )?(?:${ci('servings?|people|persons?|portions?|guests')})${WB}`,
  'u',
);
const WHOLE_NUMBER = /\d+(?:\.0+)?/;
const SMALL_WORDS = new Set(['and', 'or', 'of', 'with', 'the', 'a', 'an', 'in', 'on', 'for', 'to']);
const JUNK_TAGS = new Set(['recipe', 'recipes', 'easy recipe', 'main', 'uncategorized', 'uncategorised', 'other', 'food', 'none']);

/** Kotlin TextUtils.Yield. */
export interface TextYield {
  readonly servings: number | null;
  readonly yieldText: string | null;
}

/** Java `Character.toTitleCase(char)`. */
function titlecaseChar(c: number): string {
  switch (c) {
    case 0x01c4:
    case 0x01c5:
    case 0x01c6:
      return 'ǅ';
    case 0x01c7:
    case 0x01c8:
    case 0x01c9:
      return 'ǈ';
    case 0x01ca:
    case 0x01cb:
    case 0x01cc:
      return 'ǋ';
    case 0x01f1:
    case 0x01f2:
    case 0x01f3:
      return 'ǲ';
  }
  // Georgian Mkhedruli has an upper case (Mtavruli) but titlecases to itself.
  if ((c >= 0x10d0 && c <= 0x10fa) || (c >= 0x10fd && c <= 0x10ff)) return String.fromCharCode(c);
  const u = String.fromCharCode(c).toUpperCase();
  return u.length === 1 ? u : String.fromCharCode(c);
}

export const TextUtils = {
  /** Decode entities, strip tags, collapse whitespace. */
  clean(raw: string | null | undefined): string {
    if (raw === null || raw === undefined || kotlinIsBlank(raw)) return '';
    let s = raw;
    // Entities can be double-encoded ("&amp;frac12;"): decode until stable (at most twice).
    for (let k = 0; k < 2; k++) if (s.includes('&')) s = Jsoup.unescapeEntities(s, false);
    const m = markup(s);
    if (m !== null) s = J.text(Jsoup.parse(m));
    return kotlinTrim(s.replace(WHITESPACE, ' '));
  },

  /** Turn block-level HTML into newlines, then clean each line. Used for free-text instruction blobs. */
  linesOf(raw: string | null | undefined): string[] {
    if (raw === null || raw === undefined || kotlinIsBlank(raw)) return [];
    let s = raw;
    for (let k = 0; k < 2; k++) if (s.includes('&')) s = Jsoup.unescapeEntities(s, false);
    if (s.includes('<')) s = s.replace(LINE_BREAKS, '\n');
    return s.split(/[\n\r]/).map((line) => TextUtils.clean(line)).filter((c) => c !== '');
  },

  /** Split one instruction string into steps: on newlines, else on "1. ... 2. ..." numbering. */
  splitInstructions(raw: string | null | undefined): string[] {
    const lines = TextUtils.linesOf(raw);
    const pieces = lines.length === 1 ? splitNumbered(lines[0]!) : lines;
    return pieces.map((p) => TextUtils.stripStepNumber(p)).filter((t) => t !== '');
  },

  stripStepNumber: (s: string): string => kotlinTrim(kotlinTrim(s).replace(new RegExp(LEADING_NUMBER.source, 'g'), '')),

  /** ISO-8601 duration (PT1H15M, PT90M, P0DT1H30M, PT0.5H), a bare number of minutes, or "1 hr 15 mins". */
  minutes(raw: string | null | undefined): number | null {
    if (raw === null || raw === undefined || raw.length > 200) return null; // no duration is that long
    const s = kotlinTrim(raw).replace(/ /g, '');
    if (s === '') return null;
    if (kotlinMatches(s, ISO_DURATION)) return TextUtils.exactMinutes(s);
    const exact = TextUtils.exactMinutes(raw);
    if (exact !== null) return exact;
    const text = kotlinTrim(raw);
    // Half of "1/2 hour" would be read as 2 hours.
    if (FRACTION.test(text)) return null;
    const h = toDoubleOrNull(HUMAN_HOURS.exec(text)?.[1]) ?? 0.0;
    const mm = toDoubleOrNull(HUMAN_MINUTES.exec(text)?.[1]) ?? 0.0;
    const r = kotlinRoundToInt(h * 60 + mm);
    return r > 0 ? r : null;
  },

  /** Minutes when ALL of raw is one time; null for a range, days, "overnight" or any other words. */
  exactMinutes(raw: string | null | undefined): number | null {
    if (raw === null || raw === undefined || raw.length > 100) return null;
    const t = kotlinLowercase(kotlinTrim(raw.replace(WHITESPACE, ' '))).replace(/⁄/g, '/');
    if (kotlinMatches(t, PLAIN_NUMBER)) return whole(toDoubleOrNull(t));
    const iso = matchEntire(ISO_DURATION, t.replace(/ /g, ''));
    if (iso !== null) {
      const g = (i: number): number => toDoubleOrNull(iso[i]) ?? 0.0;
      return whole(g(3) * 7 * 1440 + g(4) * 1440 + g(5) * 60 + g(6) + g(7) / 60.0);
    }
    const mins = matchEntire(MINUTES_RX, t);
    if (mins !== null) return whole(numberOf(mins[1]!));
    const m = matchEntire(HOURS_RX, t);
    if (m === null) return null;
    const hours = numberOf(m[1]!);
    if (hours === null) return null;
    const rest = m[2] ?? '';
    if (rest === '') return whole(hours * 60);
    const extra = numberOf(rest);
    if (extra === null) return null;
    // "1 hr 30": without a word it must look like minutes.
    if ((m[3] ?? '') === '' && (extra >= 60 || [...rest].some((ch) => !KotlinChar.isDigit(ch.charCodeAt(0))))) return null;
    return whole(hours * 60 + extra);
  },

  /** The number that stands with the serving word: 8 in "Makes 2 loaves (serves 8)". */
  servingsIn(s: string): number | null {
    const m = SERVES_AFTER.exec(s) ?? SERVES_BEFORE.exec(s);
    const n = m === null ? null : kotlinToIntOrNull(m[1]!);
    return n !== null && n >= 1 && n <= 999 ? n : null;
  },

  /** "4", "4 servings", "Serves 6", "4-6 servings" -> servings; "Makes 24 cookies" / "24 cookies" -> yieldText. */
  yieldOf(raw: string | null | undefined): TextYield {
    const s = TextUtils.clean(raw);
    if (s === '') return { servings: null, yieldText: null };
    const first = /\d+/.exec(s)?.[0] ?? null;
    const parsed = first === null ? null : kotlinToIntOrNull(first);
    const n = parsed !== null && parsed >= 1 && parsed <= 999 ? parsed : null;
    if (kotlinMatches(s, WHOLE_NUMBER)) return { servings: n, yieldText: null };
    if (SERVING_WORDS.test(s)) return { servings: TextUtils.servingsIn(s) ?? n, yieldText: null };
    if (n === null) return { servings: null, yieldText: s.length <= 60 ? s : null };
    // A bare range ("4-6", "4 to 6") is servings, as "4-6 servings" is; without this the recipe could not be scaled.
    if (/^\d{1,3}\s*(?:-|–|to|or)\s*\d{1,3}$/i.test(s)) return { servings: n, yieldText: null };
    const rest = s.replace(MAKES_PREFIX, '');
    // A number followed by a noun ("24 cookies", "1 loaf"): it is a yield, not servings.
    return { servings: null, yieldText: `Makes ${rest}` };
  },

  titleCase(s: string): string {
    const words = s.split(' ').filter((w) => w !== '');
    return words
      .map((w, i) => {
        if (w.length >= 2 && w.length <= 4 && [...w].every((ch) => ch.length === 1 && KotlinChar.isUpperCase(ch.charCodeAt(0)))) return w; // BBQ, USA
        if (i > 0 && SMALL_WORDS.has(kotlinLowercase(w))) return kotlinLowercase(w);
        return TextUtils.replaceFirstCharTitlecase(kotlinLowercase(w));
      })
      .join(' ');
  },

  /** Kotlin `replaceFirstChar { it.titlecase() }` (Char.titlecase: 'ǆ' -> 'ǅ', 'ß' -> "Ss"). */
  replaceFirstCharTitlecase(s: string): string {
    if (s === '') return s;
    const c = s.charCodeAt(0);
    const upper = String.fromCharCode(c).toUpperCase();
    const first = upper.length > 1 ? (c === 0x149 ? upper : upper[0] + kotlinLowercase(upper.substring(1))) : titlecaseChar(c);
    return first + s.substring(1);
  },

  /** Up to 3 tidy tags: deduped, title case, no URLs, no long phrases, no junk words. */
  tags(raw: readonly string[], title: string): string[] {
    const seen = new Map<string, string>();
    const titleLower = kotlinLowercase(title);
    for (const piece of raw.flatMap((it) => it.split(/[,;|]/))) {
      const t = trimChars(TextUtils.clean(piece), '# .');
      const lower = kotlinLowercase(t);
      if (t.length < 2 || t.length > 24) continue;
      if (t.split(' ').length > 3) continue;
      if (JUNK_TAGS.has(lower) || lower === titleLower) continue;
      if (lower.includes('http') || lower.includes('www.') || lower.includes('/')) continue;
      if (![...t].some((ch) => KotlinChar.isLetter(ch.charCodeAt(0)))) continue;
      if (lower.endsWith(' recipe') || lower.endsWith(' recipes')) continue;
      if (!seen.has(lower)) seen.set(lower, TextUtils.titleCase(t));
      if (seen.size === 3) break;
    }
    return [...seen.values()];
  },

  /** Resolve url against base; keeps absolute http(s) URLs as is; null for data: and junk. */
  resolveUrl(url: string | null | undefined, base: string): string | null {
    const trimmed = url === null || url === undefined ? null : kotlinTrim(url);
    if (trimmed === null || trimmed === '') return null;
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('data:') || lower.startsWith('javascript:')) return null;
    const abs = HttpUrl.parse(trimmed);
    if (abs !== null) return abs.toString();
    return HttpUrl.parse(base)?.resolve(trimmed)?.toString() ?? null;
  },

  hostName(pageUrl: string): string | null {
    const host = HttpUrl.parse(pageUrl)?.host;
    if (host === undefined) return null;
    const h = removePrefix(host, 'www.');
    return h === '' ? null : h;
  },
};

function splitNumbered(line: string): string[] {
  const matches = [...line.matchAll(INLINE_NUMBERED)];
  // Only treat as numbered when it reads 1, 2, 3 ... in order and starts at the front.
  if (matches.length < 2) return [line];
  const numbers = matches.map((m) => parseInt(m[1]!, 10));
  for (let i = 0; i < numbers.length; i++) if (numbers[i] !== i + 1) return [line];
  if (!kotlinIsBlank(line.substring(0, matches[0]!.index!))) return [line];
  const out: string[] = [];
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i]!.index! + matches[i]![0].length;
    const end = i + 1 < matches.length ? matches[i + 1]!.index! : line.length;
    out.push(kotlinTrim(line.substring(start, end)));
  }
  return out;
}
