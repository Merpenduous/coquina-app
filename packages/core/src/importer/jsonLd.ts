// Port of coquina_flutter lib/importer/json_ld_extractor.dart (Kotlin JsonLdExtractor.kt): schema.org Recipe in
// `<script type="application/ld+json">`, including @graph, nested entities and @id references.
import { KxArray, KxLiteral, KxNull, KxObject, type JsonElement } from '../kotlin/jsonElement';
import { kotlinDoubleToInt } from '../kotlin/numbers';
import { javaStringHash, KotlinChar, kotlinIsBlank, kotlinLowercase, kotlinTake, kotlinTrim, removePrefix, removeSuffix, trimEndChars } from '../kotlin/strings';
import { J, type JDocument } from './jsoup';
import { parseLenientJson } from './lenientJson';
import { TextUtils, type TextYield } from './textUtils';
import { extracted, Work, type Extracted } from './work';

const MAX_DEPTH = 10;
const SECTION_CHILDREN = new Set(['itemListElement', 'steps', 'text', 'item']);
/** Far above any recipe. */
const MAX_STEPS = 2000;
const MAX_STEP_NODES = 20000;
const PREFERRED = ['@graph', 'mainEntity', 'mainEntityOfPage', 'about', 'itemListElement', 'item'];

const isPrimitive = (e: JsonElement | undefined): e is KxLiteral | KxNull => e instanceof KxLiteral || e instanceof KxNull;

function parseBlock(raw: string): JsonElement | null {
  let s = kotlinTrim(raw);
  s = kotlinTrim(removeSuffix(removePrefix(s, '<!--'), '-->'));
  s = kotlinTrim(removePrefix(removePrefix(s, '//<![CDATA['), '<![CDATA['));
  s = kotlinTrim(removeSuffix(removeSuffix(s, '//]]>'), ']]>'));
  if (s === '') return null;
  try {
    return parseLenientJson(s);
  } catch {
    // Raw newlines/tabs inside strings are a common breakage; whitespace is legal everywhere else.
    try {
      return parseLenientJson(s.replace(/[\r\n\t]/g, ' '));
    } catch {
      return null;
    }
  }
}

function indexIds(el: JsonElement, out: Map<string, KxObject>, depth: number): void {
  if (depth > MAX_DEPTH) return;
  if (el instanceof KxObject) {
    const id = str(el, '@id');
    if (id !== null && [...el.content.keys()].some((it) => it !== '@id') && !out.has(id)) out.set(id, el);
    for (const v of el.content.values()) indexIds(v, out, depth + 1);
  } else if (el instanceof KxArray) {
    for (const v of el.content) indexIds(v, out, depth + 1);
  }
}

const normaliseType = (t: string): string => removePrefix(removePrefix(removePrefix(kotlinLowercase(kotlinTrim(t)), 'http://schema.org/'), 'https://schema.org/'), 'schema:');

function types(o: KxObject): string[] {
  const t = o.get('@type');
  if (isPrimitive(t)) return [normaliseType(t.content)];
  if (t instanceof KxArray) return t.content.filter(isPrimitive).map((it) => normaliseType(it.content));
  return [];
}

const isType = (o: KxObject, name: string): boolean => types(o).includes(name);

/** Breadth-first so a top-level Recipe wins over one buried in a list of related recipes. */
function findRecipe(root: JsonElement): KxObject | null {
  const queue: [JsonElement, number][] = [[root, 0]];
  for (let qi = 0; qi < queue.length; qi++) {
    const [el, depth] = queue[qi]!;
    if (depth > MAX_DEPTH) continue;
    if (el instanceof KxObject) {
      if (isType(el, 'recipe')) return el;
      for (const k of PREFERRED) {
        const v = el.get(k);
        if (v !== undefined) queue.push([v, depth + 1]);
      }
      for (const [k, v] of el.content) if (!PREFERRED.includes(k) && (v instanceof KxObject || v instanceof KxArray)) queue.push([v, depth + 1]);
    } else if (el instanceof KxArray) {
      for (const it of el.content) queue.push([it, depth + 1]);
    }
  }
  return null;
}

/** `{"@id": "#primaryimage"}` -> the full node, when the page defines it elsewhere. */
function deref(o: KxObject, ids: ReadonlyMap<string, KxObject>): KxObject {
  if ([...o.content.keys()].every((it) => it === '@id')) {
    const id = str(o, '@id');
    if (id !== null) {
      const found = ids.get(id);
      if (found !== undefined) return found;
    }
  }
  return o;
}

function str(o: KxObject, key: string): string | null {
  const v = o.get(key);
  return v instanceof KxLiteral && v.isString ? v.content : null;
}

/** A string value, or the first string in an array, or a number as text. */
function text(o: KxObject, key: string): string | null {
  const v = o.get(key);
  if (v === undefined || v instanceof KxNull) return null;
  if (v instanceof KxLiteral) return kotlinIsBlank(v.content) ? null : v.content;
  if (v instanceof KxArray) {
    for (const it of v.content) if (it instanceof KxLiteral && !kotlinIsBlank(it.content)) return it.content;
    return null;
  }
  return text(v, '@value') ?? text(v, 'name');
}

/** Every string under el, flattening arrays; numbers become text; objects contribute their name/text. */
function strings(el: JsonElement | undefined): string[] {
  if (el === undefined || el instanceof KxNull) return [];
  if (el instanceof KxLiteral) return kotlinIsBlank(el.content) ? [] : [el.content];
  if (el instanceof KxArray) return el.content.flatMap(strings);
  const s = text(el, 'text') ?? text(el, 'name');
  return s === null ? [] : [s];
}

function intOf(el: JsonElement | undefined): number | null {
  if (el instanceof KxLiteral) {
    const digits = [...el.content].filter((ch) => KotlinChar.isDigit(ch.charCodeAt(0)) || ch === '.').join('');
    if (!/^(\d+\.?\d*|\.\d+)$/.test(digits)) return null;
    return kotlinDoubleToInt(Number(digits));
  }
  if (el instanceof KxObject) return intOf(el.get('value'));
  return null;
}

function readImage(el: JsonElement | undefined, ids: ReadonlyMap<string, KxObject>, pageUrl: string): string | null {
  const candidates: [string, number | null][] = [];
  const collect = (e: JsonElement | undefined, depth: number): void => {
    if (e === undefined || depth > 4) return;
    if (e instanceof KxLiteral) {
      if (e.isString) candidates.push([e.content, null]);
    } else if (e instanceof KxArray) {
      for (const it of e.content) collect(it, depth + 1);
    } else if (e instanceof KxObject) {
      const o = deref(e, ids);
      const url = text(o, 'url') ?? text(o, 'contentUrl');
      if (url !== null) candidates.push([url, intOf(o.get('width'))]);
    }
  };
  collect(el, 0);
  const resolved: [string, number | null][] = [];
  for (const [url, width] of candidates) {
    const u = TextUtils.resolveUrl(url, pageUrl);
    if (u !== null) resolved.push([u, width]);
  }
  if (resolved.length === 0) return null;
  let widest: [string, number] | null = null;
  for (const [u, w] of resolved) if (w !== null && (widest === null || w > widest[1])) widest = [u, w]; // Kotlin maxByOrNull: the first max
  return widest?.[0] ?? resolved[0]![0];
}

function readYield(el: JsonElement | undefined): TextYield {
  const values = strings(el);
  if (values.length === 0) return { servings: null, yieldText: null };
  const parsed = values.map((v) => TextUtils.yieldOf(v));
  return { servings: parsed.map((it) => it.servings).find((x) => x !== null) ?? null, yieldText: parsed.map((it) => it.yieldText).find((x) => x !== null) ?? null };
}

function publisherName(r: KxObject, page: JsonLdPage): string | null {
  const ids = page.ids;
  const pub = r.get('publisher') ?? r.get('sourceOrganization');
  let fromPublisher: string | null = null;
  if (pub instanceof KxObject) fromPublisher = text(deref(pub, ids), 'name');
  else if (pub instanceof KxArray) fromPublisher = pub.content.filter((x): x is KxObject => x instanceof KxObject).map((o) => text(deref(o, ids), 'name')).find((x) => x !== null) ?? null;
  else if (pub instanceof KxLiteral) fromPublisher = pub.isString && ids.has(pub.content) ? text(ids.get(pub.content)!, 'name') : null;
  if (fromPublisher !== null && !kotlinIsBlank(fromPublisher)) return TextUtils.clean(fromPublisher);
  return page.site;
}

/** The order a java.util.HashMap<String, V> built by inserting keys (in this order, no removals) iterates them. */
export function javaHashMapOrder(keys: readonly string[]): string[] {
  let capacity = 16;
  while (keys.length > Math.trunc((capacity * 3) / 4)) capacity *= 2;
  const bucket = (k: string): number => {
    const h = javaStringHash(k) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) & (capacity - 1);
  };
  const buckets = keys.map(bucket);
  return keys.map((_, i) => i).sort((a, b) => buckets[a]! - buckets[b]! || a - b).map((i) => keys[i]!);
}

/** Kotlin JsonLdExtractor.Page: one document's blocks; ids may point across them. */
export class JsonLdPage {
  readonly ids = new Map<string, KxObject>();
  private siteRead = false;
  private siteName: string | null = null;

  constructor(readonly roots: readonly JsonElement[], readonly work: Work = new Work()) {
    for (const r of roots) indexIds(r, this.ids, 0);
  }

  /** Yoast-style graphs name the site in a WebSite node. Looked for once, however many recipes there are. */
  get site(): string | null {
    if (this.siteRead) return this.siteName;
    this.siteRead = true;
    let o: KxObject | null = null;
    for (const k of javaHashMapOrder([...this.ids.keys()])) {
      if (isType(this.ids.get(k)!, 'website')) {
        o = this.ids.get(k)!;
        break;
      }
    }
    if (o === null) o = (this.roots.find((r) => r instanceof KxObject && isType(r, 'website')) as KxObject | undefined) ?? null;
    const name = o === null ? null : text(o, 'name');
    const cleaned = name === null ? null : TextUtils.clean(name);
    this.siteName = cleaned === null || cleaned === '' ? null : cleaned;
    return this.siteName;
  }
}

/** The instructions of one recipe. An id may name the list it is in, so the way down and the total are both bounded. */
class Walk {
  readonly steps: string[] = [];
  readonly sections: (string | null)[] = [];
  private readonly path: KxObject[] = [];
  private seen = 0;

  constructor(private readonly ids: ReadonlyMap<string, KxObject>, private readonly work: Work) {}

  read(el: JsonElement | undefined, section: string | null, depth: number): void {
    if (el === undefined || el instanceof KxNull || depth > MAX_DEPTH || ++this.seen > MAX_STEP_NODES || this.steps.length >= MAX_STEPS) return;
    this.work.spend();
    const add = (t: string): void => {
      if (t !== '' && this.steps.length < MAX_STEPS) {
        this.steps.push(t);
        this.sections.push(section);
      }
    };
    if (el instanceof KxLiteral) {
      if (el.isString) {
        this.work.spend(el.content.length);
        TextUtils.splitInstructions(el.content).forEach(add);
      }
    } else if (el instanceof KxArray) {
      let current = section;
      let open: string | null = null; // a heading nothing has followed yet
      for (const item of el.content) {
        // RecipeSage writes a heading as a HowToSection with nothing in it; it labels the steps after it.
        const heading = item instanceof KxObject && isType(item, 'howtosection') && ![...item.content.keys()].some((k) => SECTION_CHILDREN.has(k)) ? item : null;
        if (heading !== null) {
          const name = trimEndChars(TextUtils.clean(text(heading, 'name')), ':');
          const joined = kotlinTake([...(open !== null ? [open] : []), ...(name !== '' ? [name] : [])].join(': '), 300);
          current = joined === '' ? section : joined;
          open = name !== '' ? current : null;
        } else {
          open = null;
          this.read(item, current, depth + 1);
          if (this.seen > MAX_STEP_NODES || this.steps.length >= MAX_STEPS) break;
        }
      }
    } else if (el instanceof KxObject) {
      const o = deref(el, this.ids);
      if (this.path.includes(o)) return;
      this.path.push(o);
      this.inside(o, section, depth, add);
      this.path.pop();
    }
  }

  private inside(o: KxObject, section: string | null, depth: number, add: (t: string) => void): void {
    if (isType(o, 'howtosection')) {
      const name = trimEndChars(TextUtils.clean(text(o, 'name')), ':');
      this.read(o.get('itemListElement') ?? o.get('steps'), name === '' ? section : name, depth + 1);
    } else if (isType(o, 'itemlist')) {
      this.read(o.get('itemListElement'), section, depth + 1);
    } else {
      const t = text(o, 'text') ?? text(o, 'name') ?? text(o, 'description');
      if (t !== null) {
        this.work.spend(t.length);
        TextUtils.linesOf(t).map((x) => TextUtils.stripStepNumber(x)).forEach(add);
      } else {
        this.read(o.get('itemListElement') ?? o.get('item'), section, depth + 1);
      }
    }
  }
}

export const JsonLdExtractor = {
  extract(doc: JDocument, pageUrl: string, work?: Work): Extracted | null {
    const roots: JsonElement[] = [];
    for (const it of J.select(doc, 'script[type]')) {
      if (!kotlinLowercase(kotlinTrim(J.attr(it, 'type'))).startsWith('application/ld+json')) continue;
      const e = parseBlock(J.data(it));
      if (e !== null) roots.push(e);
    }
    if (roots.length === 0) return null;
    let found: KxObject | null = null;
    for (const r of roots) {
      found = findRecipe(r);
      if (found !== null) break;
    }
    if (found === null) return null;
    return JsonLdExtractor.read(found, new JsonLdPage(roots, work ?? new Work()), pageUrl);
  },

  /** Every Recipe node, outermost only. */
  allRecipes(root: JsonElement): KxObject[] {
    const out: KxObject[] = [];
    const queue: [JsonElement, number][] = [[root, 0]];
    for (let qi = 0; qi < queue.length; qi++) {
      const [el, depth] = queue[qi]!;
      if (depth > MAX_DEPTH) continue;
      if (el instanceof KxObject) {
        if (isType(el, 'recipe')) out.push(el);
        else for (const it of el.content.values()) if (it instanceof KxObject || it instanceof KxArray) queue.push([it, depth + 1]);
      } else if (el instanceof KxArray) {
        for (const it of el.content) if (it instanceof KxObject || it instanceof KxArray) queue.push([it, depth + 1]);
      }
    }
    return out;
  },

  read(r: KxObject, page: JsonLdPage, pageUrl: string): Extracted {
    const ids = page.ids;
    page.work.checkNow();
    const title = TextUtils.clean(text(r, 'name') ?? text(r, 'headline'));
    const ingredients = strings(r.get('recipeIngredient') ?? r.get('ingredients'))
      .flatMap((s) => TextUtils.linesOf(s))
      .filter((line) => line !== '');
    const walk = new Walk(ids, page.work);
    walk.read(r.get('recipeInstructions'), null, 0);
    const yieldInfo = readYield(r.get('recipeYield') ?? r.get('yield'));
    const tagSources = [...strings(r.get('recipeCategory')), ...strings(r.get('recipeCuisine')), ...strings(r.get('keywords'))];
    return extracted({
      title,
      description: TextUtils.clean(text(r, 'description')),
      ingredients,
      ingredientSections: ingredients.map(() => null),
      steps: walk.steps,
      stepSections: walk.sections,
      image: readImage(r.get('image') ?? r.get('thumbnailUrl'), ids, pageUrl),
      prepMinutes: TextUtils.minutes(text(r, 'prepTime')),
      cookMinutes: TextUtils.minutes(text(r, 'cookTime')),
      totalMinutes: TextUtils.minutes(text(r, 'totalTime')),
      servings: yieldInfo.servings,
      yieldText: yieldInfo.yieldText,
      tags: TextUtils.tags(tagSources, title),
      publisherName: publisherName(r, page),
    });
  },
};
