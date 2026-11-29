// Port of coquina_flutter lib/importer/file/recipe_builder.dart (Kotlin RecipeBuilder.kt): the run's shared context,
// what one parser found, and the builder that cleans every string of one recipe to plain text within the limits.
import { coerceIn, kotlinRoundToInt, kotlinToDoubleOrNull } from '../../kotlin/numbers';
import { KotlinChar, kotlinIsBlank, kotlinLowercase, kotlinTrim, trimChars, trimEndChars } from '../../kotlin/strings';
import { RecipeKeeperHtmlParser, type RecipeKeeperRecipe } from '../recipekeeper/recipeKeeper';
import { TextUtils } from '../textUtils';
import { Work } from '../work';
import { importedLine, ImportedPhoto, importedRecipe, type ImportedLine, type ImportedRecipe, type ImportFormat, type ImportLimits, type SkippedRecipe } from './importModel';
import { ImportControl, ItemRejected, StopReading, type Budget } from './importSafety';
import type { Staging } from './photos';
import type { SafeZip } from './safeZip';
import { Txt } from './safeText';

/** Everything one import run shares. */
export class Ctx {
  constructor(
    readonly limits: ImportLimits,
    readonly budget: Budget,
    readonly staging: Staging,
    private readonly onProgress: (n: number) => void,
  ) {}
  progress(recipes: number): void {
    this.onProgress(recipes);
  }
  /** For one page or document. */
  work(): Work {
    return new Work({ check: () => this.budget.check() });
  }
}

const PER_LINE = 100;

/** What one parser found. */
export class Sink {
  readonly recipes: ImportedRecipe[] = [];
  readonly warnings = new Set<string>();
  readonly skipped: SkippedRecipe[] = [];
  private chars = 0;
  private seen = 0;
  static readonly unreadable = 'It could not be read.';

  constructor(readonly ctx: Ctx) {}

  warn(text: string): void {
    if (this.warnings.size < this.ctx.limits.maxWarnings) this.warnings.add(text);
  }

  skip(name: string, reason: string): void {
    if (this.skipped.length < this.ctx.limits.maxWarnings) {
      const n = Txt.line(name, 120);
      this.skipped.push({ name: n === '' ? 'A recipe' : n, reason });
    }
  }

  nextLabel(): string {
    return `Recipe ${++this.seen}`;
  }

  tooMany(): string {
    return `This file has more than ${this.ctx.limits.maxRecipes} recipes.${this.recipes.length === 0 ? '' : ` Only the first ${this.recipes.length} are here.`}`;
  }

  add(r: ImportedRecipe): void {
    this.ctx.budget.check();
    if (this.recipes.length >= this.ctx.limits.maxRecipes) throw new StopReading(this.tooMany());
    // A line costs memory however short it is.
    let lines = 0;
    for (const it of [...r.ingredients, ...r.steps]) lines += it.text.length + PER_LINE + (it.section?.length ?? 0);
    this.chars += PER_LINE + r.title.length + r.notes.length + r.description.length + r.tags.reduce((sum, it) => sum + it.length + PER_LINE, 0) + lines;
    if (this.chars > this.ctx.limits.maxTotalChars) throw new StopReading(`This file holds more text than we can read at once. Only the first ${this.recipes.length} recipes are here.`);
    this.recipes.push(r);
    this.ctx.progress(this.recipes.length);
  }

  /** One bad recipe never stops the rest: it is skipped and named. */
  guard(name: () => string, block: () => void): void {
    try {
      this.guardKeepingBlobs(name, block);
    } finally {
      this.ctx.staging.dropBlobs();
    }
  }

  /** For several recipes of one document, which may share long strings. */
  guardKeepingBlobs(name: () => string, block: () => void): void {
    try {
      block();
    } catch (e) {
      if (e instanceof ImportControl) throw e;
      if (e instanceof ItemRejected) this.skip(name(), e.detail ?? Sink.unreadable);
      else this.skip(name(), Sink.unreadable);
    }
  }
}

/** Which lines are headings rather than ingredients or steps. */
export type Headings =
  | 'none'
  /** "For the glaze:" */
  | 'colon'
  /** "For the glaze:" and, when most lines are not capitals, "TOPPING". Never for ingredients: "SALT" is one. */
  | 'colonOrCaps'
  /** "[For the glaze]" */
  | 'brackets';

export type RecipeBuilderTime = 'prep' | 'cook' | 'total';
const TIME_LABELS: Readonly<Record<RecipeBuilderTime, string>> = { prep: 'Prep time', cook: 'Cook time', total: 'Total time' };

const MAX_MINUTES = 100 * 24 * 60;
const CLOCK = /^([0-9]{1,3}):([0-5][0-9])(?::[0-9][0-9])?$/;
const FIRST_NUMBER = /[0-9]{1,6}/;
const PLAIN_SERVINGS = /^(?:serves|servings?)?:? ?[0-9]{1,3}(?:\.0{1,20})? ?(?:servings?|people|persons|portions?)?$/i;
const BARE_COUNT = /^~?[0-9]{1,3}(?: ?(?:-|–|to|or) ?[0-9]{1,3}|\+)?$/i;

/** Collects one recipe, cleans every string to plain text and keeps it within the limits. */
export class RecipeBuilder {
  static readonly cutWarning = 'Some of its text is too long and was cut.';
  static readonly photoLost = 'A photo could not be read and was left out.';

  private readonly lim: ImportLimits;
  private titleText = '';
  externalId: string | null = null;
  private descriptionText = '';
  favorite = false;
  needsReview = false;
  recipeKeeper: RecipeKeeperRecipe | null = null;
  private readonly ingredients: ImportedLine[] = [];
  private readonly steps: ImportedLine[] = [];
  private readonly tagMap = new Map<string, string>();
  private readonly notes: string[] = [];
  private readonly photos: ImportedPhoto[] = [];
  private readonly warnings = new Set<string>();
  private servingsN: number | null = null;
  private yieldText: string | null = null;
  private prep: number | null = null;
  private cook: number | null = null;
  private total: number | null = null;
  private ratingN: number | null = null;
  private sourceName: string | null = null;
  private sourceLink: string | null = null;
  private photoLink: string | null = null;
  private chars = 0;
  /** For parsers that meet headings as they go. */
  section: string | null = null;

  constructor(
    private readonly ctx: Ctx,
    private readonly format: ImportFormat,
    private readonly label: string,
  ) {
    this.lim = ctx.limits;
  }

  get title(): string {
    return this.titleText;
  }
  get description(): string {
    return this.descriptionText;
  }
  get isEmpty(): boolean {
    return this.ingredients.length === 0 && this.steps.length === 0;
  }
  get hasBody(): boolean {
    return !this.isEmpty || this.notes.length > 0;
  }

  warn(text: string): void {
    this.warnings.add(text);
  }

  /** Long strings parked on disk are pictures; as text they are nothing. */
  private raw(s: string | null | undefined): string {
    return s == null || this.ctx.staging.mentionsToken(s) ? '' : s;
  }

  /** Room left in this recipe's text budget. */
  private room(text: string): string {
    const left = this.lim.maxRecipeChars - this.chars < 0 ? 0 : this.lim.maxRecipeChars - this.chars;
    let t = text;
    if (text.length > left) {
      this.warn(RecipeBuilder.cutWarning);
      t = Txt.cut(text, left);
    }
    this.chars += t.length;
    return t;
  }

  private field(s: string | null | undefined): string[] {
    const r = this.raw(s);
    if (r.length > this.lim.maxFieldChars) this.warn(RecipeBuilder.cutWarning);
    return Txt.lines(r, this.lim.maxFieldChars);
  }

  titleOf(s: string | null | undefined): void {
    const t = Txt.line(this.raw(s), this.lim.maxTitleChars);
    if (t !== '') this.titleText = t;
  }

  descriptionOf(s: string | null | undefined): void {
    const t = this.field(s).join('\n');
    if (t !== '' && t !== this.descriptionText) this.descriptionText = this.descriptionText === '' ? this.room(t) : `${this.descriptionText}\n${this.room(t)}`;
  }

  // ---- lines

  ingredient(text: string | null | undefined, section: string | null = null): void {
    const t = Txt.line(this.raw(text), this.lim.maxIngredientChars + 1);
    if (t === '') return;
    if (this.ingredients.length >= this.lim.maxIngredients) {
      this.warn(`It has more than ${this.lim.maxIngredients} ingredients. The rest were left out.`);
      return;
    }
    if (t.length > this.lim.maxIngredientChars) this.warn(RecipeBuilder.cutWarning);
    this.ingredients.push(importedLine(this.room(Txt.cut(t, this.lim.maxIngredientChars)), this.heading(section)));
  }

  step(text: string | null | undefined, section: string | null = null): void {
    const t = TextUtils.stripStepNumber(Txt.line(this.raw(text), this.lim.maxStepChars + 1));
    if (t === '') return;
    if (this.steps.length >= this.lim.maxSteps) {
      this.warn(`It has more than ${this.lim.maxSteps} steps. The rest were left out.`);
      return;
    }
    if (t.length > this.lim.maxStepChars) this.warn(RecipeBuilder.cutWarning);
    this.steps.push(importedLine(this.room(Txt.cut(t, this.lim.maxStepChars)), this.heading(section)));
  }

  ingredientBlock(text: string | null | undefined, headings: Headings, section: string | null = null): void {
    this.sectioned(this.field(text), headings, section, (t, s) => this.ingredient(t, s));
  }

  /** One string of directions: a step per line, or per "1. 2. 3." when it is a single line. */
  stepBlock(text: string | null | undefined, headings: Headings, section: string | null = null): void {
    let lines = this.field(text);
    if (lines.length === 1) lines = TextUtils.splitInstructions(lines[0]!);
    this.sectioned(lines, headings, section, (t, s) => this.step(t, s));
  }

  sectioned(lines: readonly string[], headings: Headings, first: string | null, add: (t: string, s: string | null) => void): void {
    let section = first;
    const waiting: string[] = []; // headings nothing has followed yet
    const capsCount = (): number => {
      let n = 0;
      for (const l of lines) {
        let letter = false;
        let lower = false;
        for (let i = 0; i < l.length; i++) {
          const c = l.charCodeAt(i);
          if (KotlinChar.isLetter(c)) letter = true;
          if (KotlinChar.isLowerCase(c)) lower = true;
        }
        if (letter && !lower) n++;
      }
      return n;
    };
    const capsMean = headings === 'colonOrCaps' && capsCount() * 2 < lines.length;
    for (const l of lines) {
      const line = kotlinTrim(l);
      const h = this.headingOf(line, headings, capsMean);
      if (h !== null) {
        // "Cake:" and then "Dry ingredients:": both words stay, as one heading.
        const both = waiting.length === 0 ? h : `${section}: ${h}`;
        if (both.length > 110) {
          for (const it of waiting) add(it, null);
          waiting.length = 0;
          section = h;
        } else section = both;
        waiting.push(line);
      } else {
        add(line, section);
        waiting.length = 0;
      }
    }
    // Nothing follows them, so they were not headings: keep the words.
    for (const it of waiting) add(it, null);
  }

  private headingOf(line: string, rule: Headings, capsMean: boolean): string | null {
    switch (rule) {
      case 'none':
        return null;
      case 'brackets':
        if (line.length >= 3 && line.length <= 120 && line.startsWith('[') && line.endsWith(']')) {
          const inner = kotlinTrim(line.substring(1, line.length - 1));
          return inner === '' ? null : inner;
        }
        return null;
      default:
        if (RecipeKeeperHtmlParser.isHeading(line) && (line.endsWith(':') || capsMean)) {
          const t = trimEndChars(line, ': ');
          return t === '' ? null : t;
        }
        return null;
    }
  }

  private heading(s: string | null | undefined): string | null {
    const t = kotlinTrim(trimEndChars(Txt.line(this.raw(s), 120), ':'));
    return t === '' ? null : t;
  }

  // ---- facts

  servings(text: string | null | undefined): void {
    const t = Txt.line(this.raw(text), 80);
    if (t === '' || t === '0') return;
    const first = (): number | null => {
      const m = FIRST_NUMBER.exec(t);
      if (m === null) return null;
      const v = Number.parseInt(m[0], 10);
      return v >= 1 && v <= 999 ? v : null;
    };
    if (PLAIN_SERVINGS.test(t) && first() !== null) {
      this.servingsN ??= first();
      return;
    }
    // Only the number that stands with the serving word: "Makes 2 loaves (serves 8)" is 8.
    this.servingsN ??= BARE_COUNT.test(t) ? first() : TextUtils.servingsIn(t);
    this.yieldText ??= t;
  }

  yields(text: string | null | undefined): void {
    const t = Txt.line(this.raw(text), 80);
    if (t === '' || t === '0' || (t === '1' && this.servingsN !== null)) return;
    if (this.servingsN === null && PLAIN_SERVINGS.test(t)) this.servings(t);
    else this.yieldText ??= t;
  }

  /** Anything that is not wholly one time ("overnight", "1-2 hours") goes to the notes as written, never half read. */
  time(which: RecipeBuilderTime, text: string | null | undefined): void {
    const t = Txt.line(this.raw(text), 100);
    if (t === '') return;
    let allZero = true;
    for (let i = 0; i < t.length; i++) {
      if (!'0:.PTHMSpthms'.includes(t[i]!)) {
        allZero = false;
        break;
      }
    }
    if (allZero) return;
    const m = RecipeBuilder.minutesOf(t);
    if (m === null) {
      this.note(`${TIME_LABELS[which]}: ${t}`);
      return;
    }
    this.minutes(which, m);
  }

  minutes(which: RecipeBuilderTime, m: number | null): void {
    if (m === null || m < 1 || m > MAX_MINUTES) return;
    if (which === 'prep') this.prep ??= m;
    else if (which === 'cook') this.cook ??= m;
    else this.total ??= m;
  }

  private static minutesOf(t: string): number | null {
    const m = CLOCK.exec(t);
    if (m !== null) {
      const v = Number.parseInt(m[1]!, 10) * 60 + Number.parseInt(m[2]!, 10);
      return v >= 1 && v <= MAX_MINUTES ? v : null;
    }
    const e = TextUtils.exactMinutes(t);
    return e !== null && e >= 1 && e <= MAX_MINUTES ? e : null;
  }

  /** 0 or less = not rated. A value above outOf is kept in the notes, not guessed at. */
  rating(text: string | null | undefined, outOf = 5): void {
    const t = Txt.line(this.raw(text), 40);
    const v = kotlinToDoubleOrNull(t);
    if (v === null || !Number.isFinite(v)) return;
    if (v <= 0) return;
    if (v > outOf) {
      this.note(`Rating: ${t}`);
      this.warn(`Its rating (${t}) is on another scale, so it went to the notes.`);
      return;
    }
    this.ratingN = coerceIn(kotlinRoundToInt((v / outOf) * 5), 1, 5);
  }

  tag(text: string | null | undefined): void {
    const t = trimChars(Txt.line(this.raw(text), 60), '# ,');
    if (t !== '' && this.tagMap.size < this.lim.maxTags && !this.tagMap.has(kotlinLowercase(t))) this.tagMap.set(kotlinLowercase(t), t);
  }

  tags(list: Iterable<string>): void {
    for (const it of list) this.tag(it);
  }

  tagList(text: string | null | undefined): void {
    for (const it of this.raw(text).substring(0, 4000).split(/[,;\n]/)) this.tag(it);
  }

  note(text: string | null | undefined): void {
    const t = this.field(text).join('\n');
    if (t !== '') this.notes.push(this.room(t));
  }

  fact(label: string, value: string | null | undefined): void {
    const t = this.field(value).join(', ');
    if (t !== '') this.notes.push(this.room(`${label}: ${t}`));
  }

  /** A name, or a link that also becomes the source link. */
  source(text: string | null | undefined): void {
    const t = Txt.line(this.raw(text), 300);
    if (t === '') return;
    const link = Txt.link(t);
    if (link !== null) this.sourceLink ??= link;
    else this.sourceName ??= t;
  }

  sourceUrl(text: string | null | undefined): void {
    const t = kotlinTrim(this.raw(text));
    if (t === '') return;
    const link = Txt.link(t);
    if (link !== null) this.sourceLink ??= link;
    else if (this.sourceName === null && !t.includes(':')) {
      const name = Txt.line(t, 300);
      this.sourceName = name === '' ? null : name;
    }
  }

  // ---- photos

  private photo(p: ImportedPhoto | null): void {
    if (p === null) this.warn(this.ctx.staging.full ? 'A photo was left out: there is no more room for photos in one import.' : RecipeBuilder.photoLost);
    else if (this.photos.length < this.lim.maxPhotosPerRecipe) this.photos.push(p);
    else this.warn(`It has more than ${this.lim.maxPhotosPerRecipe} photos. The rest were left out.`);
  }

  get photoCount(): number {
    return this.photos.length;
  }

  photoBase64(value: string | null | undefined): void {
    if (value != null && !kotlinIsBlank(value) && this.photos.length < this.lim.maxPhotosPerRecipe) this.photo(this.ctx.staging.base64(value));
  }

  /** Already stored by the caller; null = it could not be. */
  photoStored(p: ImportedPhoto | null): void {
    this.photo(p);
  }

  /** entry is a path that exists in zip. */
  photoEntry(zip: SafeZip, entry: string | null): void {
    this.photo(entry !== null && zip.isPhoto(entry) ? new ImportedPhoto(null, entry) : null);
  }

  /** An image value from a document: data: picture, web link, or (never opened) anything else. */
  image(value: string | null | undefined): void {
    const v = kotlinTrim(value ?? '');
    if (v === '') return;
    if (v.substring(0, 5).toLowerCase() === 'data:' || this.ctx.staging.isToken(v)) this.photoBase64(v);
    else {
      const link = Txt.link(v);
      if (link !== null) this.photoLink ??= link;
    }
  }

  build(): ImportedRecipe {
    if (this.titleText === '') {
      if (!this.hasBody) throw new ItemRejected('It has no name.');
      this.titleText = 'Untitled recipe';
      this.warn('It has no name.');
    }
    if (this.isEmpty) this.warn(this.notes.length === 0 && this.descriptionText === '' ? 'It has no ingredients or steps.' : 'It has no separate ingredients or steps.');
    const id = this.externalId === null ? null : kotlinTrim(this.externalId);
    return importedRecipe(this.label, this.format, this.titleText, {
      externalId: id !== null && id !== '' && !this.ctx.staging.mentionsToken(id) ? id.substring(0, 500) : null,
      description: this.descriptionText,
      ingredients: [...this.ingredients],
      steps: [...this.steps],
      servings: this.servingsN,
      yieldText: this.yieldText,
      prepMinutes: this.prep,
      cookMinutes: this.cook,
      totalMinutes: this.total,
      rating: this.ratingN,
      favorite: this.favorite,
      tags: [...this.tagMap.values()],
      notes: [...new Set(this.notes)].join('\n\n'),
      sourceName: this.sourceName,
      sourceUrl: this.sourceLink,
      photos: [...this.photos],
      photoLink: this.photos.length === 0 ? this.photoLink : null,
      warnings: [...this.warnings],
      needsReview: this.needsReview,
      recipeKeeper: this.recipeKeeper,
    });
  }
}
