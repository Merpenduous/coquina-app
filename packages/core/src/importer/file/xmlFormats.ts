// Port of coquina_flutter lib/importer/file/xml_formats.dart (Kotlin XmlFormats.kt): MasterCook MX2 and Living Cookbook
// FDX / FDXZ. Both are read flat, because neither is reliably well-formed XML.
import { kotlinDoubleToString, kotlinToDoubleOrNull } from '../../kotlin/numbers';
import { containsIgnoreCase, kotlinEqualsIgnoreCase, kotlinIsBlank, kotlinLowercase, kotlinTrim, trimChars } from '../../kotlin/strings';
import { useStream } from './javaIo';
import { LenientXml, type XmlEvent } from './lenientXml';
import { RecipeBuilder, type Ctx, type Sink } from './recipeBuilder';
import { Txt, type TextSource } from './safeText';
import type { SafeZip } from './safeZip';

type Start = Extract<XmlEvent, { kind: 'Start' }>;

interface Mx2 {
  readonly b: RecipeBuilder;
  readonly label: string;
  ingredient: string | null;
  readonly directions: string[];
  directionChars: number;
  readonly ratings: number[];
  text: string[];
  textLength: number;
}

interface Fdx {
  readonly b: RecipeBuilder;
  readonly label: string;
  text: string[];
  textLength: number;
  cookbook: string | null;
  readonly images: string[];
}

const MX2_TEXT_TAGS = new Set(['iprp', 'dirt', 'desc', 'srce', 'note', 'catt', 'srvi', 'rtxt', 'nutr']);
const FDX_TEXT = new Set(['proceduretext', 'recipetip', 'recipeauthornote', 'recipeimage', 'cookbookid']);
const MAX_ID = 200;
const FILE = '\u0001file:';

function nextStart(x: LenientXml): Start | null {
  for (let i = 0; i < 50; i++) {
    const e = x.next();
    if (e === null) return null;
    if (e.kind === 'Start') return e;
  }
  return null;
}

function cutShort(x: LenientXml, open: RecipeBuilder | null, sink: Sink): void {
  if (!x.cutShort && open === null) return;
  open?.warn('The file ends in the middle of this recipe.');
  sink.warn('The file seems to be cut short, so its last part may be missing.');
}

export const XmlFormats = {
  /** The root element's name, lower case, or null. */
  root(src: TextSource, ctx: Ctx): string | null {
    return useStream(src.reader(), (r) => {
      const x = new LenientXml(r, ctx.limits, null);
      for (let i = 0; i < 50; i++) {
        const e = x.next();
        if (e === null) return null;
        if (e.kind === 'Start') return e.name;
        if (e.kind === 'End') return null;
        if (!kotlinIsBlank(e.text)) return null;
      }
      return null;
    });
  },

  /** "===Sauce===", "***SAUCE***", "--- Sauce ---" -> "Sauce". */
  wrapped(s: string): string | null {
    const t = kotlinTrim(s);
    if (t.length < 5 || t.length > 120) return null;
    const c = t[0]!;
    if (!'=*-~_#+:'.includes(c) || t[1] !== c || t[t.length - 1] !== c || t[t.length - 2] !== c) return null;
    const inner = trimChars(t, `${c} `);
    return inner === '' ? null : inner;
  },

  mx2(src: TextSource, sink: Sink): boolean {
    return useStream(src.reader(), (r) => {
      const x = new LenientXml(r, sink.ctx.limits, sink.ctx.staging);
      const first = nextStart(x);
      if (first === null || first.name !== 'mx2') return false;
      let cur: Mx2 | null = null;
      let open: string | null = null;
      const closeText = (): void => {
        const c = cur;
        if (c === null) return;
        const tag = open;
        if (tag === null) return;
        open = null;
        const t = c.text.join('');
        c.text = [];
        c.textLength = 0;
        if (kotlinIsBlank(t)) return;
        switch (tag) {
          case 'iprp':
            if (c.ingredient !== null) c.ingredient += `, ${kotlinTrim(t)}`;
            break;
          case 'dirt':
            c.directionChars += t.length;
            if (c.directions.length < sink.ctx.limits.maxSteps * 2 && c.directionChars <= sink.ctx.limits.maxRecipeChars) c.directions.push(t);
            else c.b.warn(RecipeBuilder.cutWarning);
            break;
          case 'desc':
            c.b.descriptionOf(t);
            break;
          case 'srce':
            c.b.source(t);
            break;
          case 'note':
          case 'rtxt':
            c.b.note(t);
            break;
          case 'catt':
            c.b.tag(t);
            break;
          case 'nutr':
            c.b.fact('Nutrition', t);
            break;
          case 'srvi':
            c.b.fact('Serving ideas', t);
            break;
        }
      };
      const closeIngredient = (): void => {
        const c = cur;
        if (c === null) return;
        if (c.ingredient !== null) c.b.ingredient(c.ingredient, c.b.section);
        c.ingredient = null;
      };
      const finish = (): void => {
        closeText();
        closeIngredient();
        const c = cur;
        if (c === null) return;
        cur = null;
        sink.guard(
          () => (c.b.title === '' ? c.label : c.b.title),
          () => {
            if (c.directions.length === 1) c.b.stepBlock(c.directions[0]!, 'colon');
            else for (const it of c.directions) c.b.stepBlock(it, 'none');
            if (c.ratings.length > 0) {
              const average = c.ratings.reduce((s, v) => s + v, 0) / c.ratings.length;
              c.b.rating(kotlinDoubleToString(average), 10);
              c.b.warn('Check its stars: MasterCook ratings are read as out of 10.');
            }
            sink.add(c.b.build());
          },
        );
      };
      for (;;) {
        sink.ctx.budget.check();
        const e = x.next();
        if (e === null) break;
        if (e.kind === 'Text') {
          const c = cur;
          if (c !== null && open !== null && c.textLength < sink.ctx.limits.maxFieldChars) {
            c.text.push(e.text);
            c.textLength += e.text.length;
          }
        } else if (e.kind === 'End') {
          if (e.name === open) closeText();
          if (e.name === 'ingr') closeIngredient();
          if (e.name === 'rcpe') finish();
        } else {
          if (e.name === 'rcpe') {
            finish();
            const label = sink.nextLabel();
            const m: Mx2 = { b: new RecipeBuilder(sink.ctx, 'MASTERCOOK_MX2', label), label, ingredient: null, directions: [], directionChars: 0, ratings: [], text: [], textLength: 0 };
            m.b.titleOf(e.attrs.get('name'));
            if ((e.attrs.get('name') ?? '').includes('<')) m.b.warn('Check this one: its name never ends in the file.');
            m.b.source(e.attrs.get('author'));
            cur = m;
            continue;
          }
          const c: Mx2 | null = cur;
          if (c === null) continue;
          if (MX2_TEXT_TAGS.has(e.name)) {
            closeText();
            open = e.closed ? null : e.name;
            continue;
          }
          switch (e.name) {
            case 'ingr': {
              closeText();
              closeIngredient();
              const name = kotlinTrim(e.attrs.get('name') ?? '');
              const code = e.attrs.get('code');
              const heading = XmlFormats.wrapped(name) ?? (code !== undefined && kotlinEqualsIgnoreCase(code, 'S') ? name : null);
              if (heading !== null && heading !== '') c.b.section = heading;
              else {
                c.ingredient = [Txt.number(e.attrs.get('qty')), kotlinTrim(e.attrs.get('unit') ?? ''), name].filter((it) => it !== '' && it !== '0').join(' ');
                if (e.closed) closeIngredient();
              }
              break;
            }
            case 'serv':
              c.b.servings(e.attrs.get('qty'));
              break;
            case 'prpt':
            case 'propt':
              c.b.time('prep', e.attrs.get('elapsed'));
              break;
            case 'yield':
              c.b.yields([Txt.number(e.attrs.get('qty')), e.attrs.get('unit') ?? ''].filter((it) => !kotlinIsBlank(it)).join(' '));
              break;
            case 'alts': {
              const what = e.attrs.get('label') ?? '';
              const v = e.attrs.get('source');
              if (containsIgnoreCase(what, 'internet')) c.b.sourceUrl(v);
              else if (containsIgnoreCase(what, 'cook') && containsIgnoreCase(what, 'time')) c.b.time('cook', v);
              else {
                const l = Txt.line(what, 60);
                c.b.fact(l === '' ? 'Note' : l, v);
              }
              break;
            }
            case 'rate': {
              const raw = e.attrs.get('value');
              const v = raw === undefined ? null : kotlinToDoubleOrNull(raw);
              if (v !== null && v > 0 && Number.isFinite(v) && c.ratings.length < 100) c.ratings.push(v);
              break;
            }
          }
        }
      }
      cutShort(x, (cur as Mx2 | null)?.b ?? null, sink);
      finish();
      return true;
    });
  },

  /** zip gives the picture files of an FDXZ. */
  fdx(src: TextSource, zip: SafeZip | null, sink: Sink): boolean {
    // Cookbooks may come after the recipes that name them, so they are collected first.
    const cookbooks = new Map<string, string>();
    const isFdx = useStream(src.reader(), (r) => {
      const x = new LenientXml(r, sink.ctx.limits, null);
      const root = nextStart(x)?.name;
      if (root !== 'fdx' && root !== 'fdxz' && root !== 'hixz') return false;
      for (;;) {
        sink.ctx.budget.check();
        const e = x.next();
        if (e === null) break;
        if (e.kind === 'Start' && e.name === 'cookbook' && cookbooks.size < 1000) {
          const id = e.attrs.get('id');
          const name = e.attrs.get('name');
          if (id !== undefined && name !== undefined) cookbooks.set(kotlinTrim(id).substring(0, MAX_ID), name.substring(0, 60));
        }
      }
      return true;
    });
    if (!isFdx) return false;
    // zip?.names.reversed().associateBy { base }: of equal bases, the first in the zip wins.
    const byBase = new Map<string, string>();
    for (const n of [...(zip?.names ?? [])].reverse()) byBase.set(kotlinLowercase(n.substring(n.lastIndexOf('/') + 1)), n);
    useStream(src.reader(), (r) => {
      const x = new LenientXml(r, sink.ctx.limits, sink.ctx.staging);
      let cur: Fdx | null = null;
      let open: string | null = null;
      const closeText = (): void => {
        const c = cur;
        if (c === null) return;
        const tag = open;
        if (tag === null) return;
        open = null;
        const t = c.text.join('');
        c.text = [];
        c.textLength = 0;
        if (kotlinIsBlank(t)) return;
        switch (tag) {
          case 'proceduretext':
            c.b.stepBlock(t, 'colon');
            break;
          case 'recipetip':
            c.b.fact('Tip', t);
            break;
          case 'recipeauthornote':
            c.b.note(t);
            break;
          case 'recipeimage':
            c.images.push(kotlinTrim(t));
            break;
          case 'cookbookid':
            c.cookbook = kotlinTrim(t).substring(0, MAX_ID);
            break;
        }
      };
      const finish = (): void => {
        closeText();
        const c = cur;
        if (c === null) return;
        cur = null;
        sink.guard(
          () => (c.b.title === '' ? c.label : c.b.title),
          () => {
            for (const v of c.images) {
              if (v.startsWith(FILE)) {
                // Only the last part of the name is used, and only to look up an entry that exists.
                const p = v.substring(FILE.length).replaceAll('\\', '/');
                const base = kotlinLowercase(p.substring(p.lastIndexOf('/') + 1));
                const entry = byBase.get(base);
                if (entry !== undefined) c.b.photoEntry(zip!, entry);
                else c.b.warn(RecipeBuilder.photoLost);
              } else c.b.photoBase64(v);
            }
            const cb = c.cookbook;
            if (cb !== null) c.b.tag(cookbooks.get(cb));
            sink.add(c.b.build());
          },
        );
      };
      for (;;) {
        sink.ctx.budget.check();
        const e = x.next();
        if (e === null) break;
        if (e.kind === 'Text') {
          const c = cur;
          if (c !== null) {
            const max = open === 'recipeimage' ? sink.ctx.limits.maxStringChars + 1000 : sink.ctx.limits.maxFieldChars;
            if (open !== null && c.textLength < max) {
              c.text.push(e.text);
              c.textLength += e.text.length;
            }
          }
        } else if (e.kind === 'End') {
          if (e.name === open) closeText();
          if (e.name === 'recipe') finish();
        } else {
          if (e.name === 'recipe' && e.attrs.has('name')) {
            finish();
            const label = sink.nextLabel();
            const f: Fdx = { b: new RecipeBuilder(sink.ctx, 'LIVING_COOKBOOK', label), label, text: [], textLength: 0, cookbook: null, images: [] };
            const a = e.attrs;
            f.b.titleOf(a.get('name'));
            f.b.servings(a.get('servings'));
            f.b.time('prep', a.get('preparationtime'));
            f.b.time('cook', a.get('cookingtime'));
            f.b.time('total', a.get('readyintime'));
            f.b.tagList(a.get('recipetypes'));
            f.b.note(a.get('comments'));
            f.b.source(a.get('source'));
            f.b.sourceUrl(a.get('webpage'));
            const cbid = a.get('cookbookid');
            f.cookbook = cbid === undefined ? null : kotlinTrim(cbid).substring(0, MAX_ID);
            cur = f;
            continue;
          }
          const c: Fdx | null = cur;
          if (c === null) continue;
          if (FDX_TEXT.has(e.name)) {
            closeText();
            const fileName = e.attrs.get('filename');
            if (fileName !== undefined && e.name === 'recipeimage' && !kotlinIsBlank(fileName) && c.images.length < 50) c.images.push(FILE + fileName);
            open = e.closed || (e.name === 'recipeimage' && c.images.length >= 50) ? null : e.name;
          } else if (e.name === 'recipeingredient') {
            c.b.ingredient(
              [Txt.number(e.attrs.get('quantity')), e.attrs.get('unit') ?? '', e.attrs.get('ingredient') ?? '']
                .map((it) => kotlinTrim(it))
                .filter((it) => it !== '' && it !== '0')
                .join(' '),
            );
          }
        }
      }
      cutShort(x, (cur as Fdx | null)?.b ?? null, sink);
      finish();
    });
    return true;
  },
};
