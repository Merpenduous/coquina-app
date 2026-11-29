// Port of coquina_flutter lib/importer/jsoup/jsoup.dart: a small jsoup 1.24.1 compatibility layer for the importer, here
// over parse5 (the Dart port sits on html5lib; both follow the WHATWG tree construction rules, so they build the same
// tree). It gives the importer the jsoup calls it uses, with jsoup's behaviour:
//
// | jsoup                                  | here                                                               |
// |----------------------------------------|--------------------------------------------------------------------|
// | `Jsoup.parse(html, baseUri)`           | Jsoup.parse (noscript re-parsed as markup, `<base href>` honoured)   |
// | `Jsoup.parse(stream, null, baseUri)`   | Jsoup.parseBytes (BOM, then `<meta charset>`, else UTF-8)            |
// | `Parser.unescapeEntities(s, attr)`     | Jsoup.unescapeEntities                                             |
// | `Element.text()`                       | J.text (TextAccumulator: block/br/TextBoundary rules)              |
// | `wholeText()`, `data()`, `html()`      | J.wholeText, J.data, J.html (Printer.Pretty)                       |
// | `attr(k)`, `attr("abs:k")`, `hasAttr`  | J.attr, J.hasAttr (keys ignore case)                               |
// | `select(css)`, `selectFirst(css)`      | J.select, J.selectFirst (self included, jsoup value matching)      |
// | `parents()`, `children()`, `allElements` | J.parents, J.children, J.allElements                             |
// | `Document.title()`, `body()`           | J.title, J.body                                                    |
//
// Tag facts are copied from jsoup 1.24.1's TagSet.initHtmlDefault. A text node whose parent is a data tag (script,
// style, ...) is what jsoup calls a DataNode: it never counts as text. The known differences of the Dart port apply
// (attribute legacy entities before a non-ASCII letter, noscript in head, `abs:` through the OkHttp port, CR as LF).
// parse5 keeps a template's content in a separate fragment; it is moved back under the template, as html5lib has it.
import { defaultTreeAdapter, parse, parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { kotlinEqualsIgnoreCase, kotlinLowercase, kotlinTrim } from '../kotlin/strings';
import { JavaCharsets } from './charsets';
import { HTML_ENTITIES } from './htmlEntities';
import { HttpUrl } from './httpUrl';

export type JDocument = DefaultTreeAdapterMap['document'];
export type JElement = DefaultTreeAdapterMap['element'];
type Fragment = DefaultTreeAdapterMap['documentFragment'];
type TextNode = DefaultTreeAdapterMap['textNode'];
type CommentNode = DefaultTreeAdapterMap['commentNode'];
export type JNode = DefaultTreeAdapterMap['node'];
type ParentNode = JDocument | Fragment | JElement;

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const SVG_NS = 'http://www.w3.org/2000/svg';
const MATH_NS = 'http://www.w3.org/1998/Math/MathML';

// ---------------------------------------------------------------------------------------------- node basics

export const isElement = (n: JNode | null | undefined): n is JElement => n !== null && n !== undefined && 'tagName' in n;
export const isText = (n: JNode | null | undefined): n is TextNode => n !== null && n !== undefined && n.nodeName === '#text';
const isComment = (n: JNode): n is CommentNode => n.nodeName === '#comment';
const isDocument = (n: JNode | null | undefined): n is JDocument => n !== null && n !== undefined && n.nodeName === '#document';
const kids = (n: JNode): JNode[] => ('childNodes' in n ? (n.childNodes as JNode[]) : []);
const parentOf = (n: JNode): ParentNode | null => ('parentNode' in n ? (n.parentNode as ParentNode | null) : null);
const parentElement = (n: JNode): JElement | null => {
  const p = parentOf(n);
  return isElement(p) ? p : null;
};

/** The node and every node under it hold their parse5 parents; templates get their content back as children. */
function adoptTemplates(root: JNode): void {
  const stack: JNode[] = [root];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (isElement(n) && n.tagName === 'template' && 'content' in n) {
      const content = (n as unknown as { content: Fragment }).content;
      for (const c of content.childNodes) {
        (c as { parentNode: ParentNode | null }).parentNode = n;
        n.childNodes.push(c);
      }
      content.childNodes = [];
    }
    for (const k of kids(n)) stack.push(k);
  }
}

const attrKey = (a: { name: string; prefix?: string }): string => (a.prefix ? `${a.prefix}:${a.name}` : a.name);

function attrIgnoreCase(el: JElement, key: string): string | null {
  for (const a of el.attrs) if (attrKey(a) === key) return a.value;
  const lower = key.toLowerCase();
  for (const a of el.attrs) if (attrKey(a).toLowerCase() === lower) return a.value;
  return null;
}

// ---------------------------------------------------------------------------------------------- Jsoup

const baseUris = new WeakMap<object, string>();

function htmlParse(html: string): JDocument {
  const doc = parse(html);
  adoptTemplates(doc);
  return doc;
}

export const Jsoup = {
  /** `Jsoup.parse(html, baseUri)`. */
  parse(html: string, baseUri = ''): JDocument {
    const doc = htmlParse(html);
    reparseNoscript(doc);
    let base = baseUri;
    // jsoup's HtmlTreeBuilder.maybeSetBaseUri: the first <base href> wins, resolved against the given base.
    for (const el of J.allElements(doc)) {
      if (J.normalName(el) === 'base' && J.hasAttr(el, 'href')) {
        const href = absolute(baseUri, J.attr(el, 'href'));
        if (href !== '') base = href;
        break;
      }
    }
    baseUris.set(doc, base);
    return doc;
  },

  /** `Jsoup.parse(InputStream, null, baseUri)` (jsoup DataUtil): a byte-order mark decides the charset; otherwise the
   * first 5 KB are read as UTF-8 and a `<meta http-equiv=content-type>` or `<meta charset>` there names it; else
   * UTF-8. A charset Java does not know is ignored. */
  parseBytes(bytes: Uint8Array, baseUri = ''): JDocument {
    const bom = bomOf(bytes);
    if (bom !== null) return Jsoup.parse(JavaCharsets.decode(bytes.subarray(bom.skip), JavaCharsets.forName(bom.name)!), baseUri);
    const head = bytes.length > 5120 ? bytes.subarray(0, 5120) : bytes;
    const first = htmlParse(new TextDecoder('utf-8', { fatal: false }).decode(head));
    let found: string | null = null;
    for (const meta of J.select(first, 'meta[http-equiv=content-type], meta[charset]')) {
      if (J.hasAttr(meta, 'http-equiv')) found = Jsoup.charsetFromContentType(J.attr(meta, 'content'));
      if (found === null && J.hasAttr(meta, 'charset')) found = J.attr(meta, 'charset');
      if (found !== null) break;
    }
    if (found !== null) {
      const enc = JavaCharsets.forName(kotlinTrim(found).replace(/["']/g, ''));
      if (enc !== null && !JavaCharsets.isUtf8(enc)) return Jsoup.parse(JavaCharsets.decode(bytes, enc), baseUri);
    }
    return Jsoup.parse(new TextDecoder('utf-8', { fatal: false }).decode(bytes), baseUri);
  },

  /** jsoup `DataUtil.getCharsetFromContentType`. */
  charsetFromContentType(contentType: string | null): string | null {
    if (contentType === null) return null;
    const m = /\bcharset=\s*(?:["'])?([^\s,;"']*)/i.exec(contentType);
    if (m === null) return null;
    const charset = kotlinTrim(m[1]!).replace(/charset=/g, '');
    return charset === '' ? null : charset;
  },

  /** The base URI the node's document was parsed with (after any `<base href>`). */
  baseUriOf(node: JNode): string {
    let n: JNode = node;
    for (let p = parentOf(n); p !== null; p = parentOf(n)) n = p;
    return isDocument(n) ? (baseUris.get(n) ?? '') : '';
  },

  /** `Parser.unescapeEntities(s, inAttribute)` (jsoup Tokeniser.consumeCharacterReference). */
  unescapeEntities(s: string, inAttribute: boolean): string {
    if (!s.includes('&')) return s;
    let out = '';
    let i = 0;
    const n = s.length;
    while (i < n) {
      const amp = s.indexOf('&', i);
      if (amp < 0) {
        out += s.substring(i);
        break;
      }
      out += s.substring(i, amp);
      i = amp + 1;
      const ref = charRef(s, i, inAttribute);
      if (ref === null) out += '&';
      else {
        out += ref.text;
        i = ref.end;
      }
    }
    return out;
  },

  /** jsoup `StringUtil.resolve(base, rel)`, through the OkHttp port. */
  absolute: (base: string, rel: string): string => absolute(base, rel),
};

function bomOf(b: Uint8Array): { name: string; skip: number } | null {
  if (b.length >= 4 && b[0] === 0x00 && b[1] === 0x00 && b[2] === 0xfe && b[3] === 0xff) return { name: 'UTF-32BE', skip: 4 };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xfe && b[2] === 0x00 && b[3] === 0x00) return { name: 'UTF-32LE', skip: 4 };
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return { name: 'UTF-16BE', skip: 2 };
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return { name: 'UTF-16LE', skip: 2 };
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { name: 'UTF-8', skip: 3 };
  return null;
}

/** parse5 (scripting on) keeps `<noscript>` as raw text; jsoup parses its content as markup. */
function reparseNoscript(doc: JDocument): void {
  const isNoscript = (el: JElement): boolean => J.normalName(el) === 'noscript' && el.namespaceURI === HTML_NS;
  const work = J.allElements(doc).filter(isNoscript);
  // A noscript inside one is raw text again after the re-parse, so the new ones are queued too.
  while (work.length > 0) {
    const ns = work.pop()!;
    if (ns.childNodes.length === 0 || ns.childNodes.some((n) => !isText(n))) continue;
    const raw = ns.childNodes.map((n) => (n as TextNode).value).join('');
    if (!raw.includes('<') && !raw.includes('&')) continue;
    const frag = parseFragment(defaultTreeAdapter.createElement('div', HTML_NS as never, []), raw, {});
    adoptTemplates(frag);
    ns.childNodes = [];
    for (const n of frag.childNodes) {
      (n as { parentNode: ParentNode | null }).parentNode = ns;
      ns.childNodes.push(n);
      if (isElement(n)) work.push(...J.allElements(n).filter(isNoscript));
    }
  }
}

// ---- entities

let baseSet: Set<string> | null = null;
let fullMap: Map<string, string> | null = null;

/** Names jsoup decodes without a ';' (its "base" set, the HTML legacy list). */
const baseEntities = (): Set<string> => (baseSet ??= new Set(Object.keys(HTML_ENTITIES).filter((k) => !k.endsWith(';'))));
/** Every named entity (without the ';') and its text. */
const namedEntities = (): Map<string, string> =>
  (fullMap ??= new Map(Object.entries(HTML_ENTITIES).filter(([k]) => k.endsWith(';')).map(([k, v]) => [k.substring(0, k.length - 1), v])));

const WIN1252 = [
  0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
  0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
];

const isAsciiDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;
const isAsciiAlpha = (c: number): boolean => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
const isHex = (c: number): boolean => isAsciiDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);

function charRef(s: string, start: number, inAttribute: boolean): { text: string; end: number } | null {
  const n = s.length;
  if (start >= n) return null;
  const c0 = s.charCodeAt(start);
  if (c0 === 0x09 || c0 === 0x0a || c0 === 0x0d || c0 === 0x0c || c0 === 0x20 || c0 === 0x3c || c0 === 0x26) return null;
  let i = start;
  if (c0 === 0x23) {
    // '#'
    i++;
    let hex = false;
    if (i < n && (s.charCodeAt(i) === 0x78 || s.charCodeAt(i) === 0x58)) {
      hex = true;
      i++;
    }
    const digitsStart = i;
    while (i < n && (hex ? isHex(s.charCodeAt(i)) : isAsciiDigit(s.charCodeAt(i)))) i++;
    if (i === digitsStart) return null;
    const num = s.substring(digitsStart, i);
    if (i < n && s.charCodeAt(i) === 0x3b) i++;
    let charval = -1;
    const parsed = parseInt(num, hex ? 16 : 10);
    if (Number.isFinite(parsed) && parsed <= 0x7fffffff) charval = parsed; // Integer.valueOf overflows past 2^31-1
    if (charval === -1 || charval > 0x10ffff || charval === 0) return { text: '�', end: i };
    if (charval >= 0x80 && charval < 0x80 + WIN1252.length) charval = WIN1252[charval - 0x80]!;
    // A surrogate code is kept as a lone surrogate, as jsoup's appendCodePoint does.
    return { text: charval >= 0xd800 && charval <= 0xdfff ? String.fromCharCode(charval) : String.fromCodePoint(charval), end: i };
  }
  // Named: ASCII letters then ASCII digits (CharacterReader.consumeLetterThenDigitSequence).
  while (i < n && isAsciiAlpha(s.charCodeAt(i))) i++;
  while (i < n && isAsciiDigit(s.charCodeAt(i))) i++;
  let name = s.substring(start, i);
  const looksLegit = i < n && s.charCodeAt(i) === 0x3b;
  const found = baseEntities().has(name) || (namedEntities().has(name) && looksLegit);
  if (!found) {
    if (inAttribute) return null;
    const prefix = findPrefix(name);
    if (prefix === '') return null;
    name = prefix;
    i = start + prefix.length;
  }
  if (inAttribute && i < n) {
    const c = s.charCodeAt(i);
    if (isAsciiAlpha(c) || isAsciiDigit(c) || c === 0x3d) return null;
  }
  if (i < n && s.charCodeAt(i) === 0x3b) i++;
  const text = namedEntities().get(name) ?? HTML_ENTITIES[name]!;
  return { text, end: i };
}

/** jsoup `Entities.findPrefix`: the longest legacy entity name name starts with, or ''. */
function findPrefix(name: string): string {
  for (let len = name.length; len > 0; len--) {
    const p = name.substring(0, len);
    if (baseEntities().has(p)) return p;
  }
  return '';
}

function absolute(base: string, rel: string): string {
  // eslint-disable-next-line no-control-regex
  const r = rel.replace(/[\x00-\x1f]/g, '');
  // eslint-disable-next-line no-control-regex
  const b = base.replace(/[\x00-\x1f]/g, '');
  const baseUrl = HttpUrl.parse(b);
  if (baseUrl !== null) {
    const resolved = baseUrl.resolve(r);
    if (resolved !== null) return resolved.toString();
  } else {
    const abs = HttpUrl.parse(r);
    if (abs !== null) return abs.toString();
  }
  // Java's URL failed: jsoup keeps a non-http absolute URI (tel:, mailto:) as written, anything else is "".
  if (/^[a-zA-Z][a-zA-Z0-9+\-.]*:/.test(r)) {
    const scheme = r.substring(0, r.indexOf(':'));
    if (!kotlinEqualsIgnoreCase(scheme, 'http') && !kotlinEqualsIgnoreCase(scheme, 'https')) return r;
  }
  return '';
}

// ---------------------------------------------------------------------------------------------- tags

/** jsoup 1.24.1 Tag options. */
export const JsoupTag = {
  KNOWN: 1,
  VOID: 2,
  BLOCK: 4,
  INLINE_CONTAINER: 8,
  PRESERVE_WHITESPACE: 64,
  RC_DATA: 128,
  DATA: 256,
  FORM_SUBMITTABLE: 512,
  TEXT_BOUNDARY: 1024,
};

const TAG_HTML: Map<string, number> = (() => {
  const m = new Map<string, number>();
  const set = (names: string, option: number): void => {
    for (const n of names.split(' ')) m.set(n, (m.get(n) ?? 0) | option | JsoupTag.KNOWN);
  };
  set(
    'html head body frameset script noscript style meta link title frame noframes section nav aside hgroup header footer p h1 h2 h3 h4 h5 h6 dialog search ul ol pre div blockquote hr address figure figcaption form fieldset dl dt dd li table caption thead tfoot tbody colgroup col tr th td details menu plaintext template article main center dir applet marquee listing',
    JsoupTag.BLOCK,
  );
  set(
    'object base font tt i b u big small em strong dfn code samp kbd var cite abbr time acronym mark ruby rt rp rtc a img wbr map q sub sup bdo iframe embed span input select textarea label audio video canvas optgroup option legend datalist keygen output progress meter area param source track summary basefont bgsound data bdi s strike nobr ins del button picture slot rb',
    0,
  );
  set('title p h1 h2 h3 h4 h5 h6 pre address li th td script style', JsoupTag.INLINE_CONTAINER);
  set('meta link base frame img br wbr embed hr input keygen col area basefont bgsound param source track', JsoupTag.VOID);
  set('pre listing plaintext title textarea script', JsoupTag.PRESERVE_WHITESPACE);
  set('title textarea', JsoupTag.RC_DATA);
  set('iframe noembed noframes script style xmp', JsoupTag.DATA);
  set('input keygen object select textarea', JsoupTag.FORM_SUBMITTABLE);
  set('button input select textarea option output progress meter img picture audio video canvas object embed iframe', JsoupTag.TEXT_BOUNDARY);
  return m;
})();

const tagCache = new WeakMap<JElement, number>();

function tagOf(el: JElement): number {
  const hit = tagCache.get(el);
  if (hit !== undefined) return hit;
  const name = J.normalName(el);
  let v = 0;
  switch (el.namespaceURI as string) {
    case HTML_NS:
      v = TAG_HTML.get(name) ?? 0;
      break;
    case SVG_NS:
      v = name === 'svg' || name === 'femerge' || name === 'femergenode' ? JsoupTag.KNOWN | JsoupTag.BLOCK : name === 'text' ? JsoupTag.KNOWN : name === 'script' ? JsoupTag.KNOWN | JsoupTag.DATA : 0;
      break;
    case MATH_NS:
      v = name === 'math' ? JsoupTag.KNOWN | JsoupTag.BLOCK : ['mi', 'mo', 'msup', 'mn', 'mtext'].includes(name) ? JsoupTag.KNOWN : 0;
      break;
  }
  tagCache.set(el, v);
  return v;
}

const tagHas = (el: JElement, option: number): boolean => (tagOf(el) & option) !== 0;
const isBlockTag = (el: JElement): boolean => tagHas(el, JsoupTag.BLOCK);
const isInlineTag = (el: JElement): boolean => !tagHas(el, JsoupTag.BLOCK);
const isKnownTag = (el: JElement): boolean => tagHas(el, JsoupTag.KNOWN);
const isHtmlNs = (el: JElement): boolean => (el.namespaceURI as string) === HTML_NS;

// ---------------------------------------------------------------------------------------------- node kinds

const inDataTag = (t: TextNode): boolean => {
  const p = parentOf(t);
  return isElement(p) && tagHas(p, JsoupTag.DATA);
};
/** A jsoup TextNode: text that is not inside a data tag. */
const isTextNode = (n: JNode | null | undefined): n is TextNode => isText(n) && !inDataTag(n);
/** A jsoup DataNode: the content of script, style and the other data tags. */
const isDataNode = (n: JNode): n is TextNode => isText(n) && inDataTag(n);

function nextSibling(n: JNode): JNode | null {
  const p = parentOf(n);
  if (p === null) return null;
  const k = kids(p);
  const i = k.indexOf(n);
  return i >= 0 && i + 1 < k.length ? k[i + 1]! : null;
}

function previousSibling(n: JNode): JNode | null {
  const p = parentOf(n);
  if (p === null) return null;
  const k = kids(p);
  const i = k.indexOf(n);
  return i > 0 ? k[i - 1]! : null;
}

/** jsoup StringUtil.isWhitespace. */
const isJWhitespace = (c: number): boolean => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d;
const isActuallyWhitespace = (c: number): boolean => isJWhitespace(c) || c === 0xa0;

/** jsoup StringUtil.isBlank. */
export function jsoupIsBlank(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (!isJWhitespace(s.charCodeAt(i))) return false;
  return true;
}

const isBlankText = (n: JNode | null): boolean => n !== null && isTextNode(n) && jsoupIsBlank(n.value);

/** Java String.trim(): strips chars <= U+0020 from both ends. */
export function javaTrim(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s.charCodeAt(start) <= 0x20) start++;
  while (end > start && s.charCodeAt(end - 1) <= 0x20) end--;
  return start === 0 && end === s.length ? s : s.substring(start, end);
}

/** jsoup StringUtil.appendNormalisedWhitespace. */
function normalisedWhitespace(s: string, stripLeading: boolean): string {
  let out = '';
  let lastWasWhite = false;
  let reachedNonWhite = false;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (isActuallyWhitespace(c)) {
      if ((stripLeading && !reachedNonWhite) || lastWasWhite) continue;
      out += ' ';
      lastWasWhite = true;
    } else if (c !== 0x200b && c !== 0xad) {
      out += ch;
      lastWasWhite = false;
      reachedNonWhite = true;
    }
  }
  return out;
}

/** jsoup StringUtil.normaliseWhitespace. */
export const normaliseWhitespace = (s: string): string => normalisedWhitespace(s, false);

// ---------------------------------------------------------------------------------------------- traversal

/** jsoup NodeTraversor, iterative: head on the way down, tail on the way up, root included. head returning false skips
 * the node's children and its tail. next is the node's next sibling. */
function traverse(root: JNode, head: (n: JNode, depth: number) => boolean, tail: (n: JNode, depth: number, next: JNode | null) => void): void {
  const nodes: JNode[] = [root];
  const index: number[] = [-1];
  const nexts: (JNode | null)[] = [null];
  if (!head(root, 0)) return;
  while (nodes.length > 0) {
    const top = nodes[nodes.length - 1]!;
    const i = index[index.length - 1]! + 1;
    const k = kids(top);
    if (i < k.length) {
      index[index.length - 1] = i;
      const child = k[i]!;
      const next = i + 1 < k.length ? k[i + 1]! : null;
      if (head(child, nodes.length)) {
        nodes.push(child);
        index.push(-1);
        nexts.push(next);
      }
    } else {
      nodes.pop();
      index.pop();
      tail(top, nodes.length, nexts.pop()!);
    }
  }
}

function collect(el: JElement, out: JElement[]): void {
  // Iterative pre-order, so a deeply nested page cannot overflow the stack.
  const stack: JElement[] = [el];
  while (stack.length > 0) {
    const e = stack.pop()!;
    out.push(e);
    const k = e.childNodes as JNode[];
    for (let i = k.length - 1; i >= 0; i--) {
      const x = k[i]!;
      if (isElement(x)) stack.push(x);
    }
  }
}

// ---------------------------------------------------------------------------------------------- J: jsoup calls

const htmlElementOf = (doc: JDocument): JElement | null => (doc.childNodes as JNode[]).find((n): n is JElement => isElement(n) && J.normalName(n) === 'html') ?? null;

export const J = {
  /** jsoup normalName(): the lower-case tag name. */
  normalName: (el: JElement): string => el.tagName.toLowerCase(),

  /** jsoup parent(): null at the top (the html element's parent is the document). */
  parent: (el: JElement): JElement | null => parentElement(el),

  /** jsoup parents(): every ancestor element, nearest first. */
  parents(el: JElement): JElement[] {
    const out: JElement[] = [];
    for (let p = parentElement(el); p !== null; p = parentElement(p)) out.push(p);
    return out;
  },

  /** jsoup children(): child elements. */
  children: (el: JElement | JDocument): JElement[] => (el.childNodes as JNode[]).filter(isElement),

  /** Every element under (and including) el, or every element of a document, in document order. */
  allElements(root: JElement | JDocument): JElement[] {
    const out: JElement[] = [];
    if (isElement(root)) collect(root, out);
    else for (const n of root.childNodes as JNode[]) if (isElement(n)) collect(n, out);
    return out;
  },

  /** jsoup attr(key) (key ignores case; "" when missing); `abs:key` resolves against the base URI. */
  attr(el: JElement, key: string): string {
    if (key.length > 4 && key.substring(0, 4).toLowerCase() === 'abs:') {
      const raw = attrIgnoreCase(el, key.substring(4));
      if (raw === null) return '';
      return absolute(Jsoup.baseUriOf(el), raw);
    }
    return attrIgnoreCase(el, key) ?? '';
  },

  /** jsoup hasAttr(key) (key ignores case; `abs:key` when the attribute resolves to something). */
  hasAttr(el: JElement, key: string): boolean {
    if (key.length > 4 && key.substring(0, 4).toLowerCase() === 'abs:') return attrIgnoreCase(el, key.substring(4)) !== null && J.attr(el, key) !== '';
    return attrIgnoreCase(el, key) !== null;
  },

  /** Attributes in document order, as jsoup keys them. */
  attributes: (el: JElement): [string, string][] => el.attrs.map((a) => [attrKey(a), a.value]),

  /** jsoup text() (an element), or Document.text(). */
  text(n: JElement | JDocument): string {
    const el = isElement(n) ? n : htmlElementOf(n);
    if (el === null) return '';
    return javaTrim(textAccumulate(el));
  },

  /** jsoup wholeText(): every text node's text as written, a `<br>` as "\n". */
  wholeText(el: JElement): string {
    let b = '';
    traverse(
      el,
      (n) => {
        if (isTextNode(n)) b += n.value;
        else if (isElement(n) && J.normalName(n) === 'br') b += '\n';
        return true;
      },
      () => {},
    );
    return b;
  },

  /** jsoup data(): the content of data nodes (script, style, ...) and comments under this element. */
  data(el: JElement): string {
    let b = '';
    traverse(
      el,
      (n) => {
        if (isDataNode(n)) b += n.value;
        else if (isComment(n)) b += n.data;
        return true;
      },
      () => {},
    );
    return b;
  },

  /** jsoup hasText(): a non-blank text node somewhere under this element. */
  hasText(el: JElement): boolean {
    let found = false;
    traverse(
      el,
      (n) => {
        if (found) return false;
        if (isTextNode(n) && !jsoupIsBlank(n.value)) found = true;
        return !found;
      },
      () => {},
    );
    return found;
  },

  /** jsoup html(): the inner HTML, pretty printed the way jsoup's default output settings print it, trimmed. */
  html(el: JElement): string {
    if (tagHas(el, JsoupTag.VOID) && isHtmlNs(el)) return '';
    const k = el.childNodes as JNode[];
    if (k.length === 0) return '';
    const printer = new PrettyPrinter(k[0]!);
    for (const child of [...k]) printer.traverse(child);
    return javaTrim(printer.out);
  },

  /** jsoup select(css): matching elements under (and including) el, or in the whole document. */
  select(root: JElement | JDocument, css: string): JElement[] {
    const sel = JsoupSelector.parse(css);
    return J.allElements(root).filter((e) => sel.matches(e, isElement(root) ? root : null));
  },

  /** jsoup selectFirst(css). */
  selectFirst(root: JElement | JDocument, css: string): JElement | null {
    const sel = JsoupSelector.parse(css);
    for (const e of J.allElements(root)) if (sel.matches(e, isElement(root) ? root : null)) return e;
    return null;
  },

  /** jsoup hasClass(name) (ignores case). */
  hasClass(el: JElement, name: string): boolean {
    const cls = attrIgnoreCase(el, 'class') ?? '';
    return cls.split(/[ \t\n\f\r]+/).some((c) => c !== '' && kotlinEqualsIgnoreCase(c, name));
  },

  isBlock: (el: JElement): boolean => isBlockTag(el),

  /** jsoup Document.body(): the html element's first body or frameset child. */
  body(doc: JDocument): JElement | null {
    const html = htmlElementOf(doc);
    if (html === null) return null;
    return J.children(html).find((c) => J.normalName(c) === 'body' || J.normalName(c) === 'frameset') ?? null;
  },

  /** jsoup Document.title(): the head's first title, whitespace normalised and trimmed; "" when there is none. */
  title(doc: JDocument): string {
    const html = htmlElementOf(doc);
    if (html === null) return '';
    const head = J.children(html).find((c) => J.normalName(c) === 'head') ?? null;
    const title = head === null ? null : J.selectFirst(head, 'title');
    return title === null ? '' : javaTrim(normaliseWhitespace(J.text(title)));
  },
};

// ---------------------------------------------------------------------------------------------- TextAccumulator

/** jsoup Element.TextAccumulator (1.24.1). */
function textAccumulate(root: JElement): string {
  let accum = '';
  const lastIsSpace = (): boolean => accum.length > 0 && accum[accum.length - 1] === ' ';
  const write = (s: string): void => {
    accum += s;
  };
  const preserveWhitespace = (node: JNode | null): boolean => {
    if (!isElement(node)) return false;
    let el: JElement | null = node;
    let i = 0;
    do {
      if (tagHas(el!, JsoupTag.PRESERVE_WHITESPACE)) return true;
      el = parentElement(el!);
      i++;
    } while (i < 6 && el !== null);
    return false;
  };
  const needsLeadingSeparator = (el: JElement): boolean =>
    isBlockTag(el) || J.normalName(el) === 'br' || (tagHas(el, JsoupTag.TEXT_BOUNDARY) && el.childNodes.length > 0 && J.hasText(el));
  const needsTrailingSeparator = (el: JElement): boolean => tagHas(el, JsoupTag.TEXT_BOUNDARY) || !isInlineTag(el) || J.children(el).some(isBlockTag);
  traverse(
    root,
    (node) => {
      if (isTextNode(node)) {
        if (preserveWhitespace(parentOf(node))) write(node.value);
        else write(normalisedWhitespace(node.value, accum.length === 0 ? false : lastIsSpace()));
      } else if (isElement(node)) {
        if (accum.length > 0 && needsLeadingSeparator(node) && !lastIsSpace()) write(' ');
      }
      return true;
    },
    (node, _depth, next) => {
      if (!isElement(node)) return;
      if (needsTrailingSeparator(node) && next !== null && (isTextNode(next) || (isElement(next) && isInlineTag(next))) && !lastIsSpace()) write(' ');
    },
  );
  return accum;
}

// ---------------------------------------------------------------------------------------------- Printer.Pretty

const BOOLEAN_ATTRIBUTES = new Set(
  'allowfullscreen async autofocus checked compact declare default defer disabled formnovalidate hidden inert ismap itemscope multiple muted nohref noresize noshade novalidate nowrap open readonly required reversed seamless selected sortable truespeed typemustmatch'.split(' '),
);

/** jsoup Printer.Pretty (1.24.1), the default html() output. */
class PrettyPrinter {
  out = '';
  private preserveWhitespace = false;

  constructor(private readonly root: JNode) {
    for (let n: JNode | null = root; n !== null; n = parentOf(n)) {
      if (isElement(n) && tagHas(n, JsoupTag.PRESERVE_WHITESPACE)) {
        this.preserveWhitespace = true;
        break;
      }
    }
  }

  traverse(node: JNode): void {
    traverse(
      node,
      (n, depth) => {
        this.head(n, depth);
        return !(isElement(n) && PrettyPrinter.isHtmlVoid(n)); // SKIP_ENTIRELY: no children, no tail
      },
      (n, depth) => {
        if (isElement(n)) this.addTail(n, depth);
      },
    );
  }

  private static isHtmlVoid = (el: JElement): boolean => isHtmlNs(el) && tagHas(el, JsoupTag.VOID);

  private head(node: JNode, depth: number): void {
    if (isTextNode(node)) this.addText(node, 0, depth);
    else if (isElement(node)) this.addHead(node, depth);
    else {
      if (this.shouldIndent(node)) this.indent(depth);
      this.leafHtml(node);
    }
  }

  private indent(depth: number): void {
    this.out += `\n${' '.repeat(depth < 30 ? depth : 30)}`;
  }

  private addHead(el: JElement, depth: number): void {
    if (this.shouldIndent(el)) this.indent(depth);
    this.outerHtmlHead(el);
    const k = el.childNodes as JNode[];
    if (isHtmlNs(el) && ['pre', 'listing', 'textarea'].includes(J.normalName(el)) && k.length > 0 && isTextNode(k[0])) {
      const t = (k[0] as TextNode).value;
      if (t.startsWith('\n') || t.startsWith('\r')) this.out += '\n';
    }
    if (tagHas(el, JsoupTag.PRESERVE_WHITESPACE)) this.preserveWhitespace = true;
  }

  private addTail(el: JElement, depth: number): void {
    const k = el.childNodes as JNode[];
    if (this.shouldIndent(PrettyPrinter.nextNonBlank(k.length === 0 ? null : k[0]!))) this.indent(depth);
    if (k.length > 0) this.out += `</${J.normalName(el)}>`;
    if (this.preserveWhitespace && tagHas(el, JsoupTag.PRESERVE_WHITESPACE)) {
      for (let p = parentElement(el); p !== null; p = parentElement(p)) if (tagHas(p, JsoupTag.PRESERVE_WHITESPACE)) return;
      this.preserveWhitespace = false;
    }
  }

  private addText(node: TextNode, textOptions: number, depth: number): void {
    let options = textOptions;
    if (!this.preserveWhitespace) {
      options |= 4;
      options = this.textTrim(node, options);
      if (!jsoupIsBlank(node.value) && PrettyPrinter.isBlockEl(parentOf(node)) && this.shouldIndent(node)) this.indent(depth);
    }
    this.escape(node.value, options | 1);
  }

  private textTrim(node: TextNode, options: number): number {
    let o = options;
    if (!PrettyPrinter.isBlockEl(parentOf(node))) return o;
    const prev = previousSibling(node);
    let next = nextSibling(node);
    if (!(isElement(prev) && !PrettyPrinter.isBlockEl(prev))) {
      if (prev === null || (!isTextNode(prev) && this.shouldIndent(prev))) o |= 8;
    }
    if (next === null || (!isTextNode(next) && this.shouldIndent(next))) {
      o |= 16;
    } else {
      next = PrettyPrinter.nextNonBlank(next);
      if (next !== null && isTextNode(next)) {
        const v = next.value;
        if (v.length > 0 && isJWhitespace(v.codePointAt(0)!)) o |= 16;
      }
    }
    return o;
  }

  private shouldIndent(node: JNode | null): boolean {
    if (node === null || node === this.root || this.preserveWhitespace || isBlankText(node)) return false;
    if (PrettyPrinter.isBlockEl(node)) return true;
    const prev = PrettyPrinter.previousNonBlank(node);
    if (PrettyPrinter.isBlockEl(prev)) return true;
    const parent = parentOf(node);
    if (!PrettyPrinter.isBlockEl(parent) || (isElement(parent) && tagHas(parent, JsoupTag.INLINE_CONTAINER)) || !PrettyPrinter.hasNonTextNodes(parent!)) return false;
    return prev === null || (!isTextNode(prev) && (PrettyPrinter.isBlockEl(prev) || !isElement(prev)));
  }

  private static isBlockEl(node: JNode | null): boolean {
    if (!isElement(node)) return false;
    if (J.normalName(node) === 'br') return true;
    if (isBlockTag(node)) return true;
    return !isKnownTag(node) && (isDocument(parentOf(node)) || PrettyPrinter.hasChildBlocks(node));
  }

  private static hasChildBlocks(el: JElement): boolean {
    let i = 0;
    for (const c of el.childNodes as JNode[]) {
      if (!isElement(c)) continue;
      if (i >= 5) break;
      if (isBlockTag(c) || !isKnownTag(c)) return true;
      i++;
    }
    return false;
  }

  private static hasNonTextNodes(el: JNode): boolean {
    let i = 0;
    for (const c of kids(el)) {
      if (i >= 5) break;
      if (!isTextNode(c)) return true;
      i++;
    }
    return false;
  }

  private static previousNonBlank(node: JNode): JNode | null {
    let p = previousSibling(node);
    while (isBlankText(p)) p = previousSibling(p!);
    return p;
  }

  private static nextNonBlank(node: JNode | null): JNode | null {
    let n = node;
    while (isBlankText(n)) n = nextSibling(n!);
    return n;
  }

  private outerHtmlHead(el: JElement): void {
    const tag = J.normalName(el);
    this.out += `<${tag}`;
    for (const [key, value] of J.attributes(el)) {
      this.out += ` ${key}`;
      const collapse = BOOLEAN_ATTRIBUTES.has(key.toLowerCase()) && (value === '' || kotlinEqualsIgnoreCase(value, key));
      if (!collapse) {
        this.out += '="';
        this.escape(value, 2);
        this.out += '"';
      }
    }
    const isVoid = PrettyPrinter.isHtmlVoid(el);
    if (el.childNodes.length === 0 || isVoid) {
      if (!isHtmlNs(el) && isKnownTag(el)) this.out += ' />';
      else if (isVoid) this.out += '>';
      else this.out += `></${tag}>`;
    } else {
      this.out += '>';
    }
  }

  private leafHtml(node: JNode): void {
    if (isComment(node)) this.out += `<!--${node.data}-->`;
    else if (isText(node)) this.out += node.value; // a data node is written as is
    else if (node.nodeName === '#documentType') this.out += `<!doctype ${(node as { name: string }).name ?? ''}>`;
  }

  /** jsoup Entities.escape in base mode, UTF-8: options 1 text, 2 attribute, 4 normalise, 8 trim leading, 16 trim
   * trailing. */
  private escape(s: string, options: number): void {
    let lastWasWhite = false;
    let reachedNonWhite = false;
    let pendingSpace = false;
    let i = 0;
    while (i < s.length) {
      const c = s.codePointAt(i)!;
      const width = c > 0xffff ? 2 : 1;
      if ((options & 4) !== 0) {
        if (isJWhitespace(c)) {
          if ((options & 8) !== 0 && !reachedNonWhite) {
            // trimmed
          } else if (lastWasWhite) {
            // collapsed
          } else if ((options & 16) !== 0) {
            pendingSpace = true;
          } else {
            this.out += ' ';
            lastWasWhite = true;
          }
          i += width;
          continue;
        }
        lastWasWhite = false;
        reachedNonWhite = true;
        if (pendingSpace) {
          this.out += ' ';
          pendingSpace = false;
        }
      }
      this.appendEscaped(c, options);
      i += width;
    }
  }

  private appendEscaped(c: number, options: number): void {
    if (c >= 0x10000) {
      this.out += String.fromCodePoint(c);
      return;
    }
    switch (c) {
      case 0x26:
        this.out += '&amp;';
        return;
      case 0xa0:
        this.out += '&nbsp;';
        return;
      case 0x3c:
        this.out += '&lt;';
        return;
      case 0x3e:
        this.out += '&gt;';
        return;
      case 0x22:
        this.out += (options & 2) !== 0 ? '&quot;' : '"';
        return;
      case 0x27:
        this.out += (options & 2) !== 0 && (options & 1) !== 0 ? '&apos;' : "'";
        return;
      case 0x09:
      case 0x0a:
      case 0x0d:
        this.out += String.fromCharCode(c);
        return;
      default:
        if (c < 0x20 || (c >= 0xd800 && c <= 0xdfff)) this.out += `&#x${c.toString(16)};`;
        else this.out += String.fromCharCode(c);
    }
  }
}

// ---------------------------------------------------------------------------------------------- selectors

class SelectorError extends Error {}

interface Attr {
  readonly key: string;
  readonly op: string;
  readonly value: string;
}

interface Compound {
  readonly tag: string | null;
  readonly classes: readonly string[];
  readonly ids: readonly string[];
  readonly attrs: readonly Attr[];
}

interface SelStep {
  readonly combinator: string;
  readonly compound: Compound;
}

/** The subset of jsoup's CSS selectors the importer uses: groups (`a, b`), descendant (` `) and child (`>`)
 * combinators, and compounds of `tag`, `*`, `.class`, `#id`, `[attr]`, `[attr=v]`, `[attr^=v]`, `[attr$=v]`,
 * `[attr*=v]`, `[attr!=v]`. `=` ignores case against the trimmed attribute, the others compare lower-cased text;
 * class names ignore case. */
export class JsoupSelector {
  private static readonly cache = new Map<string, JsoupSelector>();

  private constructor(private readonly groups: readonly (readonly SelStep[])[]) {}

  static parse(css: string): JsoupSelector {
    const hit = JsoupSelector.cache.get(css);
    if (hit !== undefined) return hit;
    const groups: SelStep[][] = [];
    for (const group of splitTop(css, ',')) {
      const steps: SelStep[] = [];
      const r = new Reader(group.trim());
      let combinator = '';
      while (!r.atEnd) {
        const hadSpace = r.skipSpaces();
        if (r.atEnd) break;
        if (r.peek === '>') {
          r.pos++;
          r.skipSpaces();
          combinator = '>';
        } else if (steps.length > 0 && hadSpace) {
          combinator = ' ';
        }
        steps.push({ combinator: steps.length === 0 ? '' : combinator, compound: readCompound(r) });
        combinator = '';
      }
      if (steps.length === 0) throw new SelectorError(`Empty selector: ${css}`);
      groups.push(steps);
    }
    const sel = new JsoupSelector(groups);
    if (JsoupSelector.cache.size < 256) JsoupSelector.cache.set(css, sel);
    return sel;
  }

  /** root bounds the ancestors a combinator may use (null: the whole document). */
  matches(el: JElement, root: JElement | null): boolean {
    return this.groups.some((steps) => matchFrom(steps, steps.length - 1, el, root));
  }
}

function matchFrom(steps: readonly SelStep[], index: number, el: JElement, root: JElement | null): boolean {
  const step = steps[index]!;
  if (!compoundMatches(step.compound, el)) return false;
  if (index === 0) return true;
  if (el === root) return false;
  if (step.combinator === '>') {
    const p = parentElement(el);
    return p !== null && matchFrom(steps, index - 1, p, root);
  }
  for (let p = parentElement(el); p !== null; p = parentElement(p)) {
    if (matchFrom(steps, index - 1, p, root)) return true;
    if (p === root) break;
  }
  return false;
}

function splitTop(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote !== null) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '[' || c === '(') depth++;
    else if (c === ']' || c === ')') depth--;
    else if (c === sep && depth === 0) {
      out.push(s.substring(start, i));
      start = i + 1;
    }
  }
  out.push(s.substring(start));
  return out;
}

class Reader {
  pos = 0;
  constructor(readonly s: string) {}
  get atEnd(): boolean {
    return this.pos >= this.s.length;
  }
  get peek(): string {
    return this.s[this.pos]!;
  }
  skipSpaces(): boolean {
    const start = this.pos;
    while (!this.atEnd && ' \t\n\r\f'.includes(this.peek)) this.pos++;
    return this.pos > start;
  }
  readIdent(): string {
    const start = this.pos;
    while ((!this.atEnd && /[A-Za-z0-9_\-:|]/.test(this.peek)) || (!this.atEnd && this.peek.charCodeAt(0) > 0x7f)) this.pos++;
    return this.s.substring(start, this.pos);
  }
}

function readCompound(r: Reader): Compound {
  let tag: string | null = null;
  const classes: string[] = [];
  const ids: string[] = [];
  const attrs: Attr[] = [];
  if (!r.atEnd && r.peek === '*') r.pos++;
  else if (!r.atEnd && /[A-Za-z]/.test(r.peek)) tag = kotlinLowercase(r.readIdent());
  while (!r.atEnd) {
    const c = r.peek;
    if (c === '.') {
      r.pos++;
      classes.push(r.readIdent());
    } else if (c === '#') {
      r.pos++;
      ids.push(r.readIdent());
    } else if (c === '[') {
      const close = r.s.indexOf(']', r.pos);
      if (close < 0) throw new SelectorError(`Unclosed [: ${r.s}`);
      attrs.push(parseAttr(r.s.substring(r.pos + 1, close)));
      r.pos = close + 1;
    } else break;
  }
  if (tag === null && classes.length === 0 && ids.length === 0 && attrs.length === 0 && (r.atEnd || r.peek !== '*')) {
    if (!r.atEnd && !' \t\n\r\f>'.includes(r.peek)) throw new SelectorError(`Could not parse selector: ${r.s}`);
  }
  return { tag, classes, ids, attrs };
}

function parseAttr(body: string): Attr {
  const m = /^\s*([^\s=^$*!~]+)\s*(?:([\^$*!]?=)\s*(.*?))?\s*$/.exec(body);
  if (m === null) throw new SelectorError(`Bad attribute selector: ${body}`);
  const key = kotlinLowercase(kotlinTrim(m[1]!));
  const op = m[2] ?? '';
  let value = m[3] ?? '';
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) value = value.substring(1, value.length - 1);
  // jsoup normalises the value: trimmed and lower-cased (for '=', compared ignoring case anyway).
  value = op === '=' || op === '!=' ? javaTrim(value) : kotlinLowercase(javaTrim(value));
  return { key, op, value };
}

function attrMatches(a: Attr, el: JElement): boolean {
  const v = attrIgnoreCase(el, a.key);
  if (v === null) return false;
  switch (a.op) {
    case '':
      return true;
    case '=':
      return kotlinEqualsIgnoreCase(a.value, javaTrim(v));
    case '^=':
      return kotlinLowercase(v).startsWith(a.value);
    case '$=':
      return kotlinLowercase(v).endsWith(a.value);
    case '*=':
      return kotlinLowercase(v).includes(a.value);
    case '!=':
      return !kotlinEqualsIgnoreCase(a.value, javaTrim(v));
  }
  return false;
}

function compoundMatches(c: Compound, el: JElement): boolean {
  if (c.tag !== null && J.normalName(el) !== c.tag) return false;
  for (const cls of c.classes) if (!J.hasClass(el, cls)) return false;
  for (const id of c.ids) if ((attrIgnoreCase(el, 'id') ?? '') !== id) return false;
  for (const a of c.attrs) if (!attrMatches(a, el)) return false;
  return true;
}

/** Node access for the extractors that walk the tree themselves. */
export const JNodes = {
  children: (n: JNode): JNode[] => kids(n),
  /** A jsoup TextNode (not script/style content), and its text. */
  textOf: (n: JNode): string | null => (isTextNode(n) ? n.value : null),
};
