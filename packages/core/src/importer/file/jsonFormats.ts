// Port of coquina_flutter lib/importer/file/json_formats.dart (Kotlin JsonFormats.kt): schema.org / RecipeSage,
// Paprika, Tandoor and Mealie recipes written as JSON.
import { KxArray, KxLiteral, KxNull, KxObject, type JsonElement } from '../../kotlin/jsonElement';
import { kotlinDoubleCompare, kotlinDoubleToInt, kotlinToDoubleOrNull, kotlinToIntOrNull } from '../../kotlin/numbers';
import { KotlinChar, kotlinIsBlank, kotlinLowercase, kotlinReplace, kotlinTrim, removeSuffix } from '../../kotlin/strings';
import { JsonLdExtractor, JsonLdPage } from '../jsonLd';
import { ZipContents, ZipFormatException, ZipLocalReader } from '../recipekeeper/zipContents';
import type { ImportedPhoto, ImportedRecipe, ImportFormat, ImportLimits } from './importModel';
import { BudgetStream, CountingStream, ImportRefused, ItemRejected, StopReading } from './importSafety';
import { ByteArrayInputStream, GZIPInputStream, StringReader, ZipException, isIOException, useStream, type InputStream } from './javaIo';
import { Jo, JsonDamaged, JsonPull } from './jsonPull';
import { RecipeBuilder, Sink, type Ctx } from './recipeBuilder';
import { TextSource, Txt } from './safeText';
import type { SafeZip } from './safeZip';

const LIST_KEYS = new Set(['recipes', 'itemListElement']);
const CAMEL = /([A-Z])/g;
const MAX_TANDOOR_JSON = 4 * 2 ** 20;
const MEALIE_PATH = /^(?:[^/]{1,200}\/)?recipes\/([^/]{1,300})\/([^/]{1,300})\.json$/;

const has = (o: KxObject, k: string): boolean => o.content.has(k);
const isPrim = (v: JsonElement | null | undefined): v is KxLiteral | KxNull => v instanceof KxLiteral || v instanceof KxNull;
const base = (n: string): string => n.substring(n.lastIndexOf('/') + 1);
const dirOf = (n: string): string => (n.lastIndexOf('/') < 0 ? '' : n.substring(0, n.lastIndexOf('/')));
const startsWithIgnoreCase = (s: string, p: string): boolean => s.length >= p.length && s.substring(0, p.length).toLowerCase() === p.toLowerCase();

/** Kotlin sortedBy (stable). */
function sortedBy<T>(xs: readonly T[], keyOf: (x: T) => number): T[] {
  return xs
    .map((x, i) => [x, keyOf(x), i] as const)
    .sort((a, b) => kotlinDoubleCompare(a[1], b[1]) || a[2] - b[2])
    .map((t) => t[0]);
}

const titleOf = (el: JsonElement): string | null => (el instanceof KxObject ? Jo.text(el, ['name', 'title']) : null);

function nameOrUrl(o: KxObject, key: string): string | null {
  const v = Jo.any(o, [key]);
  if (v !== null && isPrim(v)) return v.content;
  if (v instanceof KxObject) return Jo.text(v, ['url', '@id']);
  return null;
}

function nutrition(n: KxObject | null, b: RecipeBuilder): void {
  const parts: string[] = [];
  if (n !== null) {
    for (const [k, v] of n.content) {
      if (k.startsWith('@') || k === 'id' || k === 'recipe_id') continue;
      if (v instanceof KxLiteral && !kotlinIsBlank(v.content) && v.content.length < 80) {
        parts.push(`${kotlinLowercase(kotlinReplace(removeSuffix(k, 'Content').replaceAll('_', ' '), CAMEL, ' $1'))} ${v.content}`);
      }
    }
  }
  if (parts.length > 0) b.fact('Nutrition', parts.slice(0, 20).join(' · '));
}

function images(el: JsonElement | null, ids: ReadonlyMap<string, KxObject>, depth: number): string[] {
  if (depth > 4) return [];
  if (el instanceof KxLiteral && el.isString) return [el.content];
  if (el instanceof KxArray) return el.content.flatMap((it) => images(it, ids, depth + 1));
  if (el instanceof KxObject) {
    const id = Jo.text(el, ['@id']);
    const target = (id === null ? undefined : ids.get(id)) ?? el;
    const url = Jo.text(target, ['url', 'contentUrl']);
    return url === null ? [] : [url];
  }
  return [];
}

function schemaOrgOne(o: KxObject, page: JsonLdPage, b: RecipeBuilder, sage: boolean): void {
  const e = JsonLdExtractor.read(o, page, '');
  b.titleOf(e.title);
  b.descriptionOf(e.description);
  b.sectioned(e.ingredients, sage ? 'brackets' : 'colon', null, (t, s) => b.ingredient(t, s));
  for (let i = 0; i < e.steps.length; i++) b.step(e.steps[i], i < e.stepSections.length ? e.stepSections[i] : null);
  b.time('prep', Jo.text(o, ['prepTime']));
  b.time('cook', Jo.text(o, ['cookTime']));
  b.time('total', Jo.text(o, ['totalTime']));
  for (const it of Jo.texts(o, ['recipeYield', 'yield'])) b.yields(it);
  for (const it of Jo.texts(o, ['recipeCategory'])) b.tagList(it);
  for (const it of Jo.texts(o, ['recipeCuisine'])) b.tagList(it);
  for (const it of Jo.texts(o, ['keywords'])) b.tagList(it);
  for (const it of images(Jo.any(o, ['image', 'thumbnailUrl']), page.ids, 0)) b.image(it);
  b.sourceUrl(Jo.text(o, ['url']));
  b.sourceUrl(nameOrUrl(o, 'isBasedOn'));
  if (sage) {
    b.externalId = Jo.text(o, ['identifier']);
    b.source(Jo.text(o, ['creditText']));
    // In a RecipeSage file this is the owner's own rating; in any other it is the public's and is not theirs.
    const r = Jo.any(o, ['aggregateRating']);
    if (r instanceof KxObject) {
      const best = Jo.text(r, ['bestRating']);
      const outOf = best === null ? null : kotlinToIntOrNull(best);
      b.rating(Jo.text(r, ['ratingValue']), outOf !== null && outOf >= 1 && outOf <= 100 ? outOf : 5);
    }
    for (const c of Jo.objects(o, ['comment'])) if (Jo.text(c, ['name']) === 'Author Notes') b.note(Jo.text(c, ['text']));
  } else {
    b.externalId = null;
    b.source(e.publisherName);
    const author = Jo.any(o, ['author']);
    if (author instanceof KxArray && author.content.length > 0) {
      const it = author.content[0]!;
      b.source(isPrim(it) ? it.content : it instanceof KxObject ? Jo.text(it, ['name']) : null);
    }
    b.source(Jo.nameOf(o, 'author'));
    b.note(Jo.text(o, ['recipeNotes', 'notes']));
  }
  const n = Jo.any(o, ['nutrition']);
  nutrition(n instanceof KxObject ? n : null, b);
}

const orderOf = (o: KxObject): number => {
  const t = Jo.text(o, ['order']);
  return (t === null ? null : kotlinToDoubleOrNull(t)) ?? 0.0;
};

const whole = (s: string | null): number | null => {
  const v = s === null ? null : kotlinToDoubleOrNull(s);
  return v !== null && v >= 1.0 && v <= 1e6 ? kotlinDoubleToInt(v) : null;
};

const isImageName = (name: string): boolean => {
  const b = kotlinLowercase(base(name));
  return b.startsWith('image.') && !b.endsWith('.json');
};

/** BudgetStream on one entry of an inner zip, fed as the entry inflates. */
class InnerBudget {
  private total = 0;
  constructor(
    private readonly sink: Sink,
    private readonly limits: ImportLimits,
    private readonly max: number,
  ) {}
  count(n: number, packed: number): void {
    if (n <= 0) return;
    this.sink.ctx.budget.check();
    this.total += n;
    this.sink.ctx.budget.spend(n);
    if (this.total > this.max) throw new ItemRejected('It is too big.');
    if (this.total > this.limits.ratioFloorBytes && Math.trunc(this.total / (packed < 1 ? 1 : packed)) > this.limits.maxRatio) throw new ImportRefused('LIMIT', 'compression ratio');
  }
}

export const JsonFormats = {
  /** What one JSON object is, by its own fields; null when it is no recipe we know. */
  kindOf(o: KxObject): ImportFormat | null {
    if (has(o, '@type')) return JsonLdExtractor.allRecipes(o).length > 0 ? 'SCHEMA_ORG' : null;
    if (o.content.get('steps') instanceof KxArray && has(o, 'working_time')) return 'TANDOOR';
    if (Jo.text(o, ['slug']) !== null && Jo.any(o, ['recipe_ingredient', 'recipeIngredient']) !== null) return 'MEALIE';
    if (Jo.text(o, ['slug']) !== null && o.content.get('ingredients') instanceof KxArray && o.content.get('directions') instanceof KxArray) return 'MEALIE';
    if (Jo.isString(o, 'name') && (Jo.isString(o, 'ingredients') || Jo.isString(o, 'directions'))) return 'PAPRIKA';
    if (Jo.isString(o, 'name') && has(o, 'recipeIngredient')) return 'SCHEMA_ORG';
    if (JsonLdExtractor.allRecipes(o).length > 0) return 'SCHEMA_ORG';
    return null;
  },

  /** A .json / .jsonld file of any of the shapes. Returns the format of what it found, or null for nothing. */
  file(src: TextSource, sink: Sink): ImportFormat | null {
    return useStream(src.reader(), (r) => {
      const json = new JsonPull(r, sink.ctx.limits, sink.ctx.staging);
      let found: ImportFormat | null = null;
      const one = (el: JsonElement, trouble: string | null, sage: boolean): void => {
        const before = sink.recipes.length;
        const label = sink.nextLabel();
        sink.guard(
          () => titleOf(el) ?? label,
          () => {
            const format = JsonFormats.node(el, sink, label, sage, trouble);
            found ??= format;
          },
        );
        if (trouble !== null && sink.recipes.length === before && sink.skipped[sink.skipped.length - 1]?.reason !== trouble) sink.skip(titleOf(el) ?? label, trouble);
      };
      try {
        const c = json.peekChar();
        if (c === '[') {
          json.array(() => {
            const el = json.element();
            one(el, json.trouble, false);
          });
        } else if (c === '{') {
          const rest = new Map<string, JsonElement>();
          let trouble: string | null = null;
          json.obj((key) => {
            if (LIST_KEYS.has(key) && json.peekChar() === '[') {
              json.array(() => {
                const el = json.element();
                one(el, json.trouble, key === 'recipes');
              });
            } else if (rest.size >= 10000) json.skip();
            else {
              rest.set(key, json.element(false));
              trouble ??= json.trouble;
            }
          });
          if (sink.recipes.length === 0) one(new KxObject(rest), trouble, false);
        } else return null;
      } catch (e) {
        if (!(e instanceof JsonDamaged)) throw e;
        if (sink.recipes.length === 0) throw e;
        sink.warn(`The file is damaged after recipe ${sink.recipes.length}, so anything later is missing.`);
      }
      return found;
    });
  },

  /** Adds the recipe(s) in el to sink. */
  node(el: JsonElement, sink: Sink, label: string, sage: boolean, trouble: string | null): ImportFormat | null {
    const o = el instanceof KxObject ? el : null;
    const kind = o !== null ? JsonFormats.kindOf(o) : JsonLdExtractor.allRecipes(el).length > 0 ? 'SCHEMA_ORG' : null;
    switch (kind) {
      case 'TANDOOR':
        sink.add(JsonFormats.tandoor(o!, sink.ctx, label, trouble).build());
        break;
      case 'MEALIE':
        sink.add(JsonFormats.mealie(o!, sink.ctx, label, trouble).build());
        break;
      case 'PAPRIKA':
        sink.add(JsonFormats.paprika(o!, sink.ctx, label, trouble));
        break;
      case 'SCHEMA_ORG': {
        const format: ImportFormat = sage && o !== null && has(o, '@type') ? 'RECIPE_SAGE' : 'SCHEMA_ORG';
        JsonFormats.schemaOrg([el], sink, label, format, trouble);
        return format;
      }
      default:
        break;
    }
    return kind;
  },

  /** Every recipe in roots (one document's blocks: ids may point across them). */
  schemaOrg(roots: readonly JsonElement[], sink: Sink, label: string, format: ImportFormat, trouble: string | null = null): void {
    let all: KxObject[] = roots.flatMap((r) => JsonLdExtractor.allRecipes(r));
    if (all.length === 0) all = roots.filter((r): r is KxObject => r instanceof KxObject && Jo.isString(r, 'name') && has(r, 'recipeIngredient') && !has(r, 'slug'));
    const page = new JsonLdPage(roots, sink.ctx.work());
    for (let i = 0; i < all.length; i++) {
      const o = all[i]!;
      sink.ctx.budget.check();
      // Recipes left out count too, or a page of nameless ones would never end.
      if (i >= sink.ctx.limits.maxRecipes) throw new StopReading(sink.tooMany());
      const key = i === 0 ? label : `${label}.${i}`;
      sink.guardKeepingBlobs(
        () => Jo.text(o, ['name']) ?? key,
        () => {
          const b = new RecipeBuilder(sink.ctx, format, key);
          if (trouble !== null) b.warn(trouble);
          schemaOrgOne(o, page, b, format === 'RECIPE_SAGE');
          if (b.title !== '' || b.hasBody) sink.add(b.build());
          else sink.skip(key, 'It has no name.');
        },
      );
    }
  },

  paprika(o: KxObject, ctx: Ctx, label: string, trouble: string | null): ImportedRecipe {
    const b = new RecipeBuilder(ctx, 'PAPRIKA', label);
    if (trouble !== null) b.warn(trouble);
    b.externalId = Jo.text(o, ['uid']);
    b.titleOf(Jo.text(o, ['name']));
    b.descriptionOf(Jo.text(o, ['description']));
    b.ingredientBlock(Jo.text(o, ['ingredients']), 'colon');
    b.stepBlock(Jo.text(o, ['directions']), 'colonOrCaps');
    b.servings(Jo.text(o, ['servings']));
    b.time('prep', Jo.text(o, ['prep_time']));
    b.time('cook', Jo.text(o, ['cook_time']));
    b.time('total', Jo.text(o, ['total_time']));
    b.rating(Jo.text(o, ['rating']));
    b.favorite = Jo.flag(o, 'on_favorites');
    for (const it of Jo.texts(o, ['categories'])) b.tag(it);
    b.note(Jo.text(o, ['notes']));
    b.fact('Difficulty', Jo.text(o, ['difficulty']));
    b.fact('Nutrition', Jo.text(o, ['nutritional_info']));
    b.source(Jo.text(o, ['source']));
    b.sourceUrl(Jo.text(o, ['source_url']));
    const many = Jo.objects(o, ['photos'])
      .map((it) => Jo.text(it, ['data']))
      .filter((d): d is string => d !== null);
    if (many.length > 0) for (const d of many) b.photoBase64(d);
    else b.photoBase64(Jo.text(o, ['photo_data']));
    b.image(Jo.text(o, ['image_url']));
    return b.build();
  },

  /** One gzip layer, then one JSON object. */
  paprikaGzip(open: () => InputStream, sink: Sink, name: string): void {
    const label = sink.nextLabel();
    const b0 = base(name);
    const at = b0.lastIndexOf('.paprikarecipe');
    const shown = at < 0 ? b0 : b0.substring(0, at);
    sink.guard(
      () => (shown === '' ? label : shown),
      () => {
        const lim = sink.ctx.limits;
        const src = new TextSource(() => {
          const counted = new CountingStream(open());
          return new BudgetStream(new GZIPInputStream(counted), sink.ctx.budget, lim, lim.maxPaprikaEntryBytes, () => counted.count);
        });
        useStream(src.reader(), (r) => {
          const json = new JsonPull(r, lim, sink.ctx.staging);
          if (json.peekChar() !== '{') throw new ItemRejected('It is not a Paprika recipe.');
          const o = json.element() as KxObject;
          if (!Jo.isString(o, 'name') || !(has(o, 'ingredients') || has(o, 'directions'))) throw new ItemRejected('It is not a Paprika recipe.');
          sink.add(JsonFormats.paprika(o, sink.ctx, label, json.trouble));
        });
      },
    );
  },

  tandoor(o: KxObject, ctx: Ctx, label: string, trouble: string | null): RecipeBuilder {
    const b = new RecipeBuilder(ctx, 'TANDOOR', label);
    if (trouble !== null) b.warn(trouble);
    b.titleOf(Jo.text(o, ['name']));
    b.descriptionOf(Jo.text(o, ['description']));
    for (const it of Jo.texts(o, ['keywords'])) b.tag(it);
    b.minutes('prep', whole(Jo.text(o, ['working_time'])));
    b.minutes('cook', whole(Jo.text(o, ['waiting_time'])));
    const unit = Jo.text(o, ['servings_text']) ?? '';
    const n = Txt.number(Jo.text(o, ['servings']));
    b.servings(kotlinIsBlank(unit) ? n : `${n} ${unit}`);
    b.sourceUrl(Jo.text(o, ['source_url']));
    for (const s of sortedBy(Jo.objects(o, ['steps']), orderOf)) {
      const section = Jo.text(s, ['name']);
      let sub = section;
      for (const i of sortedBy(Jo.objects(s, ['ingredients']), orderOf)) {
        if (Jo.flag(i, 'is_header')) {
          sub = Jo.text(i, ['note']);
          continue;
        }
        const number = Txt.number(Jo.text(i, ['amount']));
        const amount = Jo.flag(i, 'no_amount') ? '' : number === '0' ? '' : number;
        const unitName = Jo.flag(i, 'no_amount') ? '' : (Jo.nameOf(i, 'unit') ?? '');
        const note = kotlinTrim(Jo.text(i, ['note']) ?? '');
        const line = [amount, unitName, Jo.nameOf(i, 'food') ?? ''].filter((it) => !kotlinIsBlank(it)).join(' ');
        b.ingredient(line === '' ? note : note === '' ? line : `${line}, ${note}`, sub);
      }
      b.stepBlock(Jo.text(s, ['instruction']), 'none', section);
    }
    const nu = Jo.any(o, ['nutrition']);
    nutrition(nu instanceof KxObject ? nu : null, b);
    return b;
  },

  /** Outer zip of one zip per recipe, or the recipe's own zip. */
  tandoorZip(zip: SafeZip, inner: readonly string[], sink: Sink): void {
    for (const name of zip.names.filter((it) => base(it) === 'recipe.json')) {
      const label = sink.nextLabel();
      sink.guard(
        () => label,
        () => {
          const [o, trouble] = JsonFormats.readObject(new TextSource(() => zip.open(name)), sink);
          if (JsonFormats.kindOf(o) !== 'TANDOOR') throw new ItemRejected('It is not a Tandoor recipe.');
          const b = JsonFormats.tandoor(o, sink.ctx, label, trouble);
          const dir = dirOf(name);
          for (const it of zip.names) {
            if (dirOf(it) === dir && isImageName(it)) {
              b.photoEntry(zip, it);
              break;
            }
          }
          sink.add(b.build());
        },
      );
    }
    for (const name of inner) {
      const label = sink.nextLabel();
      sink.guard(
        () => base(name),
        () => JsonFormats.tandoorInner(zip, name, sink, label),
      );
    }
  },

  /** The inner zip's bytes are read first (through the same budget and the outer entry's own limit), then walked
   * entry by entry the way ZipInputStream walks them; every inflated byte goes through the budget as it comes out. */
  tandoorInner(zip: SafeZip, name: string, sink: Sink, label: string): void {
    const lim = sink.ctx.limits;
    const bytes = useStream(zip.open(name, lim.maxEntryBytes), (it) => {
      const chunks: Uint8Array[] = [];
      let total = 0;
      const buf = new Uint8Array(32 * 1024);
      for (;;) {
        const n = it.read(buf, 0, buf.length);
        if (n < 0) break;
        chunks.push(buf.slice(0, n));
        total += n;
      }
      const out = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.length;
      }
      return out;
    });
    let json: [KxObject, string | null] | null = null;
    let photo: ImportedPhoto | null = null;
    let photoSeen = false;
    const z = new ZipLocalReader(bytes);
    try {
      for (;;) {
        const e = z.nextEntry();
        if (e === null) break;
        sink.ctx.budget.entry();
        const entryName = ZipContents.safeName(e.name);
        if (entryName === null) throw new ItemRejected("Its zip has files in places it shouldn't.");
        // Even a skipped entry is unpacked to get past it, so every byte goes through the budget.
        const count = new InnerBudget(sink, lim, lim.maxEntryBytes);
        const data = z.readData(e, (n, packed) => count.count(n, packed));
        if (e.isDirectory) {
          // nothing
        } else if (base(entryName) === 'recipe.json' && json === null) {
          if (data.length > MAX_TANDOOR_JSON) throw new ItemRejected('It is too big.');
          json = JsonFormats.readObject(new TextSource(() => new ByteArrayInputStream(data)), sink);
        } else if (isImageName(entryName) && !photoSeen) {
          photoSeen = true;
          photo = sink.ctx.staging.store(new ByteArrayInputStream(data));
        }
      }
    } catch (e) {
      if (e instanceof ZipFormatException) throw new ZipException(e.message);
      throw e;
    }
    if (json === null) throw new ItemRejected('It has no recipe.json.');
    if (JsonFormats.kindOf(json[0]) !== 'TANDOOR') throw new ItemRejected('It is not a Tandoor recipe.');
    const b = JsonFormats.tandoor(json[0], sink.ctx, label, json[1]);
    if (photoSeen) b.photoStored(photo);
    sink.add(b.build());
  },

  readObject(src: TextSource, sink: Sink): [KxObject, string | null] {
    return useStream(src.reader(), (r) => {
      const json = new JsonPull(r, sink.ctx.limits, sink.ctx.staging);
      if (json.peekChar() !== '{') throw new ItemRejected(Sink.unreadable);
      try {
        return [json.element() as KxObject, json.trouble];
      } catch (e) {
        if (e instanceof JsonDamaged) throw new ItemRejected('It is damaged.');
        throw e;
      }
    });
  },

  mealie(o: KxObject, ctx: Ctx, label: string, trouble: string | null): RecipeBuilder {
    const b = new RecipeBuilder(ctx, 'MEALIE', label);
    if (trouble !== null) b.warn(trouble);
    b.externalId = Jo.text(o, ['id', '_id']);
    b.titleOf(Jo.text(o, ['name', 'title']));
    b.descriptionOf(Jo.text(o, ['description']));
    for (const i of Jo.items(o, ['recipe_ingredient', 'recipeIngredient', 'ingredients'])) {
      if (isPrim(i)) {
        if (!(i instanceof KxNull)) b.ingredient(i.content);
        continue;
      }
      if (!(i instanceof KxObject)) continue;
      const title = Jo.text(i, ['title']);
      if (title !== null && !kotlinIsBlank(title)) b.section = title;
      const display = Jo.text(i, ['display']);
      b.ingredient(
        display !== null && !kotlinIsBlank(display)
          ? display
          : JsonFormats.mealieLine(Jo.text(i, ['quantity']), Jo.nameOf(i, 'unit'), Jo.nameOf(i, 'food'), Jo.text(i, ['note']), Jo.text(i, ['original_text', 'originalText']), b),
        b.section,
      );
    }
    b.section = null;
    for (const s of Jo.items(o, ['recipe_instructions', 'recipeInstructions', 'directions'])) {
      if (isPrim(s)) {
        if (!(s instanceof KxNull)) b.stepBlock(s.content, 'none');
        continue;
      }
      if (!(s instanceof KxObject)) continue;
      const title = Jo.text(s, ['title']);
      if (title !== null && !kotlinIsBlank(title)) b.section = title;
      b.step(JsonFormats.joined(Jo.text(s, ['summary']), Jo.text(s, ['text'])), b.section);
    }
    const people = Txt.number(Jo.text(o, ['recipe_servings', 'recipeServings']));
    if (people !== '' && people !== '0') b.servings(people);
    const qn = Txt.number(Jo.text(o, ['recipe_yield_quantity', 'recipeYieldQuantity']));
    const q = qn === '0' ? '' : qn;
    b.yields([q, Jo.text(o, ['recipe_yield', 'recipeYield']) ?? ''].filter((it) => !kotlinIsBlank(it)).join(' '));
    b.time('prep', Jo.text(o, ['prep_time', 'prepTime']));
    b.time('cook', Jo.text(o, ['perform_time', 'performTime', 'cook_time', 'cookTime']));
    b.time('total', Jo.text(o, ['total_time', 'totalTime']));
    for (const it of Jo.texts(o, ['recipe_category', 'recipeCategory'])) b.tag(it);
    for (const it of Jo.texts(o, ['tags'])) b.tag(it);
    b.rating(Jo.text(o, ['rating']));
    b.sourceUrl(Jo.text(o, ['org_url', 'orgURL', 'orgUrl']));
    for (const n of Jo.objects(o, ['notes'])) b.note(JsonFormats.joined(Jo.text(n, ['title']), Jo.text(n, ['text']), ': '));
    const nu = Jo.any(o, ['nutrition']);
    nutrition(nu instanceof KxObject ? nu : null, b);
    return b;
  },

  joined(a: string | null, c: string | null, sep = ' '): string {
    const x = kotlinTrim(a ?? '');
    const y = kotlinTrim(c ?? '');
    if (x === '' || x === y) return y;
    if (y === '') return x;
    return x + sep + y;
  },

  mealieLine(quantity: string | null, unit: string | null, food: string | null, note: string | null, original: string | null, b: RecipeBuilder): string {
    const qn = Txt.number(quantity);
    const q = qn === '0' ? '' : qn;
    const n = kotlinTrim(note ?? '');
    if ((unit === null || kotlinIsBlank(unit)) && (food === null || kotlinIsBlank(food))) {
      // Not split up in Mealie: the whole line is the note, and its quantity may only be a default.
      const o = original === null ? null : kotlinTrim(original);
      if (o !== null && o !== '' && (n === '' || o.includes(n))) return o;
      if (q === '' || (n !== '' && KotlinChar.isDigit(n.charCodeAt(0)))) return n;
      b.warn('Check the amounts: some had no food beside them.');
      return q === '1' ? n : `${q} ${n}`;
    }
    const line = [q, unit ?? '', food ?? ''].filter((it) => !kotlinIsBlank(it)).join(' ');
    return n === '' ? line : `${line}, ${n}`;
  },

  mealieEntries(zip: SafeZip): string[] {
    return zip.names.filter((it) => MEALIE_PATH.test(it));
  },

  mealieZip(zip: SafeZip, names: readonly string[], sink: Sink): void {
    for (const name of names) {
      const label = sink.nextLabel();
      sink.guard(
        () => removeSuffix(base(name), '.json'),
        () => {
          const [o, trouble] = JsonFormats.readObject(new TextSource(() => zip.open(name)), sink);
          if (JsonFormats.kindOf(o) !== 'MEALIE') throw new ItemRejected('It is not a Mealie recipe.');
          const b = JsonFormats.mealie(o, sink.ctx, label, trouble);
          const image = JsonFormats.imageIn(zip, `${dirOf(name)}/images/`);
          if (image !== null) b.photoEntry(zip, image);
          sink.add(b.build());
        },
      );
    }
  },

  /** original.* first, then the smaller copies. */
  imageIn(zip: SafeZip, dir: string): string | null {
    const found = zip.names
      .filter((it) => startsWithIgnoreCase(it, dir) && !it.substring(dir.length).includes('/'))
      .filter((it) => {
        const n = kotlinLowercase(base(it));
        return n.startsWith('original.') || n.startsWith('min-original.');
      });
    return sortedBy(found, (it) => base(it).length)[0] ?? null;
  },
};

/** Kotlin readTree: a whole JSON document as one tree, or null when it is damaged. */
export function readTree(text: string, ctx: Ctx): JsonElement | null {
  try {
    return new JsonPull(new StringReader(text), ctx.limits, ctx.staging).element();
  } catch (e) {
    if (isIOException(e)) return null;
    throw e;
  }
}
