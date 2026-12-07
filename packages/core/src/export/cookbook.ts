// Todd's change (Flutter 1.0.37, services/export/cookbook_pdf.dart): Settings > Print a cookbook makes one PDF of the
// recipe box (or the favourites, or one tag): a title page, a contents page, then every recipe starting on a new page
// with its photo, ingredients, method and notes, handed to the share sheet.
//
// Here the book is HTML that the phone's own print engine turns into the PDF (expo-print in the app), so the layout
// carries on across pages by itself. Deviations from Flutter, kept small on purpose: the contents page lists the
// recipes without page numbers (the print engine cannot report where a recipe landed), and the text uses the phone's
// fonts rather than Anton / Nunito Sans (Android's fonts print accents and fractions).
//
// Groups make cookbooks too (Todd, 2026-12-01): the same book from a shared box (the family's, a Friend Group's or a
// Cooking Class's), every recipe in it or one tag's, made by any member from the group's screen. Nothing is stored.
import { kotlinIsBlank, kotlinTrim } from '../kotlin/strings';
import { MY_BOX, type Recipe } from '../model/models';
import { OptionalIngredients } from '../model/optionalIngredients';

export type CookbookPick = 'ALL' | 'FAVORITES' | 'TAG';

/** Which box a book is made from: the person's own (only "my" recipes), or a group's shared box (every recipe given). */
export interface CookbookFrom {
  readonly shared?: boolean;
}

export interface CookbookOptions {
  readonly title: string;
  readonly pick: CookbookPick;
  /** With TAG: the tag (case ignored). */
  readonly tag: string | null;
  readonly photos: boolean;
}

export const cookbookOptions = (title: string, f: Partial<Omit<CookbookOptions, 'title'>> = {}): CookbookOptions => ({
  title,
  pick: f.pick ?? 'ALL',
  tag: f.tag ?? null,
  photos: f.photos ?? true,
});

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Dart String.compareTo on lowercased titles (UTF-16 code units), then id. */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const Cookbook = {
  folder: 'cookbooks',
  photoWidth: 1000,
  maxPhotoBytes: 25 * 1024 * 1024,
  defaultTitle: 'Our cookbook',

  /** The recipes o picks from box, in title order. Only "my" recipes (not group boxes, which are other people's), unless
   * the book is a group's (from.shared): then every recipe given is the group's. */
  pick(box: readonly Recipe[], o: CookbookOptions, from: CookbookFrom = {}): Recipe[] {
    const tag = kotlinTrim(o.tag ?? '').toLowerCase();
    const out = box.filter(
      (r) => (from.shared === true || r.boxId === MY_BOX) && (o.pick === 'ALL' || (o.pick === 'FAVORITES' ? r.favorite : r.tags.some((t) => kotlinTrim(t).toLowerCase() === tag))),
    );
    return out.sort((a, b) => cmp(a.title.toLowerCase(), b.title.toLowerCase()) || cmp(a.id, b.id));
  },

  /** The distinct tags in the box, as first written, for the "Recipes with a tag" choice. */
  tagsIn(box: readonly Recipe[], from: CookbookFrom = {}): string[] {
    const byKey = new Map<string, string>();
    for (const r of box) {
      if (from.shared !== true && r.boxId !== MY_BOX) continue;
      for (const t of r.tags) {
        const k = kotlinTrim(t).toLowerCase();
        if (k !== '' && !byKey.has(k)) byKey.set(k, kotlinTrim(t));
      }
    }
    return [...byKey.values()].sort((a, b) => cmp(a.toLowerCase(), b.toLowerCase()));
  },

  /** "The Clarks" -> "Clark", "The Joneses" -> "Jones", "Smith Family" -> "Smith"; a name without "The" is kept as is
   * (the website's familySurname, web/src/views/cookbook.js). */
  familySurname(name: string): string {
    let n = kotlinTrim(name).replace(/\s+/g, ' ').replace(/\s+family$/i, '').trim();
    const plural = /^the\s/i.test(n);
    n = n.replace(/^the\s+/i, '').trim();
    if (plural) {
      if (/(s|x|z|ch|sh)es$/i.test(n)) n = n.slice(0, -2);
      else if (/s'$/i.test(n)) n = n.slice(0, -2);
      else if (/[^s]s$/i.test(n)) n = n.slice(0, -1);
    }
    return n;
  },

  /** A group book's cover title, as on the website: "Clark Family Cookbook" for a family, "Life Together Cookbook" for
   * a Friend Group or Cooking Class. At most 60 letters. */
  groupTitle(name: string, family: boolean): string {
    if (family) {
      const surname = Cookbook.familySurname(name);
      return (surname === '' ? 'Our Family Cookbook' : `${surname} Family Cookbook`).slice(0, 60);
    }
    const n = kotlinTrim(name).replace(/\s+/g, ' ');
    if (n === '') return 'Our Cookbook';
    return (/cookbook$/i.test(n) ? n : `${n} Cookbook`).slice(0, 60);
  },

  /** A file name for the cookbook: its title, made safe. */
  fileName(title: string): string {
    const safe = kotlinTrim(title.replace(/[^A-Za-z0-9 _-]/g, '')).replace(/\s+/g, '-');
    return `${safe === '' ? 'Cookbook' : safe}.pdf`;
  },

  minutes(m: number): string {
    if (m < 60) return `${m} min`;
    const h = Math.trunc(m / 60);
    const rest = m % 60;
    return rest === 0 ? `${h} hr` : `${h} hr ${rest} min`;
  },

  monthYear: (t: Date): string => `${MONTHS[t.getMonth()]} ${t.getFullYear()}`,

  nameOf: (r: Recipe): string => (kotlinTrim(r.title) === '' ? 'Untitled recipe' : kotlinTrim(r.title)),

  /** "Serves 4 · Prep 15 min · Cook 1 hr" */
  metaOf(r: Recipe): string[] {
    const meta: string[] = [];
    if (r.servings !== null) meta.push(`Serves ${r.servings}`);
    else if (r.yieldText !== null && !kotlinIsBlank(r.yieldText)) meta.push(kotlinTrim(r.yieldText));
    if (r.prepMinutes !== null) meta.push(`Prep ${Cookbook.minutes(r.prepMinutes)}`);
    if (r.cookMinutes !== null) meta.push(`Cook ${Cookbook.minutes(r.cookMinutes)}`);
    if (r.totalMinutes !== null && r.prepMinutes === null && r.cookMinutes === null) meta.push(`Total ${Cookbook.minutes(r.totalMinutes)}`);
    return meta;
  },

  /** The whole book as one HTML page for the print engine. photoOf: a data: URI of the recipe's (shrunk) photo, or null. */
  html(recipes: readonly Recipe[], options: CookbookOptions, now: Date, photoOf: (r: Recipe) => string | null = () => null): string {
    const title = kotlinTrim(options.title) === '' ? Cookbook.defaultTitle : kotlinTrim(options.title);
    const parts: string[] = [];
    parts.push(
      `<section class="cover"><h1>${esc(title)}</h1><div class="rule"></div>` +
        `<p class="muted big">${recipes.length === 1 ? '1 recipe' : `${recipes.length} recipes`}</p>` +
        `<p class="muted">${esc(Cookbook.monthYear(now))}</p></section>`,
    );
    if (recipes.length > 0) {
      parts.push(`<section class="page"><h2>Contents</h2><ol class="contents">${recipes.map((r) => `<li>${esc(Cookbook.nameOf(r))}</li>`).join('')}</ol></section>`);
    }
    for (const r of recipes) {
      const out: string[] = [`<section class="page recipe"><h2>${esc(Cookbook.nameOf(r))}</h2>`];
      const meta = Cookbook.metaOf(r);
      if (meta.length > 0) out.push(`<p class="meta">${meta.map(esc).join('&nbsp;&nbsp;·&nbsp;&nbsp;')}</p>`);
      if (!kotlinIsBlank(r.description)) out.push(`<p>${esc(kotlinTrim(r.description))}</p>`);
      const photo = options.photos ? photoOf(r) : null;
      if (photo !== null) out.push(`<img class="photo" src="${esc(photo)}" alt="">`);
      if (r.ingredients.length > 0) {
        out.push('<h3>INGREDIENTS</h3><ul>');
        let section: string | null = null;
        const { main, optional } = OptionalIngredients.split(r.ingredients);
        for (const { ingredient: i } of main) {
          const s = i.section === null ? null : kotlinTrim(i.section);
          if (s !== null && s !== '' && s !== section) {
            section = s;
            out.push(`</ul><h4>${esc(s)}</h4><ul>`);
          }
          out.push(`<li>${esc(kotlinTrim(i.raw))}</li>`);
        }
        // Todd (2026-12-07): optional ingredients print under their own heading, whether switched on or off.
        if (optional.length > 0) {
          out.push(`</ul><h4>${esc(OptionalIngredients.heading)}</h4><ul>`);
          for (const { ingredient: i } of optional) out.push(`<li>${esc(kotlinTrim(i.raw))}</li>`);
        }
        out.push('</ul>');
      }
      if (r.steps.length > 0) {
        out.push('<h3>METHOD</h3>');
        let section: string | null = null;
        let n = 0;
        for (const st of r.steps) {
          const s = st.section === null ? null : kotlinTrim(st.section);
          if (s !== null && s !== '' && s !== section) {
            section = s;
            out.push(`<h4>${esc(s)}</h4>`);
          }
          n++;
          out.push(`<p class="step">${n}.&nbsp;&nbsp;${esc(kotlinTrim(st.text))}</p>`);
        }
      }
      if (!kotlinIsBlank(r.notes)) out.push(`<h3>NOTES</h3><p>${esc(kotlinTrim(r.notes))}</p>`);
      const source = r.sourceName !== null && !kotlinIsBlank(r.sourceName) ? kotlinTrim(r.sourceName) : kotlinTrim(r.sourceUrl ?? '');
      if (source !== '') out.push(`<p class="source">From ${esc(source)}</p>`);
      out.push('</section>');
      parts.push(out.join(''));
    }
    return (
      '<!DOCTYPE html><html><head><meta charset="utf-8">' +
      `<title>${esc(title)}</title><style>${CSS}</style></head><body>${parts.join('')}</body></html>`
    );
  },
};

// US Letter with Flutter's 54 pt sides (0.75 in), the accent and muted colours of cookbook_pdf.dart.
const CSS = [
  '@page { size: letter; margin: 0.75in 0.75in 0.67in 0.75in; }',
  'body { font-family: sans-serif; font-size: 11pt; color: #1c1917; margin: 0; }',
  '.cover { height: 9.3in; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }',
  '.cover h1 { font-family: "sans-serif-condensed", sans-serif; font-weight: 700; font-size: 44pt; margin: 0; }',
  '.rule { width: 80pt; height: 3pt; background: #9A3412; margin: 18pt auto; }',
  '.muted { color: #57534E; margin: 3pt 0; } .big { font-size: 14pt; }',
  '.page { page-break-before: always; break-before: page; }',
  'h2 { font-family: "sans-serif-condensed", sans-serif; font-weight: 700; font-size: 26pt; margin: 0 0 4pt; }',
  '.contents { padding-left: 18pt; } .contents li { padding: 2pt 0; }',
  '.meta { font-size: 10pt; color: #57534E; margin: 0 0 8pt; }',
  '.photo { width: 100%; height: 230pt; object-fit: cover; border-radius: 8pt; margin: 10pt 0; }',
  'h3 { font-size: 11pt; color: #9A3412; margin: 10pt 0 4pt; letter-spacing: 0.5pt; }',
  'h4 { font-size: 11pt; margin: 6pt 0 2pt; }',
  'ul { margin: 0; padding-left: 14pt; } li { margin: 1pt 0; }',
  '.step { line-height: 1.45; margin: 3pt 0; }',
  '.source { font-size: 9pt; color: #57534E; margin-top: 12pt; }',
].join('\n');
