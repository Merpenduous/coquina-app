// Port of coquina_flutter lib/importer/file/text_formats.dart (Kotlin TextFormats.kt): Meal-Master, MasterCook MXP and
// plain text.
import { KotlinChar, containsIgnoreCase, kotlinIsBlank, kotlinLowercase, kotlinTrim, kotlinTrimEnd, kotlinTrimStart, trimChars, trimEndChars, trimStartChars } from '../../kotlin/strings';
import type { ImportedRecipe, ImportFormat } from './importModel';
import { ImportRefused, ItemRejected } from './importSafety';
import { useStream } from './javaIo';
import { RecipeBuilder, type Ctx, type Sink } from './recipeBuilder';
import { BoundedLines, Txt, type TextSource } from './safeText';
import { XmlFormats } from './xmlFormats';

export interface TextFormatsFound {
  readonly mealMaster: boolean;
  readonly mxp: boolean;
  readonly headerless: boolean;
}

interface MmRow {
  readonly qty: string;
  readonly unit: string;
  readonly text: string;
  readonly more: boolean;
}
interface MxpRow {
  readonly head: string;
  text: string;
}

const allDigits = (s: string): boolean => {
  for (let i = 0; i < s.length; i++) if (!KotlinChar.isDigit(s.charCodeAt(i))) return false;
  return true;
};
const allOf = (s: string, test: (c: number) => boolean): boolean => {
  for (let i = 0; i < s.length; i++) if (!test(s.charCodeAt(i))) return false;
  return true;
};
const startsWithIgnoreCase = (s: string, prefix: string): boolean => s.length >= prefix.length && s.substring(0, prefix.length).toLowerCase() === prefix.toLowerCase();

/** Kotlin indexOf(other, ignoreCase = true): char by char, as regionMatches compares. */
function indexOfIgnoreCase(s: string, other: string): number {
  const eq = (a: number, b: number): boolean => {
    if (a === b) return true;
    const ua = String.fromCharCode(a).toUpperCase();
    const ub = String.fromCharCode(b).toUpperCase();
    const ca = ua.length === 1 ? ua.charCodeAt(0) : a;
    const cb = ub.length === 1 ? ub.charCodeAt(0) : b;
    if (ca === cb) return true;
    const la = String.fromCharCode(ca).toLowerCase();
    const lb = String.fromCharCode(cb).toLowerCase();
    return la.length === 1 && lb.length === 1 && la === lb;
  };
  for (let i = 0; i + other.length <= s.length; i++) {
    let ok = true;
    for (let k = 0; k < other.length && ok; k++) ok = eq(s.charCodeAt(i + k), other.charCodeAt(k));
    if (ok) return i;
  }
  return -1;
}

const squeeze = (s: string): string =>
  kotlinTrim(s)
    .substring(0, 200)
    .split(/[ \t]/)
    .filter((it) => it !== '')
    .join(' ');

const label = (line: string, name: string): string | null => {
  const t = kotlinTrimStart(line);
  return startsWithIgnoreCase(t, `${name}:`) ? kotlinTrim(t.substring(name.length + 1)) : null;
};

const mmServings = (line: string): string | null => {
  const v = label(line, 'Yield') ?? label(line, 'Servings') ?? label(line, 'Serves');
  if (v !== null) return v;
  const t = kotlinTrim(line);
  return t !== '' && t.length <= 4 && allDigits(t) ? t : null;
};

const isMmTrailer = (line: string): boolean => {
  const t = kotlinTrim(line);
  return t === 'MMMMM' || (t.startsWith('-----') && allOf(t, (c) => c === 0x2d || c === 0x20));
};

const MAX_RECORD = 500000;

/** Upper and lower case differ: T is a tablespoon, t a teaspoon. Words, so the app can scale them. */
const MM_UNITS: Readonly<Record<string, string>> = {
  t: 'tsp', ts: 'tsp', T: 'tbsp', tb: 'tbsp', c: 'cup', oz: 'oz', lb: 'lb', fl: 'fl oz',
  pt: 'pint', qt: 'quart', ga: 'gallon', pn: 'pinch', ds: 'dash', dr: 'drop', pk: 'package',
  cn: 'can', cl: 'clove', sl: 'slice', bn: 'bunch', ct: 'carton', ea: '', x: '', sm: 'small',
  md: 'medium', lg: 'large', g: 'g', kg: 'kg', ml: 'ml', l: 'l', cb: 'cb', cg: 'cg', dl: 'dl',
  mg: 'mg', cc: 'cc', 'cl.': 'cl',
};
const hasUnit = (u: string): boolean => Object.prototype.hasOwnProperty.call(MM_UNITS, u);

/** Columns 1-7 a number, 9-10 a unit code, 12 on the words. */
function mmRow(line: string): MmRow | null {
  const s = kotlinTrimEnd(line);
  if (s.length < 12) return null;
  const qty = s.substring(0, 7);
  if (!allOf(qty, (c) => KotlinChar.isDigit(c) || c === 0x20 || c === 0x2e || c === 0x2f || c === 0x2d) || kotlinTrim(qty).startsWith('-')) return null;
  if (s[7] !== ' ' || s[10] !== ' ') return null;
  const unit = kotlinTrim(s.substring(8, 10));
  if (unit !== '' && !hasUnit(unit)) return null;
  if (s[11] === ' ') return null;
  const text = kotlinTrim(s.substring(11));
  const more = text.startsWith('-') && kotlinIsBlank(qty);
  return text === '' ? null : { qty: kotlinTrim(qty), unit, text: more ? kotlinTrim(trimStartChars(text, '-')) : text, more };
}

function mmHeading(line: string): string | null {
  const t = kotlinTrim(line);
  if (!(t.startsWith('-----') || t.startsWith('MMMMM')) || t.length < 20) return null;
  const inner = trimChars(t.startsWith('MMMMM') ? t.substring(5) : t, '- ');
  return inner !== '' && inner.length < 60 ? inner : null;
}

function startsNumbered(t: string): boolean {
  let n = 0;
  while (n < t.length && KotlinChar.isDigit(t.charCodeAt(n))) n++;
  return n >= 1 && n <= 2 && t.length > n + 1 && (t[n] === '.' || t[n] === ')') && t[n + 1] === ' ';
}

const isRuler = (line: string): boolean =>
  line.startsWith('---') && (line.match(/-/g)?.length ?? 0) > 20 && allOf(line, (c) => c === 0x2d || c === 0x20) && line.includes('  ');

const isEndMark = (line: string): boolean => {
  const t = kotlinTrim(line);
  return t.startsWith('- - - -') && allOf(t, (c) => c === 0x2d || c === 0x20);
};

const splitWide = (s: string): string[] =>
  s
    .replaceAll('\t', '  ')
    .split('  ')
    .map((it) => kotlinTrim(it))
    .filter((it) => it !== '');

/** "Serving Size  : 6    Preparation Time :0:30" -> the text after name's colon, up to the next wide gap. */
function mxpField(line: string, name: string): string | null {
  const at = indexOfIgnoreCase(line, name);
  if (at < 0) return null;
  const rest = kotlinTrimStart(line.substring(at + name.length));
  if (!rest.startsWith(':')) return null;
  return splitWide(rest.substring(1))[0] ?? '';
}

const QUOTED = ['Source', 'Description', 'Yield', 'Cuisine', 'S(Internet Address)', 'S(Internet address)', 'T(Cook Time)', 'Copyright', 'Start to Finish Time'];
const TRAILERS = ['Per serving', 'NOTES', 'Serving Ideas', 'Suggested Wine', 'Nutr. Assoc', 'Food Exchanges', 'Exchanges'];
const startsTrailer = (l: string): boolean => TRAILERS.some((it) => startsWithIgnoreCase(l, it));

function mxpFact(b: RecipeBuilder, name: string, value: string): void {
  const v = kotlinTrim(trimChars(kotlinTrim(value), '"'));
  switch (kotlinLowercase(name)) {
    case 'source':
      b.source(v);
      break;
    case 'description':
      b.descriptionOf(v);
      break;
    case 'yield':
      b.yields(v);
      break;
    case 'cuisine':
      b.tag(v);
      break;
    case 's(internet address)':
      b.sourceUrl(v);
      break;
    case 't(cook time)':
      b.time('cook', v);
      break;
    case 'start to finish time':
      b.time('total', v);
      break;
    default:
      b.fact(name, v);
  }
}

const INGREDIENT_HEADS = new Set(['ingredients', 'ingredient list', 'you will need', "you'll need", 'what you need']);
const STEP_HEADS = new Set(['directions', 'instructions', 'method', 'steps', 'preparation', 'procedure']);
const NOTE_HEADS = new Set(['notes', 'note', 'tips', "cook's notes"]);
const key = (line: string): string => kotlinLowercase(kotlinTrim(trimEndChars(trimChars(kotlinTrim(line), '#*_ '), ':')));
const isSeparator = (line: string): boolean => {
  const t = kotlinTrim(line);
  return t.length >= 5 && '=-*_~#'.includes(t[0]!) && allOf(t, (c) => c === t.charCodeAt(0));
};

function plainFact(b: RecipeBuilder, line: string): boolean {
  const at = line.indexOf(':');
  if (at < 2 || at > 20) {
    if (line.length < 60 && startsWithIgnoreCase(kotlinTrim(line), 'serves ')) {
      b.servings(line);
      return true;
    }
    return false;
  }
  const v = kotlinTrim(line.substring(at + 1));
  if (v === '') return false;
  switch (kotlinLowercase(kotlinTrim(line.substring(0, at)))) {
    case 'serves':
    case 'servings':
    case 'serving size':
      b.servings(v);
      break;
    case 'yield':
    case 'yields':
    case 'makes':
      b.yields(v);
      break;
    case 'prep':
    case 'prep time':
    case 'preparation time':
      b.time('prep', v);
      break;
    case 'cook':
    case 'cook time':
    case 'cooking time':
      b.time('cook', v);
      break;
    case 'total':
    case 'total time':
      b.time('total', v);
      break;
    case 'source':
    case 'from':
      b.source(v);
      break;
    case 'url':
    case 'link':
      b.sourceUrl(v);
      break;
    case 'tags':
    case 'categories':
    case 'category':
    case 'course':
    case 'cuisine':
      b.tagList(v);
      break;
    case 'rating':
      b.rating(v);
      break;
    default:
      return false;
  }
  return true;
}

export const TextFormats = {
  isMxpHeader: (line: string): boolean => line.length < 400 && containsIgnoreCase(squeeze(line), '* Exported from MasterCook'),
  isMasterCookMac: (line: string): boolean => startsWithIgnoreCase(squeeze(line), '{ Exported from MasterCook Mac'),
  isMmHeader(line: string): boolean {
    const t = kotlinTrimStart(line);
    return line.length < 400 && (t.startsWith('-----') || t.startsWith('MMMMM')) && (containsIgnoreCase(t, 'meal-master') || containsIgnoreCase(t, 'mealmaster'));
  },

  /** Looks through the whole text: collections start with anything. */
  scan(src: TextSource, ctx: Ctx): TextFormatsFound {
    return useStream(src.reader(), (r) => {
      const lines = new BoundedLines(r, 1000);
      let mm = false;
      let mxp = false;
      let headerless = false;
      let sinceHeader = Number.MAX_SAFE_INTEGER;
      let sinceTitle = Number.MAX_SAFE_INTEGER;
      let two = '';
      let one = '';
      let firstLines = 0;
      for (;;) {
        ctx.budget.check();
        const l = lines.next();
        if (l === null) break;
        if (TextFormats.isMmHeader(l)) sinceHeader = 0;
        else if (sinceHeader < 11) sinceHeader++;
        // Prose can quote a header and have a title; the next lines of a recipe say more.
        if (sinceHeader >= 1 && sinceHeader <= 10 && label(l, 'Title') !== null) sinceTitle = 0;
        else if (sinceTitle < 11) sinceTitle++;
        if (sinceTitle >= 1 && sinceTitle <= 10 && ['Categories', 'Yield', 'Servings', 'Serves'].some((it) => label(l, it) !== null)) mm = true;
        if (TextFormats.isMxpHeader(l)) mxp = true;
        if (!kotlinIsBlank(l)) {
          firstLines++;
          if (firstLines <= 20 && label(two, 'Title') !== null && label(one, 'Categories') !== null && mmServings(l) !== null) headerless = true;
          two = one;
          one = l;
        }
      }
      return { mealMaster: mm, mxp, headerless: headerless && !mm };
    });
  },

  /** One file may hold records of both programs (collected archives do): each goes to its own reader. */
  records(src: TextSource, sink: Sink, headerless: boolean): Set<ImportFormat> {
    const seen = new Set<ImportFormat>();
    useStream(src.reader(), (r) => {
      const lines = new BoundedLines(r, sink.ctx.limits.maxLineChars);
      let mode: ImportFormat | null = null;
      const rec: string[] = [];
      let chars = 0;
      let titled = false;
      const flush = (): void => {
        const m = mode;
        if (m !== null && rec.some((it) => !kotlinIsBlank(it))) {
          const lab = sink.nextLabel();
          const copy = [...rec];
          sink.guard(
            () => {
              for (const it of copy) if (!kotlinIsBlank(it)) return label(it, 'Title') ?? it;
              return lab;
            },
            () => {
              const before = sink.recipes.length;
              if (chars > MAX_RECORD) throw new ItemRejected('It is too big.');
              sink.add(m === 'MEAL_MASTER' ? TextFormats.mealMaster(copy, sink.ctx, lab) : TextFormats.mxp(copy, sink.ctx, lab));
              if (sink.recipes.length > before) seen.add(m);
            },
          );
        }
        rec.length = 0;
        chars = 0;
        titled = false;
      };
      for (;;) {
        sink.ctx.budget.check();
        const l = lines.next();
        if (l === null) break;
        if (TextFormats.isMmHeader(l)) {
          flush();
          mode = 'MEAL_MASTER';
        } else if (TextFormats.isMxpHeader(l)) {
          flush();
          mode = 'MASTERCOOK_MXP';
        } else if (headerless && mode !== 'MASTERCOOK_MXP' && label(l, 'Title') !== null) {
          flush();
          mode = 'MEAL_MASTER';
          titled = true;
          rec.push(l);
        } else if (mode === 'MEAL_MASTER' && isMmTrailer(l) && titled) {
          flush();
          mode = null;
        } else if (mode !== null) {
          titled = titled || label(l, 'Title') !== null;
          chars += l.length + 1;
          if (chars <= MAX_RECORD) rec.push(l);
        }
      }
      flush();
      if (lines.cut) sink.warn('Some lines were too long and were cut.');
    });
    if (seen.size > 1) sink.warn('This file mixes Meal-Master and MasterCook recipes. Both were read.');
    return seen;
  },

  mealMaster(rec: readonly string[], ctx: Ctx, lab: string): ImportedRecipe {
    const b = new RecipeBuilder(ctx, 'MEAL_MASTER', lab);
    const rows: [MmRow, string | null][] = [];
    const paragraphs: [string[], string | null][] = [];
    const left: MmRow[] = [];
    const right: MmRow[] = [];
    let section: string | null = null;
    let newParagraph = true;
    let titled = false;
    let headerDone = false;
    const columns = (): void => {
      for (const it of [...left, ...right]) rows.push([it, section]);
      left.length = 0;
      right.length = 0;
    };
    for (const raw of rec) {
      const line = kotlinTrimEnd(raw.replaceAll('\t', '        '));
      if (!titled) {
        const t = label(line, 'Title');
        if (t !== null) {
          b.titleOf(t);
          titled = true;
        }
        continue;
      }
      if (!headerDone) {
        const cats = label(line, 'Categories');
        if (cats !== null) {
          b.tagList(cats);
          continue;
        }
        const people = mmServings(line);
        if (people !== null) {
          b.servings(people);
          headerDone = true;
          continue;
        }
        if (kotlinIsBlank(line)) continue;
        headerDone = true;
      }
      if (kotlinIsBlank(line)) {
        newParagraph = true;
        continue;
      }
      const h = mmHeading(line);
      if (h !== null) {
        columns();
        section = h;
        newParagraph = true;
        continue;
      }
      const whole = mmRow(line);
      if (whole !== null) {
        // Two columns only when both halves read as ingredients.
        const first = line.length > 41 ? mmRow(line.substring(0, 41)) : null;
        const second = first !== null ? mmRow(line.substring(41)) : null;
        if (first !== null && second !== null) {
          left.push(first);
          right.push(second);
        } else left.push(whole);
        newParagraph = true;
        continue;
      }
      columns();
      const t = kotlinTrim(line);
      const p = paragraphs[paragraphs.length - 1];
      if (newParagraph || p === undefined || startsNumbered(t)) paragraphs.push([[t], section]);
      else p[0].push(' ', t);
      newParagraph = false;
    }
    columns();
    const joined: [MmRow, string[], string | null][] = [];
    for (const [row, s] of rows) {
      if (row.more && joined.length > 0) joined[joined.length - 1]![1].push(' ', row.text);
      else joined.push([row, [row.text], s]);
    }
    for (const [row, text, s] of joined) {
      b.ingredient([row.qty, MM_UNITS[row.unit] ?? row.unit, text.join('')].filter((it) => it !== '').join(' '), s);
    }
    if (paragraphs.length === 1) b.stepBlock(paragraphs[0]![0].join(''), 'none', paragraphs[0]![1]);
    else for (const [p, s] of paragraphs) b.step(p.join(''), s);
    if (!titled && b.isEmpty) throw new ItemRejected('It has no name.');
    return b.build();
  },

  mxp(rec: readonly string[], ctx: Ctx, lab: string): ImportedRecipe {
    const b = new RecipeBuilder(ctx, 'MASTERCOOK_MXP', lab);
    const lines = rec.map((it) => kotlinTrimEnd(it));
    let i = 0;
    while (i < lines.length && kotlinIsBlank(lines[i]!)) i++;
    if (i < lines.length) b.titleOf(kotlinTrim(lines[i++]!));
    let inCategories = false;
    let ruler = -1;
    while (i < lines.length) {
      const l = lines[i]!;
      if (isRuler(l)) {
        ruler = i++;
        break;
      }
      if (isEndMark(l)) break;
      const by = mxpField(l, 'Recipe By');
      if (by !== null) b.source(by);
      const size = mxpField(l, 'Serving Size');
      if (size !== null) b.servings(size);
      const prep = mxpField(l, 'Preparation Time');
      if (prep !== null) b.time('prep', prep);
      if (startsWithIgnoreCase(kotlinTrimStart(l), 'Categories') && l.includes(':')) {
        inCategories = true;
        for (const c of splitWide(l.substring(l.indexOf(':') + 1))) for (const t of c.split(',')) b.tag(t);
      } else if (inCategories && l.startsWith(' ') && !kotlinIsBlank(l)) {
        for (const c of splitWide(l)) for (const t of c.split(',')) b.tag(t);
      } else inCategories = false;
      i++;
    }
    if (ruler >= 0) {
      // Columns come from the ruler: some files are off by one.
      const r = lines[ruler]!;
      const starts: number[] = [];
      for (let k = 0; k < r.length; k++) if (r[k] === '-' && (k === 0 || r[k - 1] === ' ')) starts.push(k);
      const measureAt = starts.length > 1 ? starts[1]! : 8;
      const nameAt = starts.length > 2 ? starts[2]! : measureAt;
      const rows: MxpRow[] = [];
      const put = (row: MxpRow): void =>
        b.ingredient(
          [
            row.head,
            row.text
              .split('--')
              .map((it) => kotlinTrim(it))
              .filter((it) => it !== '')
              .join(', '),
          ]
            .filter((it) => it !== '')
            .join(' '),
          b.section,
        );
      while (i < lines.length && !kotlinIsBlank(lines[i]!) && !isEndMark(lines[i]!)) {
        const l = lines[i++]!.replaceAll('\t', ' ');
        const amount = kotlinTrim(l.substring(0, measureAt < l.length ? measureAt : l.length));
        const measure = l.length > measureAt ? kotlinTrim(l.substring(measureAt, nameAt < l.length ? nameAt : l.length)) : '';
        const text = l.length > nameAt ? kotlinTrim(l.substring(nameAt)) : '';
        if (amount === '' && measure === '') {
          const heading = XmlFormats.wrapped(text);
          if (heading !== null) {
            rows.forEach(put);
            rows.length = 0;
            b.section = heading;
            continue;
          }
          const last = rows[rows.length - 1];
          const lt = last?.text ?? '';
          const open = lt.endsWith('--') || lt.endsWith(',');
          if (last !== undefined && (open || lt.length >= 28)) {
            // Nobody has confirmed how long lines go on, so this is a guess.
            if (!open) b.warn('Check its ingredients: a line was joined to the one before it.');
            last.text += ` ${text}`;
            continue;
          }
        }
        rows.push({ head: [amount, measure].filter((it) => it !== '').join(' '), text });
      }
      rows.forEach(put);
    }
    const steps: string[] = [];
    let gap = true;
    let waiting: string | null = null; // a "Source:" label whose quoted value is on the next line
    while (i < lines.length && !isEndMark(lines[i]!)) {
      const l = kotlinTrim(lines[i++]!);
      if (l === '') {
        gap = true;
        waiting = waiting !== null && waiting !== '' ? waiting : null;
        continue;
      }
      let known: string | null = null;
      for (const it of QUOTED) {
        if (startsWithIgnoreCase(l, `${it}:`)) {
          known = it;
          break;
        }
      }
      if (known !== null) {
        const rest = kotlinTrim(l.substring(known.length + 1));
        if (rest === '') waiting = known;
        else mxpFact(b, known, rest);
      } else if (waiting !== null) {
        mxpFact(b, waiting, l);
        waiting = null;
      } else if (gap || startsNumbered(l)) {
        steps.push(l);
        gap = false;
      } else steps[steps.length - 1] += ` ${l}`;
      if (known !== null) gap = true;
    }
    if (steps.length === 1) b.stepBlock(steps[0]!, 'none');
    else for (const it of steps) b.step(it);
    i++;
    const tail: string[] = [];
    while (i < lines.length) {
      const l = kotlinTrim(lines[i++]!);
      if (l === '' || isEndMark(l)) tail.push('');
      else if (tail.length === 0 || startsTrailer(l)) tail.push(l);
      else tail[tail.length - 1] += (tail[tail.length - 1] === '' ? '' : ' ') + l;
    }
    for (const t of tail.filter((it) => it !== '')) {
      if (startsWithIgnoreCase(t, 'Nutr. Assoc')) {
        // left out
      } else if (startsWithIgnoreCase(t, 'NOTES') && t.substring(0, 12).includes(':')) b.note(t.substring(t.indexOf(':') + 1));
      else if (startsWithIgnoreCase(t, 'Per serving')) b.fact('Nutrition', t);
      else b.note(t);
    }
    return b.build();
  },

  /** Never saved without a look: every recipe it makes needs review. */
  plain(src: TextSource, sink: Sink, name: string): void {
    const lines: string[] = [];
    let chars = 0;
    useStream(src.reader(), (r) => {
      const bl = new BoundedLines(r, sink.ctx.limits.maxLineChars);
      for (;;) {
        sink.ctx.budget.check();
        const l = bl.next();
        if (l === null) break;
        chars += l.length + 1;
        if (chars > sink.ctx.limits.maxPlainTextBytes) throw new ImportRefused('LIMIT', 'text size');
        // A run of blank lines says no more than one, and each line costs memory.
        if (kotlinIsBlank(l) && !l.startsWith('\u000C')) {
          if (lines[lines.length - 1] !== '') lines.push('');
        } else lines.push(Txt.strip(l));
        if (lines.length > sink.ctx.limits.maxPlainTextLines) throw new ImportRefused('LIMIT', 'text size');
      }
      if (bl.cut) sink.warn('Some lines were too long and were cut.');
    });
    if (lines.every((it) => kotlinIsBlank(it))) return;
    // Split only where a ruled line stands between parts that each have their own ingredients heading.
    const parts: string[][] = [[]];
    for (const it of lines) {
      if (isSeparator(it) || it.startsWith('\u000C')) parts.push([]);
      else parts[parts.length - 1]!.push(it);
    }
    const real = parts.filter((p) => p.some((it) => !kotlinIsBlank(it)));
    const split = real.length > 1 && real.every((p) => p.some((it) => INGREDIENT_HEADS.has(key(it))));
    for (const part of split ? real : [lines]) {
      const lab = sink.nextLabel();
      sink.guard(
        () => part.find((it) => !kotlinIsBlank(it)) ?? lab,
        () => sink.add(plainOne(part, sink.ctx, lab, name)),
      );
    }
  },
};

function plainOne(lines: readonly string[], ctx: Ctx, lab: string, name: string): ImportedRecipe {
  const b = new RecipeBuilder(ctx, 'PLAIN_TEXT', lab);
  b.needsReview = true;
  const first = lines.findIndex((it) => !kotlinIsBlank(it));
  const trimmed = trimChars(kotlinTrim(lines[first]!), '#*_ ');
  const head = trimmed === '' ? kotlinTrim(lines[first]!) : trimmed;
  b.titleOf(label(head, 'Title') ?? head);
  if (b.title === '') {
    const dot = name.lastIndexOf('.');
    b.titleOf(dot < 0 ? name : name.substring(0, dot));
  }
  const rest = lines.slice(first + 1);
  if (!rest.some((it) => INGREDIENT_HEADS.has(key(it)) || STEP_HEADS.has(key(it)))) {
    // No headings to go by: keep the words, guess nothing.
    if (b.title.length >= 100) b.note(lines[first]);
    b.note(rest.join('\n'));
    return b.build();
  }
  let mode = 0;
  const blocks: string[][] = [[], [], [], []]; // top, ingredients, steps, notes
  for (const l of rest) {
    const k = key(l);
    if (INGREDIENT_HEADS.has(k)) mode = 1;
    else if (STEP_HEADS.has(k)) mode = 2;
    else if (NOTE_HEADS.has(k)) mode = 3;
    else if (mode !== 2 && mode !== 1 && plainFact(b, l)) {
      // a fact
    } else blocks[mode]!.push(kotlinTrim(trimStartChars(kotlinTrim(l), '•●▪·*-–')));
  }
  b.descriptionOf(blocks[0]!.join('\n'));
  b.ingredientBlock(blocks[1]!.join('\n'), 'colon');
  b.stepBlock(blocks[2]!.join('\n'), 'colon');
  b.note(blocks[3]!.join('\n'));
  return b.build();
}
