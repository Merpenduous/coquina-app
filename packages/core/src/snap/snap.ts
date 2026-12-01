// Port of coquina_flutter lib/domain/snap/snap.dart (Todd's change 1.0.10: "Snap a picture of handwritten" and "... of
// cookbook"). The pure part: deciding whether the text the phone read is clean enough to structure here (no advanced
// feature used), and turning the scan answer (the server's "scan" kind) into a draft. Amounts are never invented:
// unclear lines keep their [?] and are named in the recipe's notes for the cook to check.
//
// Dart's RegExp is JavaScript's, so the patterns carry over unchanged; Dart's trim also drops U+0085, so dartTrim.
import { CourseLogic, type Course } from '../model/models';
import { PasteSplitter, TimerDetector, type RecipeDraft } from '../parse/parsing';

export type SnapMode = 'handwritten' | 'cookbook';

export const SnapModes = {
  values: ['handwritten', 'cookbook'] as const,
  label: (m: SnapMode): string => (m === 'handwritten' ? 'Handwritten card' : 'Cookbook page'),
  wire: (m: SnapMode): string => m,
  fromWire: (w: string | null | undefined): SnapMode => (w === 'handwritten' ? 'handwritten' : 'cookbook'),
};

/** A draft from a scan, with what the cook should check. */
export interface SnapResult {
  readonly draft: RecipeDraft;
  /** Notes for the recipe (the card's own notes, then "Check: ..."). */
  readonly notes: string;
  /** Lines marked as hard to read. */
  readonly unsure: number;
  /** Structured on the phone (no advanced feature used). */
  readonly local: boolean;
  /** Who the page credits ("Recipe by: ..."), or null. */
  readonly sourceName: string | null;
  /** Tags printed on the page: the cookbook chapter and diet marks (V = Vegetarian). */
  readonly tags: readonly string[];
  /** Courses the chapter names (Appetizers -> Snacks). */
  readonly courses: readonly Course[];
}

export const snapResult = (
  draft: RecipeDraft,
  o: { notes?: string; unsure?: number; local?: boolean; sourceName?: string | null; tags?: readonly string[]; courses?: readonly Course[] } = {},
): SnapResult => ({
  draft,
  notes: o.notes ?? '',
  unsure: o.unsure ?? 0,
  local: o.local ?? false,
  sourceName: o.sourceName ?? null,
  tags: o.tags ?? [],
  courses: o.courses ?? [],
});

/** Dart's FormatException: the scan answer is not a draft. */
export class SnapFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormatException';
  }
}

/** The share of a line's characters that are letters or digits. */
function wordy(line: string): number {
  const t = line.replace(/\s/g, '');
  if (t.length === 0) return 1;
  return (t.match(/[A-Za-z0-9]/g)?.length ?? 0) / t.length;
}

function servingsOf(s: string): number | null {
  const m =
    /^\s*(\d{1,3})\s*$/.exec(s) ??
    /(?:serves|servings?)\D{0,3}(\d{1,3})/i.exec(s) ??
    // "Makes 4 servings", "Feeds 4 people", and a bare "Makes 4" (a cookbook's servings line). "Makes 12 cookies"
    // stays a yield.
    /(\d{1,3})\s*(?:servings?|people|persons|portions?)\b/i.exec(s) ??
    /^\s*(?:makes|yields?)\s*:?\s*(\d{1,3})\s*$/i.exec(s);
  return m === null ? null : parseInt(m[1]!, 10);
}

/** "1 hour", "15 minutes", "1 hr 15 min" (or a bare number of minutes) as minutes; null when it isn't a time. */
function minutesOf(s: string): number | null {
  const t = dartTrim(s);
  if (t === '') return null;
  const secs = TimerDetector.parseDurationSeconds(t) ?? (/^\d{1,4}$/.test(t) ? parseInt(t, 10) * 60 : null);
  return secs === null || secs <= 0 ? null : Math.round(secs / 60);
}

/** Dart String.trim: JavaScript's whitespace plus U+0085 (NEL). */
const dartTrim = (s: string): string => s.replace(/^[\s\u0085]+|[\s\u0085]+$/g, '');

// ------------------------------------------------------------------------------------------- cookbook page hints
// A photo of a printed page reads as its blocks in order: the title, a credit line, the times and servings (often
// side by side, so on one line, or labels in one block and values in the next), the headnote, ingredients and
// directions (often with no headings), the chapter name and page number in the footer, diet marks as lone letters,
// and scraps of the facing page. These tidy that into what PasteSplitter reads, and pull out what it can't hold.

/** Diet marks a cookbook prints as an icon or a short code, spelled as DietTags.builtIn spells them. */
const DIET_CODES: ReadonlyMap<string, string> = new Map([
  ['v', 'Vegetarian'], ['veg', 'Vegetarian'], ['vegetarian', 'Vegetarian'],
  ['vg', 'Vegan'], ['ve', 'Vegan'], ['vegan', 'Vegan'],
  ['gf', 'Gluten-free'], ['gluten-free', 'Gluten-free'], ['gluten free', 'Gluten-free'],
  ['df', 'Dairy-free'], ['dairy-free', 'Dairy-free'], ['dairy free', 'Dairy-free'],
]);

/** Words a cookbook chapter name is made of; a line made only of these (and "and", "&", commas) is the chapter. */
const SECTION_WORDS = new Set([
  'appetizer', 'appetizers', 'starters', 'snack', 'snacks', 'side', 'sides', 'side dishes', 'dishes', 'dish', 'soups',
  'soup', 'salads', 'salad', 'stews', 'breads', 'bread', 'desserts', 'dessert', 'sweets', 'treats', 'main', 'mains',
  'entrees', 'entrées', 'breakfast', 'brunch', 'lunch', 'dinner', 'dinners', 'suppers', 'beverages', 'drinks',
  'cookies', 'cakes', 'pies', 'bars', 'candy', 'sauces', 'dressings', 'condiments', 'vegetables', 'veggies', 'casseroles',
  'meats', 'poultry', 'seafood', 'pasta', 'grains', 'baking', 'baked', 'goods', 'holiday', 'favorites', 'miscellaneous',
  'and', '&', 'more', 'other',
]);
const NOT_A_SECTION_ALONE = new Set(['and', '&', 'more', 'other', 'dishes', 'dish', 'main', 'goods', 'baked', 'holiday', 'favorites']);

/** The course a chapter name points to. */
function courseOfSection(words: readonly string[]): Course[] {
  const out: Course[] = [];
  const has = (...w: string[]): boolean => w.some((x) => words.includes(x));
  if (has('breakfast', 'brunch')) out.push('BREAKFAST');
  if (has('lunch')) out.push('LUNCH');
  if (has('dinner', 'dinners', 'suppers', 'entrees', 'entrées', 'mains') || (has('main') && has('dishes', 'dish'))) out.push('DINNER');
  if (has('appetizer', 'appetizers', 'starters', 'snack', 'snacks')) out.push('SNACKS');
  return out;
}

/** A diet-mark line ("V", "(GF)", "V GF") as its tags, or null. */
function dietMarks(line: string): string[] | null {
  const tokens = line.toLowerCase().replace(/[()[\]•·|,]/g, ' ').trim().split(/\s+/).filter((t) => t !== '');
  if (tokens.length === 0 || tokens.length > 4) return null;
  const whole = DIET_CODES.get(tokens.join(' '));
  if (whole !== undefined) return [whole];
  const tags = tokens.map((t) => DIET_CODES.get(t));
  return tags.every((t) => t !== undefined) ? (tags as string[]) : null;
}

/** A chapter-name line (a page number either side is fine) as its words, or null. */
function sectionWords(line: string): string[] | null {
  if (line.endsWith(':') || line.length > 48) return null;
  const t = line.replace(/^\s*(?:page\s*)?\d{1,3}\s*[|•·-]?\s*|\s*[|•·-]?\s*(?:page\s*)?\d{1,3}\s*$/gi, '').toLowerCase();
  const words = t.replace(/,/g, ' ').trim().split(/\s+/).filter((w) => w !== '');
  if (words.length === 0 || !words.every((w) => SECTION_WORDS.has(w))) return null;
  if (words.every((w) => NOT_A_SECTION_ALONE.has(w))) return null;
  return words;
}

/** The chapter name as tags: "Appetizers, Snacks, and Sides" -> Appetizers, Snacks, Sides. */
function sectionTags(line: string): string[] {
  const t = line.replace(/^\s*(?:page\s*)?\d{1,3}\s*[|•·-]?\s*|\s*[|•·-]?\s*(?:page\s*)?\d{1,3}\s*$/gi, '');
  return t
    .split(/,|&|\band\b/i)
    .map((p) => p.trim())
    .filter((p) => p !== '' && !NOT_A_SECTION_ALONE.has(p.toLowerCase()))
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase());
}

const SMALL_TITLE_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with', 'de', 'la', 'con']);

/** A title printed in capitals, as a title: "ELOTE (MEXICAN CORN ON THE COB)" -> "Elote (Mexican Corn on the Cob)". */
function titleCaseIfShouting(title: string): string {
  const letters = title.match(/\p{L}/gu) ?? [];
  if (letters.length < 4 || letters.some((c) => c !== c.toUpperCase())) return title;
  return title
    .toLowerCase()
    .split(' ')
    .map((w, i) => {
      const bare = w.replace(/^[^\p{L}]+/u, '');
      if (i > 0 && SMALL_TITLE_WORDS.has(bare)) return w;
      return w.replace(/\p{L}/u, (c) => c.toUpperCase());
    })
    .join(' ');
}

/** Where a header fact starts: "Prep time:", "Cook time 15", "Makes 4", "Serves: 6". */
const FACT =
  '(?:(?:prep(?:aration)?(?:\\s+time)?|cook(?:ing)?\\s+time|bake\\s+time|baking\\s+time|total\\s+time)\\s*:' +
  '|(?:prep(?:aration)?|cook(?:ing)?|bake|baking|total)\\s+time\\s+\\d|(?:makes|serves|servings|yields?)\\s*:?\\s*\\d)';
const FACT_HEAD = new RegExp(`^${FACT}`, 'i');
const FACT_SPLIT = new RegExp(`[\\s|•·]+(?=${FACT})`, 'gi');
/** A label with its value in the next block: "Prep time", "COOK TIME:", "Servings". */
const FACT_LABEL = /^(?:prep(?:aration)?|cook(?:ing)?|bake|baking|total)(?:\s+time)?\s*:?$|^(?:serves|servings|makes|yields?)\s*:?$/i;
/** "Recipe by: Sara Lundberg", "Submitted by ...", "From the kitchen of ...", "By ...". */
const CREDIT = /^(?:recipe\s+(?:by|from|courtesy\s+of)|submitted\s+by|contributed\s+by|courtesy\s+of|from\s+the\s+kitchen\s+of|by)\s*[:\-–]?\s*(.{2,80})$/i;
const ING_HEADING = /^(?:ingredients|ingredient list|you will need|you'll need|what you'll need|what you need)\s*:?$/i;
const STEP_HEADING = /^(?:directions|instructions|method|steps|preparation|how to make it|how to make)\s*:?$/i;
const QUANTITY_START = /^(?:\d|[½⅓⅔¼¾⅛⅜⅝⅞])/;
const NUMBERED = /^(?:step\s*\d+|\d+\s*[.)](?!\d))/i;
const isFact = (l: string): boolean => FACT_HEAD.test(l);

interface CookbookPage {
  readonly lines: string[];
  readonly sourceName: string | null;
  readonly tags: string[];
  readonly courses: Course[];
}

/** A cookbook page's lines tidied for PasteSplitter, plus the credit, tags and courses it carried. */
function cookbookPage(input: readonly string[]): CookbookPage {
  // 1. Side-by-side facts read as one line: "Prep time: 1 hour Cook time: 15 minutes Makes 4 servings".
  let lines: string[] = [];
  for (const l of input) {
    if (isFact(l)) lines.push(...l.split(FACT_SPLIT).map((p) => p.replace(/^[\s|•·]+|[\s|•·]+$/g, '')).filter((p) => p !== ''));
    else lines.push(l);
  }
  // 2. Labels in one block, values in the next: "Prep time / Cook time / Makes" then "1 hour / 15 minutes / 4 servings".
  const paired: string[] = [];
  for (let i = 0; i < lines.length; ) {
    let k = 0;
    while (i + k < lines.length && FACT_LABEL.test(lines[i + k]!)) k++;
    const values = lines.slice(i + k, i + 2 * k);
    if (k > 0 && values.length === k && values.every((v) => /^\d/.test(v))) {
      for (let j = 0; j < k; j++) paired.push(`${lines[i + j]!.replace(/\s*:$/, '')}: ${values[j]!}`);
      i += 2 * k;
    } else {
      paired.push(lines[i]!);
      i++;
    }
  }
  lines = paired;
  // 2b. A photo taken in a shop also reads the book covers behind the page and the facing page's edge, often ahead of
  // the title. The title sits just above the credit line or the times: the nearest line there with two or more words
  // (a lone "RVINGS" is the facing page's "SERVINGS" cut off). Anything before the title goes, and between it and the
  // credit only diet marks stay.
  const tags: string[] = [];
  const anchor = lines.findIndex((l, i) => i > 0 && (CREDIT.test(l) || isFact(l) || FACT_LABEL.test(l)));
  if (anchor > 0) {
    const candidates = [...lines.keys()].slice(0, anchor).filter((i) => dietMarks(lines[i]!) === null && sectionWords(lines[i]!) === null);
    const titleAt = [...candidates].reverse().find((i) => lines[i]!.trim().split(/\s+/).length >= 2 && wordy(lines[i]!) >= 0.6) ?? candidates[candidates.length - 1];
    if (titleAt !== undefined) {
      for (const l of lines.slice(titleAt + 1, anchor)) tags.push(...(dietMarks(l) ?? []));
      lines = [titleCaseIfShouting(lines[titleAt]!), ...lines.slice(anchor)];
    }
  }
  // 3. The credit, diet marks, chapter name, page numbers and scraps come out.
  let sourceName: string | null = null;
  const courses: Course[] = [];
  const kept: string[] = [];
  let ingredientsStarted = false;
  for (const l of lines) {
    if (ING_HEADING.test(l) || (kept.length > 0 && QUANTITY_START.test(l) && !isFact(l))) ingredientsStarted = true;
    const credit = ingredientsStarted || sourceName !== null ? null : CREDIT.exec(l);
    if (credit !== null && kept.length > 0) {
      sourceName = dartTrim(credit[1]!.replace(/\s*[|•·]\s*/g, ', '));
      continue;
    }
    const diet = dietMarks(l);
    if (diet !== null) {
      tags.push(...diet);
      continue;
    }
    const section = sectionWords(l);
    if (section !== null) {
      tags.push(...sectionTags(l));
      courses.push(...courseOfSection(section));
      continue;
    }
    if (/^(?:page\s*)?\d{1,3}$/i.test(l)) continue; // a page number
    if ((l.match(/\p{L}/gu)?.length ?? 0) < 3 && !QUANTITY_START.test(l)) continue; // a scrap of the facing page
    // The facing page's cut-off line ends ("rnt", "bite", "oker,"): one lowercase word is never a step, and a
    // cookbook ingredient has an amount or a capital.
    if (kept.length > 0 && /^\p{Ll}[\p{L}'’-]*[,.;:]?$/u.test(l)) continue;
    kept.push(l);
  }
  // 4. No headings on the page: put them where the ingredients and directions start, so the headnote stays the
  // description instead of becoming a step.
  if (!kept.some((l) => ING_HEADING.test(l))) {
    const at = kept.findIndex((l, i) => i > 0 && QUANTITY_START.test(l) && !NUMBERED.test(l) && !isFact(l));
    if (at > 0) kept.splice(at, 0, 'Ingredients');
  }
  if (!kept.some((l) => STEP_HEADING.test(l))) {
    const from = kept.findIndex((l) => ING_HEADING.test(l));
    if (from >= 0) {
      let at = kept.findIndex((l, i) => i > from && NUMBERED.test(l));
      if (at < 0) at = kept.findIndex((l, i) => i > from + 1 && !QUANTITY_START.test(l) && /^\p{Lu}/u.test(l) && (l.length > 50 || /[.!]$/.test(l)));
      if (at > 0) kept.splice(at, 0, 'Directions');
    }
  }
  // 5. Numbered directions wrap onto lines that start with a capital or a number ("Brush this mixture...",
  // "10 minutes each side. Enjoy!"), which would read as steps of their own: they join the step above.
  const stepsAt = kept.findIndex((l) => STEP_HEADING.test(l));
  if (stepsAt >= 0 && kept.slice(stepsAt + 1).some((l) => NUMBERED.test(l))) {
    const out = kept.slice(0, stepsAt + 1);
    let inStep = false;
    for (const l of kept.slice(stepsAt + 1)) {
      if (NUMBERED.test(l)) inStep = true;
      else if (inStep && sectionWords(l) === null) {
        out[out.length - 1] = `${out[out.length - 1]!} ${l}`;
        continue;
      }
      out.push(l);
    }
    kept.splice(0, kept.length, ...out);
  }
  const uniq = [...new Map(tags.map((t) => [t.toLowerCase(), t])).values()].slice(0, 4);
  return { lines: kept, sourceName, tags: uniq, courses: CourseLogic.normalize(courses) };
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const SnapText = {
  /** The text the phone read, structured here when it is clean: a title, at least two ingredients and a step, and
   * hardly any garbled lines. Null = messy: let advanced features structure it. */
  local(text: string): SnapResult | null {
    const lines = text.split('\n').map((l) => dartTrim(l)).filter((l) => l.length > 0);
    if (lines.length < 4) return null;
    const garbled = lines.filter((l) => l.length > 3 && wordy(l) < 0.6).length;
    if (garbled / lines.length > 0.15) return null;
    const page = cookbookPage(lines);
    let d: RecipeDraft;
    try {
      d = PasteSplitter.split(page.lines.join('\n'));
    } catch {
      return null;
    }
    if (dartTrim(d.title).length === 0 || d.ingredients.length < 2 || d.steps.length === 0) return null;
    d = { ...d, title: titleCaseIfShouting(d.title) };
    // "Makes 4 servings" is the servings, not a yield.
    if (d.servings === null && d.yieldText !== null) {
      const n = servingsOf(d.yieldText);
      if (n !== null) d = { ...d, servings: n, yieldText: null };
    }
    return snapResult(d, { local: true, sourceName: page.sourceName, tags: page.tags, courses: page.courses });
  },

  /** The scan payload: mode, the phone's text, and (base64 JPEG) photos. */
  payload: (mode: SnapMode, text: string, imagesBase64: readonly string[]): string =>
    JSON.stringify({
      mode,
      text: text.length > 8000 ? text.substring(0, 8000) : text,
      images: imagesBase64.map((b) => ({ mediaType: 'image/jpeg', data: b })),
    }),

  /** The server's scan answer as a draft. Throws SnapFormatError when it isn't one (or isn't JSON at all). */
  fromAnswer(answerJson: string): SnapResult {
    let j: unknown;
    try {
      j = JSON.parse(answerJson);
    } catch (e) {
      throw new SnapFormatError(String(e));
    }
    if (!isMap(j)) throw new SnapFormatError('not an object');
    const lines = (v: unknown): [string, boolean][] =>
      Array.isArray(v)
        ? v
            .filter((e): e is Record<string, unknown> => isMap(e) && typeof e['text'] === 'string' && dartTrim(e['text'] as string).length > 0)
            .map((e) => [dartTrim(e['text'] as string), e['unsure'] === true])
        : [];
    const str = (v: unknown): string => dartTrim(typeof v === 'string' ? v : '');
    const ing = lines(j['ingredients']);
    const steps = lines(j['steps']);
    const title = str(j['title']);
    const servings = str(j['servings']);
    const cardNotes = str(j['notes']);
    const unclear = Array.isArray(j['unclear'])
      ? (j['unclear'] as unknown[]).filter((u): u is string => typeof u === 'string' && dartTrim(u).length > 0).map((u) => dartTrim(u))
      : [];
    const mark = ([text, unsure]: [string, boolean]): string => (unsure && !text.includes('[?]') ? `${text} [?]` : text);
    const unsure = ing.filter((l) => l[1]).length + steps.filter((l) => l[1]).length;
    const n = servingsOf(servings);
    const check = [...unclear, ...(unsure > 0 ? [`${unsure === 1 ? 'the line' : `the ${unsure} lines`} marked [?]`] : [])];
    const notes = [...(cardNotes.length > 0 ? [cardNotes] : []), ...(check.length > 0 ? [`Check: ${check.join('; ')}.`] : [])].join('\n\n');
    // The page's own header facts (fields a server before 2026-12 doesn't send come back empty).
    const tagLines = Array.isArray(j['tags']) ? (j['tags'] as unknown[]).filter((t): t is string => typeof t === 'string').map((t) => dartTrim(t)) : [];
    const tags: string[] = [];
    const courses: Course[] = [];
    for (const t of tagLines) {
      if (t === '' || t.length > 40) continue;
      const diet = dietMarks(t);
      const words = sectionWords(t);
      if (diet !== null) tags.push(...diet);
      else if (words !== null) {
        tags.push(...sectionTags(t));
        courses.push(...courseOfSection(words));
      } else tags.push(t);
    }
    const source = str(j['source']).replace(/^(?:recipe\s+)?by\s*:?\s*/i, '');
    return snapResult(
      {
        title: title.length === 0 ? 'Scanned recipe' : titleCaseIfShouting(title),
        description: str(j['description']),
        servings: n,
        yieldText: n === null && servings.length > 0 ? servings : null,
        prepMinutes: minutesOf(str(j['prepTime'])),
        cookMinutes: minutesOf(str(j['cookTime'])),
        totalMinutes: minutesOf(str(j['totalTime'])),
        ingredients: ing.map(mark),
        steps: steps.map(mark),
      },
      {
        notes,
        unsure,
        sourceName: source === '' ? null : source.substring(0, 120),
        tags: [...new Map(tags.map((t) => [t.toLowerCase(), t])).values()].slice(0, 4),
        courses: CourseLogic.normalize(courses),
      },
    );
  },
};
