// Port of coquina_flutter lib/domain/tidy/organize.dart (Kotlin Organize.kt): the AiAnswer result type, the JSON
// reading every AI answer goes through, and "Organize recipes" (the `organize` AI kind: 20 recipes per request, its
// payload, guard and how a suggestion is applied).
//
// JSON, as in the Dart port: Kotlin reads an answer with `Json.parseToJsonElement(text)` inside runCatching and looks
// only at strings and at `booleanOrNull` of "stub". Text that JSON.parse reads (strict JSON, which is all the server
// sends) is taken from JSON.parse, up to kotlinx's nesting limit of 400; anything else goes through KotlinxTreeReader,
// a copy of kotlinx's non-lenient JsonTreeReader (unquoted literals, raw control characters inside strings).
import { kotlinJsonEncode } from '../kotlin/json';
import { JavaRegex, kotlinEqualsIgnoreCase, kotlinLowercase, kotlinTake, kotlinTrim, trimStartChars } from '../kotlin/strings';
import { COURSE_LABELS, COURSES, CourseLogic, copyRecipe, type Course, type Recipe } from '../model/models';
import { FoodClaims } from './recipeTextGuard';

// ------------------------------------------------------------------------------------------------ AiAnswer

/** Kotlin `sealed interface AiAnswer<out T>`. Nothing is written for anything but Ok. */
export type AiAnswer<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'stub' }
  | { readonly kind: 'refused'; readonly reason: string };

export const AiAnswers = {
  ok: <T>(value: T): AiAnswer<T> => ({ kind: 'ok', value }),
  stub: { kind: 'stub' } as AiAnswer<never>,
  refused: (reason: string): AiAnswer<never> => ({ kind: 'refused', reason }),
};

/** Kotlin toString: `Ok(value=...)`, `Stub`, `Refused(reason=...)`. */
export function aiAnswerToString<T>(a: AiAnswer<T>, show: (v: T) => string): string {
  switch (a.kind) {
    case 'ok':
      return `Ok(value=${show(a.value)})`;
    case 'stub':
      return 'Stub';
    case 'refused':
      return `Refused(reason=${a.reason})`;
  }
}

// ------------------------------------------------------------------------------------------------ AI JSON

/** A JSON number, boolean or other unquoted literal, kept as its text (kotlinx JsonLiteral with isString false). */
export class JsonLiteral {
  constructor(readonly content: string) {}
}

/** A parsed answer: string, JsonLiteral, null, array or JsonObject. */
export type JsonObject = Map<string, unknown>;

class TooDeep extends Error {}
class JsonDecodingError extends Error {}

/** kotlinx 1.13's default maxNestingDepth: objects and arrays together, the outermost counting as 1. */
const MAX_NESTING_DEPTH = 400;

function fromParsed(v: unknown, depth: number): unknown {
  if (v === null || typeof v === 'string') return v;
  if (typeof v === 'boolean' || typeof v === 'number') return new JsonLiteral(String(v));
  if (depth > MAX_NESTING_DEPTH) throw new TooDeep();
  if (Array.isArray(v)) return v.map((x) => fromParsed(x, depth + 1));
  const m: JsonObject = new Map();
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) m.set(k, fromParsed(x, depth + 1));
  return m;
}

/** kotlinx-serialization-json's JsonTreeReader over a StringJsonLexer, non-lenient, for texts JSON.parse refuses. */
class KotlinxTreeReader {
  private pos = 0;
  private depth = 0;
  constructor(private readonly s: string) {}

  private static readonly OTHER = 0;
  private static readonly STRING = 1;
  private static readonly STRING_ESC = 2;
  private static readonly WHITESPACE = 3;
  private static readonly COMMA = 4;
  private static readonly COLON = 5;
  private static readonly BEGIN_OBJ = 6;
  private static readonly END_OBJ = 7;
  private static readonly BEGIN_LIST = 8;
  private static readonly END_LIST = 9;
  private static readonly EOF = 10;
  private static readonly INVALID = 127;

  /** kotlinx charToTokenClass: 0x00..0x20 are invalid except the four JSON spaces; '~' and above are ordinary. */
  private static classOf(c: number): number {
    const R = KotlinxTreeReader;
    if (c >= 0x7e) return R.OTHER;
    switch (c) {
      case 0x09: case 0x0a: case 0x0d: case 0x20: return R.WHITESPACE;
      case 0x2c: return R.COMMA;
      case 0x3a: return R.COLON;
      case 0x7b: return R.BEGIN_OBJ;
      case 0x7d: return R.END_OBJ;
      case 0x5b: return R.BEGIN_LIST;
      case 0x5d: return R.END_LIST;
      case 0x22: return R.STRING;
      case 0x5c: return R.STRING_ESC;
    }
    return c < 0x20 ? R.INVALID : R.OTHER;
  }

  private static isSpace = (c: number): boolean => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;

  private fail(message: string): never {
    throw new JsonDecodingError(`${message} at ${this.pos}`);
  }

  private enter(): void {
    if (++this.depth > MAX_NESTING_DEPTH) this.fail('Json input is too nested');
  }

  readDocument(): unknown {
    const result = this.read();
    if (this.consumeNextToken() !== KotlinxTreeReader.EOF) this.fail('Expected EOF after parsing');
    return result;
  }

  private peekNextToken(): number {
    while (this.pos < this.s.length && KotlinxTreeReader.isSpace(this.s.charCodeAt(this.pos))) this.pos++;
    return this.pos < this.s.length ? KotlinxTreeReader.classOf(this.s.charCodeAt(this.pos)) : KotlinxTreeReader.EOF;
  }

  private consumeNextToken(): number {
    while (this.pos < this.s.length) {
      const tc = KotlinxTreeReader.classOf(this.s.charCodeAt(this.pos++));
      if (tc !== KotlinxTreeReader.WHITESPACE) return tc;
    }
    this.pos = this.s.length;
    return KotlinxTreeReader.EOF;
  }

  private consumeExpected(expected: number): void {
    if (this.consumeNextToken() !== expected) this.fail('Unexpected JSON token');
  }

  private canConsumeValue(): boolean {
    while (this.pos < this.s.length) {
      const c = this.s.charCodeAt(this.pos);
      if (KotlinxTreeReader.isSpace(c)) {
        this.pos++;
        continue;
      }
      return !(c === 0x7d || c === 0x5d || c === 0x3a || c === 0x2c);
    }
    return false;
  }

  private read(): unknown {
    const R = KotlinxTreeReader;
    switch (this.peekNextToken()) {
      case R.STRING: return this.consumeString();
      case R.OTHER: {
        const text = this.consumeStringLenient();
        return text === 'null' ? null : new JsonLiteral(text);
      }
      case R.BEGIN_OBJ: return this.readObject();
      case R.BEGIN_LIST: return this.readArray();
      default: return this.fail('Cannot read Json element because of unexpected token');
    }
  }

  private readObject(): JsonObject {
    const R = KotlinxTreeReader;
    this.enter();
    let lastToken = this.consumeNextToken();
    if (this.peekNextToken() === R.COMMA) this.fail('Unexpected leading comma');
    const result: JsonObject = new Map();
    while (this.canConsumeValue()) {
      const key = this.consumeString();
      this.consumeExpected(R.COLON);
      result.set(key, this.read());
      lastToken = this.consumeNextToken();
      if (lastToken === R.COMMA) continue;
      if (lastToken === R.END_OBJ) break;
      this.fail('Expected end of the object or comma');
    }
    if (lastToken === R.BEGIN_OBJ) this.consumeExpected(R.END_OBJ);
    else if (lastToken === R.COMMA) this.fail('Trailing comma before the end of JSON object');
    this.depth--;
    return result;
  }

  private readArray(): unknown[] {
    const R = KotlinxTreeReader;
    this.enter();
    let lastToken = this.consumeNextToken();
    if (this.peekNextToken() === R.COMMA) this.fail('Unexpected leading comma');
    const result: unknown[] = [];
    while (this.canConsumeValue()) {
      result.push(this.read());
      lastToken = this.consumeNextToken();
      if (lastToken === R.COMMA) continue;
      if (lastToken !== R.END_LIST) this.fail('Expected end of the array or comma');
      break;
    }
    if (lastToken === R.BEGIN_LIST) this.consumeExpected(R.END_LIST);
    else if (lastToken === R.COMMA) this.fail('Trailing comma before the end of JSON array');
    this.depth--;
    return result;
  }

  /** kotlinx consumeString (non-lenient): raw control characters are kept; escapes are JSON's. */
  private consumeString(): string {
    const s = this.s;
    this.consumeExpected(KotlinxTreeReader.STRING);
    let out = '';
    let last = this.pos;
    for (;;) {
      if (this.pos >= s.length) this.fail('Unexpected EOF');
      const c = s.charCodeAt(this.pos);
      if (c === 0x22) break;
      if (c !== 0x5c) {
        this.pos++;
        continue;
      }
      out += s.substring(last, this.pos);
      this.pos++;
      if (this.pos >= s.length) this.fail('Expected escape sequence to continue, got EOF');
      const e = s.charCodeAt(this.pos++);
      if (e === 0x75) {
        // kotlinx needs a char after the four hex digits.
        if (this.pos + 4 >= s.length) this.fail('Unexpected EOF during unicode escape');
        let code = 0;
        for (let i = 0; i < 4; i++) code = (code << 4) + this.hex(s.charCodeAt(this.pos + i));
        out += String.fromCharCode(code);
        this.pos += 4;
      } else {
        const ch =
          e === 0x62 ? 0x08 : e === 0x74 ? 0x09 : e === 0x6e ? 0x0a : e === 0x66 ? 0x0c : e === 0x72 ? 0x0d
            : e === 0x2f || e === 0x22 || e === 0x5c ? e : null;
        if (ch === null) this.fail('Invalid escaped char');
        out += String.fromCharCode(ch);
      }
      last = this.pos;
    }
    out += s.substring(last, this.pos);
    this.pos++;
    return out;
  }

  private hex(c: number): number {
    if (c >= 0x30 && c <= 0x39) return c - 0x30;
    if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
    if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
    return this.fail('Invalid toHexChar char');
  }

  /** kotlinx consumeStringLenient: a quoted string, or a run of ordinary chars. */
  private consumeStringLenient(): string {
    const R = KotlinxTreeReader;
    while (this.pos < this.s.length && R.isSpace(this.s.charCodeAt(this.pos))) this.pos++;
    if (this.pos >= this.s.length) this.fail('EOF');
    const token = R.classOf(this.s.charCodeAt(this.pos));
    if (token === R.STRING) return this.consumeString();
    if (token !== R.OTHER) this.fail('Expected beginning of the string');
    const start = this.pos;
    while (this.pos < this.s.length && R.classOf(this.s.charCodeAt(this.pos)) === R.OTHER) this.pos++;
    return this.s.substring(start, this.pos);
  }
}

/** Kotlin's internal JSON helpers for AI answers. */
export const AiJson = {
  maxNestingDepth: MAX_NESTING_DEPTH,

  /** Kotlin `runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull()`. */
  parseObject(text: string): JsonObject | null {
    let tree: unknown;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      try {
        tree = new KotlinxTreeReader(text).readDocument();
      } catch {
        return null;
      }
      return tree instanceof Map ? tree : null;
    }
    try {
      tree = fromParsed(parsed, 1);
    } catch (e) {
      if (e instanceof TooDeep) return null;
      throw e;
    }
    return tree instanceof Map ? tree : null;
  },

  /** The string at key, or null when it is missing or not a JSON string. */
  text(o: JsonObject, key: string): string | null {
    const v = o.get(key);
    return typeof v === 'string' ? v : null;
  },

  /** The array of strings at key, or null when it is missing, not an array, or holds anything but strings. */
  texts(o: JsonObject, key: string): string[] | null {
    const arr = o.get(key);
    if (!Array.isArray(arr)) return null;
    for (const it of arr) if (typeof it !== 'string') return null;
    return [...(arr as string[])];
  },

  /** "stub" is true (kotlinx booleanOrNull: any case, quoted or not). */
  isStub(o: JsonObject): boolean {
    const v = o.get('stub');
    const content = typeof v === 'string' ? v : v instanceof JsonLiteral ? v.content : null;
    return content !== null && kotlinEqualsIgnoreCase(content, 'true');
  },
};

// ------------------------------------------------------------------------------------------------ Organize

/** What the AI suggests for one recipe. cuisine is blank when unclear; the app files it as a tag. unsent = the
 * recipe's own tags that were not sent whole (too many or too long): "replace" never drops those. */
export interface OrganizeSuggestion {
  readonly recipeId: string;
  readonly courses: readonly Course[];
  readonly tags: readonly string[];
  readonly cuisine: string;
  readonly unsent: readonly string[];
}

export const organizeSuggestion = (
  recipeId: string,
  courses: readonly Course[],
  tags: readonly string[],
  cuisine: string,
  unsent: readonly string[] = [],
): OrganizeSuggestion => ({ recipeId, courses, tags, cuisine, unsent });

const ktStrings = (xs: readonly string[]): string => `[${xs.join(', ')}]`;

export const organizeSuggestionToString = (s: OrganizeSuggestion): string =>
  `OrganizeSuggestion(recipeId=${s.recipeId}, courses=${ktStrings(s.courses)}, tags=${ktStrings(s.tags)}, ` +
  `cuisine=${s.cuisine}, unsent=${ktStrings(s.unsent)})`;

export const allTagsOf = (s: OrganizeSuggestion): string[] => OrganizeLogic.mergeTags([], [...s.tags, s.cuisine]);

const BATCH = 20;
const TITLE_MAX = 90;
const TAG_MAX = 40;
const SPACES = new RegExp(`${JavaRegex.whitespace}+`, 'g');

function build(recipes: readonly Recipe[], perRecipe: number, tagCount: number): string {
  return kotlinJsonEncode({
    courses: COURSES.map((c) => COURSE_LABELS[c]),
    recipes: recipes.map((r, i) => ({
      id: `${i + 1}`,
      title: kotlinTake(r.title, TITLE_MAX),
      ingredients: r.ingredients.map((it) => kotlinTake(kotlinTrim(it.name), TAG_MAX)).filter((it) => it !== '').slice(0, perRecipe),
      steps: r.steps.length,
      tags: r.tags.slice(0, tagCount).map((it) => kotlinTake(it, TAG_MAX)),
      courses: r.courses.map((c) => COURSE_LABELS[c]),
      cuisine: '',
    })),
  });
}

/** The payload and how many tags of each recipe it carries. */
function fit(recipes: readonly Recipe[]): [string, number] {
  if (recipes.length === 0 || recipes.length > BATCH) throw new Error('Failed requirement.');
  for (const perRecipe of [15, 10, 6, 3]) {
    const tagCount = perRecipe >= 6 ? 12 : 3;
    const text = build(recipes, perRecipe, tagCount);
    if (text.length <= OrganizeLogic.maxPayloadChars) return [text, tagCount];
  }
  return [build(recipes, 0, 0), 0];
}

function cleanTag(tag: string): string | null {
  const t = kotlinTrim(trimStartChars(kotlinTrim(tag.replace(SPACES, ' ')), '#'));
  return t !== '' && t.length <= TAG_MAX ? t : null;
}

/** "Organize recipes": the `organize` AI kind (20 recipes per request, 3 actions each: ActionCosts.perGroup), its payload,
 *  guard and how a suggestion is applied. */
export const OrganizeLogic = {
  batch: BATCH,
  /** AI_LIMITS.maxPayloadChars on the server is 20,000; stay under it. */
  maxPayloadChars: 19000,

  /** No course or no tags yet. */
  needsOrganizing: (r: Recipe): boolean => r.courses.length === 0 || r.tags.length === 0,

  /** Requests (groups of up to 20) for [recipes] recipes; times ActionCosts.perGroup is the price. Kotlin Int
   *  arithmetic (wraps at 32 bits, `/` truncates). */
  usesFor: (recipes: number): number => (recipes <= 0 ? 0 : Math.trunc(((recipes + BATCH - 1) | 0) / BATCH)),

  /** Ids on the wire are "1".."20"; parse maps them back by position. Throws unless recipes holds 1 to 20. */
  payload: (recipes: readonly Recipe[]): string => fit(recipes)[0],

  /** One suggestion per recipe, in its order. Unknown, repeated or missing ids and unknown courses refuse the lot. */
  parse(recipes: readonly Recipe[], text: string): AiAnswer<OrganizeSuggestion[]> {
    const o = AiJson.parseObject(text);
    if (o === null) return AiAnswers.refused('unreadable');
    if (AiJson.isStub(o)) return AiAnswers.stub;
    const arr = o.get('recipes');
    if (!Array.isArray(arr)) return AiAnswers.refused('unreadable');
    const byId = new Map<string, Recipe>(recipes.map((r, i) => [`${i + 1}`, r]));
    const tagsSent = fit(recipes)[1];
    const found = new Map<string, OrganizeSuggestion>();
    for (const el of arr) {
      if (!(el instanceof Map)) return AiAnswers.refused('unreadable');
      const e = el as JsonObject;
      const id = AiJson.text(e, 'id');
      if (id === null) return AiAnswers.refused('no id');
      const r = byId.get(id);
      if (r === undefined) return AiAnswers.refused('unknown id');
      if (found.has(id)) return AiAnswers.refused('repeated id');
      const courses = AiJson.texts(e, 'courses');
      if (courses === null) return AiAnswers.refused('unreadable');
      const mapped: Course[] = [];
      for (const label of courses) {
        const c = COURSES.find((it) => COURSE_LABELS[it] === label);
        if (c === undefined) return AiAnswers.refused('unknown course');
        mapped.push(c);
      }
      const tags = AiJson.texts(e, 'tags');
      if (tags === null) return AiAnswers.refused('unreadable');
      const cuisine = AiJson.text(e, 'cuisine') ?? '';
      const stated = [r.title, ...r.tags, ...r.ingredients.map((it) => `${it.raw} . ${it.name}`)].join(' . ');
      if (FoodClaims.adds(stated, [...tags, cuisine].join(' . '))) return AiAnswers.refused('diet or allergy word');
      found.set(
        id,
        organizeSuggestion(
          r.id,
          CourseLogic.normalize(mapped),
          tags.flatMap((t) => {
            const c = cleanTag(t);
            return c === null ? [] : [c];
          }),
          cleanTag(cuisine) ?? '',
          r.tags.filter((t, i) => i >= tagsSent || t.length > TAG_MAX),
        ),
      );
    }
    if (found.size !== recipes.length) return AiAnswers.refused('left a recipe out');
    return AiAnswers.ok([...byId.keys()].map((id) => found.get(id)!));
  },

  /** add joined onto have: case-insensitive, the existing spelling wins, and a course name is never made a tag. */
  mergeTags(have: readonly string[], add: readonly string[]): string[] {
    const seen = new Set(have.map((it) => kotlinLowercase(kotlinTrim(it))));
    const extra: string[] = [];
    for (const raw of add) {
      const t = kotlinTrim(raw);
      if (t === '') continue;
      if (COURSES.some((c) => kotlinEqualsIgnoreCase(COURSE_LABELS[c], t) || kotlinEqualsIgnoreCase(c, t))) continue;
      const key = kotlinLowercase(t);
      if (seen.has(key)) continue;
      seen.add(key);
      extra.push(t);
    }
    return [...have, ...extra];
  },

  /** The recipe with the suggestion applied. Normally only adds. replace swaps the courses and tags for the
   * suggested ones, but an empty suggestion never wipes what is there. */
  apply(r: Recipe, s: OrganizeSuggestion, replace: boolean): Recipe {
    if (!replace) {
      return copyRecipe(r, { courses: CourseLogic.normalize([...r.courses, ...s.courses]), tags: OrganizeLogic.mergeTags(r.tags, allTagsOf(s)) });
    }
    const tags = allTagsOf(s);
    return copyRecipe(r, {
      courses: s.courses.length === 0 ? r.courses : s.courses,
      tags: tags.length === 0 ? r.tags : OrganizeLogic.mergeTags(tags, s.unsent),
    });
  },
};
