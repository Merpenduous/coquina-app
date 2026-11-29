// Port of coquina_flutter lib/importer/heuristic_extractor.dart (Kotlin HeuristicExtractor.kt): last resort for blogs
// with no structured data. An "Ingredients" heading followed by a list, and an "Instructions / Directions / Method"
// heading followed by a list or paragraphs.
import { JavaRegexExt, KotlinChar, kotlinIsBlank, kotlinLowercase, kotlinTrim, trimEndChars } from '../kotlin/strings';
import { J, JNodes, type JDocument, type JElement, type JNode } from './jsoup';
import { TextUtils } from './textUtils';
import { extracted, Work, type Extracted } from './work';

// Inline (?i): ASCII folding only; Java's \b.
const ci = (text: string): string => text.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const WB = JavaRegexExt.wordBoundary;

const INGREDIENT_WORD = new RegExp(`${WB}${ci('ingredients?')}${WB}`, 'u');
const STEPS_WORD = new RegExp(`${WB}(${ci('instructions?|directions?|method|preparation|steps')})${WB}`, 'u');
const STOP_WORD = new RegExp(`^(${ci('notes?|nutrition|tips?|equipment|comments?|related|you may also like|reviews?')})${WB}`, 'u');
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const LABEL_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'p']);
const MAX_ITEMS = 100;
const MAX_HEADING = 60;
const MAX_SHORT_NODES = 300;
const MAX_SHORT_CHARS = 3000;

function inList(el: JElement): boolean {
  for (let p = J.parent(el); p !== null; p = J.parent(p)) {
    const t = J.normalName(p);
    if (t === 'li' || t === 'ul' || t === 'ol') return true;
  }
  return false;
}

/** Small enough to be a label. Looks at a bounded part only, so asking for every element of a page stays linear. */
function isShort(el: JElement, work: Work): boolean {
  let nodes = 0;
  let chars = 0;
  let words = 0;
  let small = true;
  const visit = (node: JNode): boolean => {
    nodes++;
    const t = JNodes.textOf(node);
    if (t !== null) {
      chars += t.length;
      if (chars <= MAX_SHORT_CHARS) for (let i = 0; i < t.length; i++) if (!KotlinChar.isWhitespace(t.charCodeAt(i))) words++;
    }
    small = nodes <= MAX_SHORT_NODES && chars <= MAX_SHORT_CHARS && words <= MAX_HEADING;
    return small;
  };
  if (visit(el)) {
    const stack: JNode[] = [el];
    const index: number[] = [-1];
    while (stack.length > 0) {
      const k = JNodes.children(stack[stack.length - 1]!);
      const i = index[index.length - 1]! + 1;
      if (i >= k.length) {
        stack.pop();
        index.pop();
        continue;
      }
      index[index.length - 1] = i;
      if (!visit(k[i]!)) break;
      stack.push(k[i]!);
      index.push(-1);
    }
  }
  work.spend(nodes + 1);
  return small;
}

/** h1-h6, or a short strong/b/p standing alone as a label. */
function isHeadingLike(el: JElement, work: Work): boolean {
  work.spend();
  const tag = J.normalName(el);
  if (!LABEL_TAGS.has(tag) || !isShort(el, work)) return false;
  const text = kotlinTrim(J.text(el));
  if (text === '' || text.length > MAX_HEADING) return false;
  switch (tag) {
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
      return true;
    case 'strong':
    case 'b': {
      const parent = J.parent(el);
      return parent !== null && isShort(parent, work) && kotlinTrim(J.text(parent)) === text && !inList(el);
    }
    case 'p': {
      const children = J.children(el);
      return (
        ((children.length === 1 && ['strong', 'b'].includes(J.normalName(children[0]!)) && kotlinTrim(J.text(children[0]!)) === text) ||
          (text.endsWith(':') && text.split(' ').length <= 6)) &&
        !inList(el)
      );
    }
    default:
      return false;
  }
}

function isSectionLabel(el: JElement): boolean {
  const t = kotlinTrim(J.text(el));
  if (STOP_WORD.test(t)) return false;
  const lower = kotlinLowercase(t);
  if (lower.startsWith('you')) return false; // "You will need:" introduces the list, it is not a section
  return t.endsWith(':') || lower.startsWith('for ') || lower.startsWith('to make');
}

type Mode = 'none' | 'list' | 'paragraphs';

/** Walk the document after start in order, gathering list items (or paragraphs) until the content ends. */
function collect(all: readonly JElement[], start: JElement, work: Work, allowParagraphs: boolean, isOtherHeading: (h: JElement) => boolean): [string[], (string | null)[]] {
  const items: string[] = [];
  const sections: (string | null)[] = [];
  let section: string | null = null;
  let mode: Mode = 'none';
  let consumed: JElement | null = start;
  const startIndex = all.indexOf(start);
  if (startIndex < 0) return [items, sections];
  for (let i = startIndex + 1; i < all.length; i++) {
    if (items.length >= MAX_ITEMS) break;
    const el = all[i]!;
    work.spend();
    if (consumed !== null && J.parents(el).includes(consumed)) continue;
    const tag = J.normalName(el);
    if (tag === 'li') {
      if (mode === 'paragraphs') break;
      if (J.parents(el).some((it) => J.normalName(it) === 'li')) continue;
      consumed = el;
      const text = TextUtils.clean(J.text(el));
      if (text !== '') {
        items.push(text);
        sections.push(section);
        mode = 'list';
      }
    } else if (tag === 'ul' || tag === 'ol') {
      if (mode === 'paragraphs') break;
    } else if (isHeadingLike(el, work) && !inList(el)) {
      if (isOtherHeading(el)) break;
      if (isSectionLabel(el)) {
        consumed = el;
        section = kotlinTrim(trimEndChars(TextUtils.clean(J.text(el)), ':'));
      } else if (items.length > 0 || HEADING_TAGS.has(tag)) {
        break;
      } else {
        consumed = el;
      }
    } else if (tag === 'p') {
      consumed = el;
      const text = TextUtils.clean(J.text(el));
      if (text === '') continue;
      if (allowParagraphs && mode !== 'list') {
        items.push(text);
        sections.push(section);
        mode = 'paragraphs';
      } else if (items.length > 0) {
        break;
      }
      // else: an intro line before the list
    } else if (['table', 'form', 'footer', 'aside', 'nav'].includes(tag)) {
      if (items.length > 0) break;
    }
  }
  return [items, sections];
}

export const HeuristicExtractor = {
  /** Kotlin HeuristicExtractor.meta: a `<meta property|name=key>`'s content, null when missing or blank. */
  meta(doc: JDocument, key: string): string | null {
    const m = J.selectFirst(doc, `meta[property=${key}], meta[name=${key}]`);
    const content = m === null ? null : J.attr(m, 'content');
    return content !== null && !kotlinIsBlank(content) ? content : null;
  },

  extract(doc: JDocument, pageUrl: string, work?: Work): Extracted | null {
    const w = work ?? new Work();
    const body = J.body(doc);
    if (body === null) return null;
    const all = J.allElements(body);
    const ingredientHeading = all.find((it) => isHeadingLike(it, w) && INGREDIENT_WORD.test(J.text(it))) ?? null;
    const stepsHeading = all.find((it) => isHeadingLike(it, w) && STEPS_WORD.test(J.text(it)) && !INGREDIENT_WORD.test(J.text(it))) ?? null;
    const ing = ingredientHeading !== null ? collect(all, ingredientHeading, w, false, (h) => STEPS_WORD.test(J.text(h))) : [[], []] as [string[], (string | null)[]];
    const st = stepsHeading !== null ? collect(all, stepsHeading, w, true, (h) => INGREDIENT_WORD.test(J.text(h))) : [[], []] as [string[], (string | null)[]];
    if (ing[0].length < 2 && st[0].length < 2) return null;
    const h1 = J.selectFirst(doc, 'h1');
    const title = TextUtils.clean(HeuristicExtractor.meta(doc, 'og:title') ?? (h1 === null ? null : J.text(h1)) ?? J.title(doc));
    return extracted({
      title,
      description: TextUtils.clean(HeuristicExtractor.meta(doc, 'og:description') ?? HeuristicExtractor.meta(doc, 'description')),
      ingredients: ing[0],
      ingredientSections: ing[1],
      steps: st[0].map((s) => TextUtils.stripStepNumber(s)).filter((t) => t !== ''),
      stepSections: st[1],
      image: TextUtils.resolveUrl(HeuristicExtractor.meta(doc, 'og:image') ?? HeuristicExtractor.meta(doc, 'twitter:image'), pageUrl),
    });
  },
};
