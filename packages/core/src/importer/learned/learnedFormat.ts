// Port of coquina_flutter lib/importer/learned/learned_format.dart and lib/services/importfile/learned_formats.dart
// (Todd's change 1.0.11: "If you decide new one save it so it doesn't use AI each time."). A recipe file format the
// built-in readers don't know is worked out once by advanced features as a DECLARATIVE mapping (field names, dot
// paths, column names, regular expressions; never code), checked here against the recipes it found, then kept on the
// phone (files/learned-formats.json, as Flutter) and shared (Firestore importFormats/*, written only by the
// saveImportFormat function), so the next file of that format is read here with no advanced feature used.
//
// Dart regexes are JS-compatible here (multiLine + caseSensitive:false = flags "mi"). One deviation: Flutter reads in
// another isolate with a 2 s limit, so a shared pattern that backtracks forever is stopped; JS has one thread and no
// way to stop a regex, so readLearnedBounded refuses such patterns up front (a quantified group that itself holds a
// quantifier, the shape of every catastrophic pattern the security review named) and reads nothing.
import type { FilePort } from '../../data/filePort';

/** One recipe a mapping read. */
export interface LearnedRecipe {
  readonly title: string;
  readonly ingredients: readonly string[];
  readonly steps: readonly string[];
  readonly servings: number | null;
  readonly totalMinutes: number | null;
  readonly tags: readonly string[];
  readonly photo: string | null;
  readonly sourceUrl: string | null;
}

export const learnedRecipe = (title: string, f: Partial<Omit<LearnedRecipe, 'title'>> = {}): LearnedRecipe => ({
  title,
  ingredients: f.ingredients ?? [],
  steps: f.steps ?? [],
  servings: f.servings ?? null,
  totalMinutes: f.totalMinutes ?? null,
  tags: f.tags ?? [],
  photo: f.photo ?? null,
  sourceUrl: f.sourceUrl ?? null,
});

/** As a schema.org Recipe (the built-in reader then does the rest: duplicates, preview, import). */
export function learnedToSchemaOrg(r: LearnedRecipe): Record<string, unknown> {
  const out: Record<string, unknown> = {
    '@type': 'Recipe',
    name: r.title,
    recipeIngredient: r.ingredients,
    recipeInstructions: r.steps.map((s) => ({ '@type': 'HowToStep', text: s })),
  };
  if (r.servings !== null) out.recipeYield = `${r.servings}`;
  if (r.totalMinutes !== null) out.totalTime = `PT${r.totalMinutes}M`;
  if (r.tags.length > 0) out.keywords = r.tags.join(', ');
  if (r.photo !== null) out.image = r.photo;
  if (r.sourceUrl !== null) out.url = r.sourceUrl;
  return out;
}

export const LEARNED_FIELDS = ['title', 'ingredients', 'steps', 'servings', 'totalMinutes', 'tags', 'photo', 'sourceUrl'] as const;
export type LearnedField = (typeof LEARNED_FIELDS)[number];
export type LearnedContainer = 'json' | 'jsonl' | 'csv' | 'text';
const CONTAINERS: readonly string[] = ['json', 'jsonl', 'csv', 'text'];

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

function regex(src: string, global = false): RegExp | null {
  if (src.length > 200) return null;
  try {
    return new RegExp(src, global ? 'gmi' : 'mi');
  } catch {
    return null;
  }
}

/** A pattern that can backtrack for ever: a group with a quantifier inside, itself quantified ("(a+)+", "(\w*\s?)*"). */
export function isRiskyPattern(src: string): boolean {
  const stack: boolean[] = [];
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '\\') {
      i++;
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
      continue;
    }
    if (c === '[') inClass = true;
    else if (c === '(') stack.push(false);
    else if (c === ')') {
      const inner = stack.pop() ?? false;
      const next = src[i + 1];
      const quantified = next === '+' || next === '*' || next === '{';
      if (inner && quantified) return true;
      if (stack.length > 0 && (inner || quantified)) stack[stack.length - 1] = true;
    } else if ((c === '+' || c === '*' || c === '{') && stack.length > 0) stack[stack.length - 1] = true;
  }
  return false;
}

/** Dart's LineSplitter: \n, \r\n and \r end a line; no empty line after the last terminator. */
function lineSplit(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '' && /[\r\n]$/.test(text)) lines.pop();
  return lines;
}

const sep = (s: string): string => s.replace(/\\n/g, '\n').replace(/\\t/g, '\t');

function at(v: unknown, path: string): unknown {
  if (path === '') return v;
  let cur: unknown = v;
  for (const part of path.split('.')) {
    if (cur !== null && typeof cur === 'object' && !Array.isArray(cur)) cur = (cur as Record<string, unknown>)[part];
    else if (Array.isArray(cur) && /^[+-]?\d+$/.test(part)) {
      const i = parseInt(part, 10);
      cur = i >= 0 && i < cur.length ? cur[i] : null;
    } else return null;
  }
  return cur ?? null;
}

function text(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v.trim() === '' ? null : v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return `${v}`;
  if (typeof v === 'object' && !Array.isArray(v)) {
    const m = v as Record<string, unknown>;
    for (const k of ['text', 'name', 'value', 'title']) {
      const s = m[k];
      if (typeof s === 'string' && s.trim() !== '') return s.trim();
    }
  }
  return null;
}

function lines(v: unknown, split: string): string[] {
  if (Array.isArray(v)) return v.map(text).filter((s): s is string => s !== null);
  const t = text(v);
  if (t === null) return [];
  return t
    .split(split === '' ? '\n' : sep(split))
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

function number(s: string | null): number | null {
  if (s === null) return null;
  const iso = /^P(?:T)?(?:(\d+)H)?(?:(\d+)M)?/i.exec(s.trim());
  if (iso !== null && (iso[1] !== undefined || iso[2] !== undefined)) return parseInt(iso[1] ?? '0', 10) * 60 + parseInt(iso[2] ?? '0', 10);
  const m = /\d+/.exec(s);
  return m === null ? null : parseInt(m[0], 10);
}

const url = (s: string | null): string | null => (s !== null && (s.startsWith('http://') || s.startsWith('https://')) ? s : null);

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export class LearnedFormat {
  static readonly maxRecipes = 5000;

  constructor(
    readonly formatName: string,
    readonly container: LearnedContainer,
    readonly mustContain: readonly string[],
    readonly extensions: readonly string[] = [],
    readonly recordsPath = '',
    readonly delimiter = '',
    readonly recordStart = '',
    readonly ingredientsHeading = '',
    readonly stepsHeading = '',
    readonly fields: Readonly<Partial<Record<LearnedField, string>>> = {},
    readonly ingredientSplit = '',
    readonly stepSplit = '',
    /** The shared document's id, when it came from importFormats. */
    readonly id: string | null = null,
  ) {}

  /** From the learnformat answer or a stored document; null when it isn't a usable mapping. */
  static fromJson(j: unknown, id: string | null = null): LearnedFormat | null {
    if (j === null || typeof j !== 'object' || Array.isArray(j)) return null;
    const m = j as Record<string, unknown>;
    const name = typeof m.formatName === 'string' ? m.formatName.trim() : '';
    const container = typeof m.container === 'string' ? m.container : '';
    const must = strings(m.mustContain).filter((s) => s.length >= 2 && s.length <= 60);
    if (name === '' || !CONTAINERS.includes(container) || must.length === 0) return null;
    const f = m.fields;
    const fields: Partial<Record<LearnedField, string>> = {};
    if (f !== null && typeof f === 'object' && !Array.isArray(f)) {
      for (const k of LEARNED_FIELDS) {
        const v = (f as Record<string, unknown>)[k];
        if (typeof v === 'string' && v !== '') fields[k] = v;
      }
    }
    if (fields.title === undefined && container !== 'text') return null;
    const s = (k: string): string => (typeof m[k] === 'string' ? (m[k] as string) : '');
    const out = new LearnedFormat(
      name.length > 40 ? name.substring(0, 40) : name,
      container as LearnedContainer,
      must.slice(0, 4),
      strings(m.extensions).map((e) => e.toLowerCase().replace(/\./g, '')),
      s('recordsPath'),
      s('delimiter'),
      s('recordStart'),
      s('ingredientsHeading'),
      s('stepsHeading'),
      fields,
      s('ingredientSplit'),
      s('stepSplit'),
      id,
    );
    if (container === 'text') {
      for (const r of [out.recordStart, out.ingredientsHeading, out.stepsHeading, out.fields.title ?? '', out.fields.servings ?? '']) {
        if (r !== '' && regex(r) === null) return null;
      }
      if (out.recordStart === '' || out.ingredientsHeading === '') return null;
    }
    return out;
  }

  toJson(): Record<string, unknown> {
    const fields: Record<string, string> = {};
    for (const k of LEARNED_FIELDS) fields[k] = this.fields[k] ?? '';
    return {
      formatName: this.formatName,
      container: this.container,
      extensions: [...this.extensions],
      mustContain: [...this.mustContain],
      recordsPath: this.recordsPath,
      delimiter: this.delimiter,
      recordStart: this.recordStart,
      ingredientsHeading: this.ingredientsHeading,
      stepsHeading: this.stepsHeading,
      fields,
      ingredientSplit: this.ingredientSplit,
      stepSplit: this.stepSplit,
    };
  }

  /** The regular expressions this mapping runs (text files only). */
  patterns(): string[] {
    if (this.container !== 'text') return [];
    return [this.recordStart, this.ingredientsHeading, this.stepsHeading, this.fields.title ?? '', this.fields.servings ?? ''].filter((p) => p !== '');
  }

  /** This file looks like this format: its extension (when the format names any) and every marker near the start. */
  matches(fileName: string, head: string): boolean {
    const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
    if (this.extensions.length > 0 && !this.extensions.includes(ext)) return false;
    const start = head.length > 8192 ? head.substring(0, 8192) : head;
    return this.mustContain.every((m) => start.includes(m));
  }

  private record(get: (field: LearnedField) => unknown): LearnedRecipe | null {
    const title = text(get('title'));
    if (title === null) return null;
    const ing = this.fields.ingredients === undefined ? [] : lines(get('ingredients'), this.ingredientSplit);
    const steps = this.fields.steps === undefined ? [] : lines(get('steps'), this.stepSplit);
    if (ing.length === 0 && steps.length === 0) return null;
    const tags = this.fields.tags === undefined ? null : get('tags');
    return learnedRecipe(title.length > 200 ? title.substring(0, 200) : title, {
      ingredients: ing,
      steps,
      servings: this.fields.servings === undefined ? null : number(text(get('servings'))),
      totalMinutes: this.fields.totalMinutes === undefined ? null : number(text(get('totalMinutes'))),
      tags: Array.isArray(tags) ? lines(tags, '') : lines(tags, ','),
      photo: this.fields.photo === undefined ? null : url(text(get('photo'))),
      sourceUrl: this.fields.sourceUrl === undefined ? null : url(text(get('sourceUrl'))),
    });
  }

  /** Every recipe in text this mapping can read (at most maxRecipes). */
  read(t: string): LearnedRecipe[] {
    try {
      switch (this.container) {
        case 'json':
          return this.json(JSON.parse(t));
        case 'jsonl':
          return this.fromRecords(lineSplit(t).filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l) as unknown));
        case 'csv':
          return this.csv(t);
        default:
          return this.plain(t);
      }
    } catch {
      return [];
    }
  }

  private fromRecords(records: Iterable<unknown>): LearnedRecipe[] {
    const out: LearnedRecipe[] = [];
    for (const r of records) {
      if (out.length >= LearnedFormat.maxRecipes) break;
      const got = this.record((f) => (this.fields[f] === undefined ? null : at(r, this.fields[f]!)));
      if (got !== null) out.push(got);
    }
    return out;
  }

  private json(doc: unknown): LearnedRecipe[] {
    const found = at(doc, this.recordsPath);
    if (Array.isArray(found)) return this.fromRecords(found);
    if (found !== null && typeof found === 'object') return this.fromRecords([found]);
    return [];
  }

  /** A small RFC-4180 reader: quotes, doubled quotes, newlines inside quotes. */
  static csvRows(t: string, delimiter: string): string[][] {
    const d = delimiter === '' ? ',' : sep(delimiter);
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < t.length; i++) {
      const c = t[i]!;
      if (quoted) {
        if (c === '"') {
          if (i + 1 < t.length && t[i + 1] === '"') {
            cell += '"';
            i++;
          } else quoted = false;
        } else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === d) {
        row.push(cell);
        cell = '';
      } else if (c === '\n' || c === '\r') {
        if (c === '\r' && i + 1 < t.length && t[i + 1] === '\n') i++;
        row.push(cell);
        cell = '';
        if (row.some((s) => s !== '')) rows.push(row);
        row = [];
      } else cell += c;
    }
    row.push(cell);
    if (row.some((s) => s !== '')) rows.push(row);
    return rows;
  }

  private csv(t: string): LearnedRecipe[] {
    const rows = LearnedFormat.csvRows(t, this.delimiter);
    if (rows.length < 2) return [];
    const head = rows[0]!.map((s) => s.trim());
    return this.fromRecords(
      rows.slice(1).map((r) => {
        const m: Record<string, unknown> = {};
        for (let i = 0; i < head.length && i < r.length; i++) m[head[i]!] = r[i];
        return m;
      }),
    );
  }

  private plain(t: string): LearnedRecipe[] {
    const start = regex(this.recordStart)!;
    const startAll = regex(this.recordStart, true)!;
    const ingH = regex(this.ingredientsHeading)!;
    const stepH = this.stepsHeading === '' ? null : regex(this.stepsHeading);
    const titleRx = this.fields.title === undefined ? null : regex(this.fields.title);
    const servRx = this.fields.servings === undefined ? null : regex(this.fields.servings);
    const records: string[][] = [];
    for (const l of lineSplit(t)) {
      if (start.test(l)) records.push([l]);
      else if (records.length > 0) records[records.length - 1]!.push(l);
    }
    const out: LearnedRecipe[] = [];
    for (const rec of records.slice(0, LearnedFormat.maxRecipes)) {
      const block = rec.join('\n');
      let title = titleRx?.exec(block)?.[1]?.trim() ?? null;
      title ??= rec[0]!.replace(startAll, '').trim();
      if (title === '') continue;
      const ing: string[] = [];
      const steps: string[] = [];
      let mode = 0;
      for (const l of rec.slice(1)) {
        if (ingH.test(l)) {
          mode = 1;
          continue;
        }
        if (stepH !== null && stepH.test(l)) {
          mode = 2;
          continue;
        }
        const x = l.trim();
        if (x === '') continue;
        if (mode === 1) ing.push(x);
        if (mode === 2) steps.push(x);
      }
      if (ing.length === 0 && steps.length === 0) continue;
      out.push(learnedRecipe(title, { ingredients: ing, steps, servings: number(servRx?.exec(block)?.[1] ?? null) }));
    }
    return out;
  }

  /** The mapping reads the sample as advanced features did: 60% of their recipes found by title, 80% of those with
   * about the same number of ingredients (one either way). */
  static agrees(read: readonly LearnedRecipe[], expected: readonly LearnedRecipe[]): boolean {
    const want = expected.filter((r) => norm(r.title) !== '');
    if (want.length === 0 || read.length === 0) return false;
    const byTitle = new Map(read.map((r) => [norm(r.title), r] as const));
    let found = 0;
    let close = 0;
    for (const w of want) {
      const got = byTitle.get(norm(w.title));
      if (got === undefined) continue;
      found++;
      if (Math.abs(got.ingredients.length - w.ingredients.length) <= 1) close++;
    }
    return found >= Math.ceil(want.length * 0.6) && close >= Math.ceil(found * 0.8);
  }

  /** The sample recipes in a learnformat answer. */
  static answerRecipes(answer: unknown): LearnedRecipe[] {
    if (answer === null || typeof answer !== 'object' || !Array.isArray((answer as Record<string, unknown>).recipes)) return [];
    return ((answer as Record<string, unknown>).recipes as unknown[])
      .filter((r): r is Record<string, unknown> => r !== null && typeof r === 'object' && typeof (r as Record<string, unknown>).title === 'string')
      .map((r) => learnedRecipe(r.title as string, { ingredients: strings(r.ingredients), steps: strings(r.steps) }));
  }

  /** recipes as one schema.org JSON document. */
  static schemaOrgFile(recipes: readonly LearnedRecipe[]): string {
    return JSON.stringify({ '@context': 'https://schema.org', '@graph': recipes.map(learnedToSchemaOrg) });
  }
}

/** The read the import uses: nothing from a mapping whose patterns could backtrack for ever (see the header). */
export function readLearnedBounded(m: LearnedFormat, t: string): LearnedRecipe[] {
  if (m.patterns().some(isRiskyPattern)) return [];
  return m.read(t);
}

// ------------------------------------------------------------------------------------------------ where they live

export interface LearnedFormatsRemote {
  fetch(): Promise<LearnedFormat[]>;
  /** Shares a checked mapping (the server checks its shape again). Throws when it can't. */
  save(f: LearnedFormat): Promise<void>;
}

export class InMemoryLearnedFormatsRemote implements LearnedFormatsRemote {
  readonly shared: LearnedFormat[] = [];
  readonly saved: LearnedFormat[] = [];
  async fetch(): Promise<LearnedFormat[]> {
    return [...this.shared];
  }
  async save(f: LearnedFormat): Promise<void> {
    this.saved.push(f);
    this.shared.push(f);
  }
}

/** This phone's formats (files/learned-formats.json), then everyone's. */
export class LearnedFormatBook {
  private local: LearnedFormat[] | null = null;
  private sharedList: LearnedFormat[] | null = null;
  private fetched = false;

  constructor(
    private readonly files: FilePort | null,
    private readonly path: string | null,
    readonly remote: LearnedFormatsRemote = new InMemoryLearnedFormatsRemote(),
  ) {}

  static pathIn(filesDir: string): string {
    return `${filesDir}/learned-formats.json`;
  }

  private readLocal(): LearnedFormat[] {
    if (this.local !== null) return this.local;
    const out: LearnedFormat[] = [];
    if (this.files !== null && this.path !== null) {
      try {
        const bytes = this.files.read(this.path);
        if (bytes !== null) {
          const j = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
          if (Array.isArray(j)) for (const e of j) {
            const m = LearnedFormat.fromJson(e);
            if (m !== null) out.push(m);
          }
        }
      } catch {
        // a broken file: nothing learned here yet
      }
    }
    return (this.local = out);
  }

  /** This phone's formats, then everyone's (fetched once per run; offline = this phone's only). */
  async all(): Promise<LearnedFormat[]> {
    const mine = this.readLocal();
    if (!this.fetched) {
      try {
        this.sharedList = await this.remote.fetch();
        this.fetched = true;
      } catch {
        this.sharedList = null;
      }
    }
    return [...mine, ...(this.sharedList ?? [])];
  }

  async match(fileName: string, head: string): Promise<LearnedFormat | null> {
    for (const f of await this.all()) if (f.matches(fileName, head)) return f;
    return null;
  }

  /** Keeps f on this phone (replacing one with the same markers) and shares it. Sharing is best effort. */
  async keep(f: LearnedFormat): Promise<boolean> {
    const l = [f, ...this.readLocal().filter((o) => !(o.container === f.container && o.mustContain.join('|') === f.mustContain.join('|')))];
    this.local = l;
    if (this.files !== null && this.path !== null) {
      try {
        this.files.write(this.path, new TextEncoder().encode(JSON.stringify(l.map((x) => x.toJson()))));
      } catch {
        // kept for this run
      }
    }
    try {
      await this.remote.save(f);
      return true;
    } catch {
      return false;
    }
  }
}
