// Port of coquina_flutter lib/importer/microdata_extractor.dart (Kotlin MicrodataExtractor.kt): schema.org Recipe
// written as HTML microdata (`itemscope itemtype=".../Recipe"`).
import { kotlinEqualsIgnoreCase, kotlinIsBlank, kotlinLowercase, kotlinTrim, trimEndChars } from '../kotlin/strings';
import { J, type JDocument, type JElement } from './jsoup';
import { TextUtils } from './textUtils';
import { extracted, Work, type Extracted } from './work';

function owner(el: JElement): JElement | null {
  for (const p of J.parents(el)) if (J.hasAttr(p, 'itemscope')) return p;
  return null;
}

/** Properties that belong to scope itself, not to an item nested inside it (an author's name, a review). */
const props = (scope: JElement, name: string): JElement[] =>
  J.select(scope, '[itemprop]').filter((el) => J.attr(el, 'itemprop').split(' ').some((it) => kotlinEqualsIgnoreCase(it, name)) && owner(el) === scope);

const first = (scope: JElement, name: string): JElement | null => props(scope, name)[0] ?? null;
const ifEmpty = (s: string, other: () => string): string => (s === '' ? other() : s);

function value(el: JElement): string {
  switch (J.normalName(el)) {
    case 'meta':
      return J.attr(el, 'content');
    case 'img':
    case 'audio':
    case 'video':
    case 'source':
    case 'embed':
    case 'iframe':
      return ifEmpty(J.attr(el, 'abs:src'), () => J.attr(el, 'src'));
    case 'a':
    case 'link':
    case 'area':
      return ifEmpty(J.attr(el, 'abs:href'), () => J.attr(el, 'href'));
    case 'time':
      return ifEmpty(J.attr(el, 'datetime'), () => J.text(el));
    case 'data':
    case 'meter':
      return ifEmpty(J.attr(el, 'value'), () => J.text(el));
    default:
      return ifEmpty(J.attr(el, 'content'), () => J.text(el));
  }
}

function imageValue(el: JElement): string | null {
  let v: string | null;
  if (J.normalName(el) === 'img') v = ifEmpty(ifEmpty(J.attr(el, 'abs:src'), () => J.attr(el, 'src')), () => J.attr(el, 'data-src'));
  else if (J.hasAttr(el, 'itemscope')) {
    const u = J.selectFirst(el, '[itemprop=url],[itemprop=contentUrl]');
    if (u !== null) v = value(u);
    else {
      const img = J.selectFirst(el, 'img');
      v = img === null ? null : J.attr(img, 'abs:src');
    }
  } else v = value(el);
  return v === null || kotlinIsBlank(v) ? null : v;
}

export const MicrodataExtractor = {
  extract(doc: JDocument, pageUrl: string, work?: Work): Extracted | null {
    const w = work ?? new Work();
    const scope =
      J.select(doc, '[itemscope][itemtype]').find((el) =>
        J.attr(el, 'itemtype')
          .split(' ')
          .some((t) => trimEndChars(kotlinLowercase(kotlinTrim(t)), '/').endsWith('schema.org/recipe')),
      ) ?? null;
    if (scope === null) return null;
    // A property nested in another of the same name is read once for each, so what is read is counted.
    const counted = (s: string): string => {
      w.spend(s.length);
      return s;
    };
    const nameEl = first(scope, 'name');
    const title = TextUtils.clean(nameEl === null ? null : value(nameEl));
    const ingredients = [...props(scope, 'recipeIngredient'), ...props(scope, 'ingredients')]
      .map((it) => TextUtils.clean(counted(kotlinIsBlank(J.text(it)) ? value(it) : J.text(it))))
      .filter((c) => c !== '');
    const steps: string[] = [];
    const sections: (string | null)[] = [];
    for (const el of props(scope, 'recipeInstructions')) {
      w.checkNow();
      const lis = J.select(el, 'li');
      const ps = J.select(el, 'p');
      const sectionEl = J.selectFirst(el, '[itemprop=name]');
      const section = sectionEl !== null && J.hasAttr(el, 'itemscope') && lis.length > 0 ? trimEndChars(TextUtils.clean(J.text(sectionEl)), ':') : null;
      let pieces: string[];
      if (lis.length > 0) pieces = lis.filter((li) => !J.parents(li).some((it) => J.normalName(it) === 'li')).map((li) => counted(J.text(li)));
      else if (ps.length >= 2) pieces = ps.map((p) => counted(J.text(p)));
      else if (J.hasAttr(el, 'itemscope')) {
        const t = J.selectFirst(el, '[itemprop=text]');
        pieces = [counted(t !== null ? J.text(t) : J.text(el))];
      } else pieces = TextUtils.splitInstructions(J.normalName(el) === 'meta' ? J.attr(el, 'content') : counted(J.html(el)));
      for (const p of pieces) {
        const s = TextUtils.stripStepNumber(TextUtils.clean(p));
        if (s === '') continue;
        steps.push(s);
        sections.push(section);
      }
    }
    const yieldInfo = props(scope, 'recipeYield').map((it) => TextUtils.yieldOf(value(it)));
    const tagSources = ['recipeCategory', 'recipeCuisine', 'keywords'].flatMap((k) => props(scope, k).map(value));
    const publisherEl = first(scope, 'publisher');
    let publisher: string | null = null;
    if (publisherEl !== null) {
      const pName = J.selectFirst(publisherEl, '[itemprop=name]');
      publisher = pName !== null ? value(pName) : value(publisherEl);
    }
    const publisherClean = publisher === null ? null : TextUtils.clean(publisher);
    let image: string | null = null;
    for (const it of props(scope, 'image')) {
      image = TextUtils.resolveUrl(imageValue(it), pageUrl);
      if (image !== null) break;
    }
    const description = first(scope, 'description');
    const prep = first(scope, 'prepTime');
    const cook = first(scope, 'cookTime');
    const total = first(scope, 'totalTime');
    return extracted({
      title,
      description: TextUtils.clean(description === null ? null : value(description)),
      ingredients,
      ingredientSections: ingredients.map(() => null),
      steps,
      stepSections: sections,
      image,
      prepMinutes: prep === null ? null : TextUtils.minutes(value(prep)),
      cookMinutes: cook === null ? null : TextUtils.minutes(value(cook)),
      totalMinutes: total === null ? null : TextUtils.minutes(value(total)),
      servings: yieldInfo.map((it) => it.servings).find((x) => x !== null) ?? null,
      yieldText: yieldInfo.map((it) => it.yieldText).find((x) => x !== null) ?? null,
      tags: TextUtils.tags(tagSources, title),
      publisherName: publisherClean === null || publisherClean === '' ? null : publisherClean,
    });
  },
};
