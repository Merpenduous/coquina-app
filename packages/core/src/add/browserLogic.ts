// Port of coquina_flutter lib/features/add/browser/browser_logic.dart (Todd's change 1.0.17: "Add a browser where
// there's an overlay button that says add to recipe box"). The pure rules behind the in-app browser: what the address
// bar loads, which links it follows, and how the page's HTML comes back.
//
// A browser for recipe sites, not the open web (Todd 2026-12-03, so the App Store does not rate Coquina 16+ for
// "Unrestricted web access"): a page loads here only when it is on a listed recipe site (importer/recipeSites.ts) or is
// a Google search with SafeSearch on. Every other page opens in the phone's own browser, never in Coquina's
// (browserStep). Images, scripts and frames inside a page are not navigation and are not limited.

import { HttpUrl } from '../importer/httpUrl';
import { isRecipeHost } from '../importer/recipeSites';

/**
 * The search engine: anything typed that is not a web address is searched here, with SafeSearch on (safe=active).
 * The query gets " recipe" added unless it already says recipe (searchUrl), so the results are mostly recipe sites.
 */
export const BROWSER_SEARCH_URL = 'https://www.google.com/search?safe=active&q=';

/** Dart Uri.encodeQueryComponent: spaces as +, the rest percent-encoded except unreserved characters. */
function encodeQueryComponent(s: string): string {
  return encodeURIComponent(s).replace(/%20/g, '+').replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** What the address bar loads for input: a web address as typed (https:// added when there is no scheme), anything else as a search. Null for an empty bar. */
export function addressToUrl(input: string): string | null {
  const text = input.trim();
  if (text === '') return null;
  const oneWord = !/\s/.test(text);
  if (oneWord) {
    const lower = text.toLowerCase();
    if (lower.startsWith('http://') || lower.startsWith('https://')) {
      const host = hostOf(text);
      if (host !== null && host !== '') return text;
    } else if (!lower.includes(':') || /^[^/]+:\d+(\/|$)/.test(lower)) {
      // "allrecipes.com/recipe/1" or "localhost:8080": a host with a dot (or a port) is an address.
      const host = hostOf(`https://${text}`) ?? '';
      if (host.includes('.') && !host.startsWith('.') && !host.endsWith('.')) return `https://${text}`;
      if (host === 'localhost') return `https://${text}`;
    }
  }
  return searchUrl(text);
}

/** The SafeSearch Google search for [text], with " recipe" added when the words don't already say recipe. */
export function searchUrl(text: string): string {
  const q = /recipe/i.test(text) ? text : `${text} recipe`;
  return `${BROWSER_SEARCH_URL}${encodeQueryComponent(q)}`;
}

/**
 * Search for recipes (Todd 2026-12-05: "waffles" opens a Google search for "waffles recipes" in the phone's browser).
 * SafeSearch on, as the in-app browser; " recipes" added unless the words already say recipe.
 */
export function recipesSearchUrl(text: string): string {
  const words = text.trim();
  const q = /recipe/i.test(words) ? words : `${words} recipes`;
  return `${BROWSER_SEARCH_URL}${encodeQueryComponent(q)}`;
}

/**
 * The Search for recipes box: a link (a whole address, a bare site such as "allrecipes.com/recipe/1", or shared text
 * with a link in it) is imported; any other words are searched for on Google. null for an empty box.
 */
export function searchOrLink(input: string): { kind: 'link' | 'search'; url: string } | null {
  const text = input.trim();
  if (text === '') return null;
  const inText = /[hH][tT][tT][pP][sS]?:\/\/[^\s<>"']+/.exec(text);
  if (inText !== null) return { kind: 'link', url: inText[0].replace(/[.,);!?]+$/, '') };
  const address = addressToUrl(text);
  if (address !== null && !address.startsWith(BROWSER_SEARCH_URL)) return { kind: 'link', url: address };
  return { kind: 'search', url: recipesSearchUrl(text) };
}

/** allow: load it here; openOutside: hand it to the phone (tel:, mailto:); block: ignore it. */
export type BrowserNavigation = 'allow' | 'openOutside' | 'block';

function schemeOf(url: string): string {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url.trim());
  return (m?.[1] ?? '').toLowerCase();
}

/**
 * Which kinds of address a web view loads at all: web pages; phone numbers and email addresses go to the phone's own
 * apps; anything else (javascript:, data:, file:, intent:, app links) is ignored. Frames inside a page follow only this
 * rule; whole pages also follow browserStep (the import browser) or stepShopStep (shopping).
 */
export function navigationFor(url: string): BrowserNavigation {
  const scheme = schemeOf(url);
  if (scheme === 'http' || scheme === 'https' || scheme === 'about') return 'allow';
  if (scheme === 'tel' || scheme === 'mailto') return 'openOutside';
  return 'block';
}

/** An http(s) address's canonical host (lower case, punycode, no trailing dot), or null when it is not a plain web
 * address on the default port: user names ("site.com@other.test"), a backslash in the host part, or a port such as
 * :8080 all give null, so a lookalike can never pass for a listed site. */
export function webHost(url: string): string | null {
  const raw = url.trim();
  const m = /^https?:\/\/([^/?#]*)/i.exec(raw);
  if (m === null || /[@\\\s]/.test(m[1]!)) return null;
  const u = HttpUrl.parse(raw);
  if (u === null || u.port !== HttpUrl.defaultPort(u.scheme)) return null;
  const host = u.host.replace(/\.$/, '');
  return host === '' ? null : host;
}

/** True when [url] is a page on a listed recipe site (importer/recipeSites.ts), http or https, any subdomain. */
export function isRecipeSiteUrl(url: string): boolean {
  const host = webHost(url);
  return host !== null && isRecipeHost(host);
}

/**
 * What the browser does with a page it is asked to open (a tapped link, a redirect, the address bar):
 * - load: open it here;
 * - loadInstead: open this other address here instead (a Google search with SafeSearch put back on; a Google result
 *   link unwrapped to the recipe page it points at);
 * - outside: hand it to the phone (its browser for web pages, the phone or email app for tel: and mailto:);
 * - block: ignore it.
 */
export type BrowserStep = { kind: 'load' } | { kind: 'loadInstead'; url: string } | { kind: 'outside'; url: string } | { kind: 'block' };

const GOOGLE_HOSTS = new Set(['google.com', 'www.google.com']);

/** "a=1&b=2" -> [["a","1"],["b","2"]], decoded ("+" is a space). */
function queryPairs(encodedQuery: string | null): [string, string][] {
  if (encodedQuery === null || encodedQuery === '') return [];
  const dec = (s: string): string => {
    try {
      return decodeURIComponent(s.replace(/\+/g, ' '));
    } catch {
      return s;
    }
  };
  return encodedQuery.split('&').map((kv) => {
    const i = kv.indexOf('=');
    return i < 0 ? [dec(kv), ''] : [dec(kv.slice(0, i)), dec(kv.slice(i + 1))];
  });
}

/** The page itself for Google's own wrappers: /url?q=<page> (or url=) and the AMP viewer /amp/s/<host/path>. */
function googleTarget(u: HttpUrl): string | null {
  const path = u.encodedPath;
  if (path === '/url') {
    const pairs = queryPairs(u.encodedQuery);
    const t = pairs.find(([k]) => k === 'q' || k === 'url')?.[1] ?? '';
    return /^https?:\/\//i.test(t) ? t : null;
  }
  const amp = /^\/amp\/(s\/)?(.+)$/.exec(path);
  if (amp !== null) return `${amp[1] !== undefined ? 'https' : 'http'}://${amp[2]}${u.encodedQuery !== null ? `?${u.encodedQuery}` : ''}`;
  return null;
}

/** The decision for a whole page (a top frame). [depth] stops a wrapper that points at another wrapper. */
function pageStep(url: string, depth: number): BrowserStep {
  const scheme = schemeOf(url);
  if (scheme === 'about') return { kind: 'load' };
  if (scheme === 'tel' || scheme === 'mailto') return { kind: 'outside', url };
  if (scheme !== 'http' && scheme !== 'https') return { kind: 'block' };
  const host = webHost(url);
  if (host === null) return { kind: 'outside', url };
  if (isRecipeHost(host)) return { kind: 'load' };
  if (GOOGLE_HOSTS.has(host)) {
    const u = HttpUrl.parse(url.trim())!;
    const path = u.encodedPath;
    if (path === '/search') {
      // SafeSearch stays on: a search without safe=active (Google's own search box, a "SafeSearch off" link) is
      // opened again with it.
      const pairs = queryPairs(u.encodedQuery);
      const safe = pairs.filter(([k]) => k === 'safe');
      if (safe.length === 1 && safe[0]![1] === 'active') return { kind: 'load' };
      const rest = (u.encodedQuery ?? '').split('&').filter((kv) => kv !== '' && !/^safe(=|$)/.test(kv));
      return { kind: 'loadInstead', url: `https://www.google.com/search?${['safe=active', ...rest].join('&')}` };
    }
    // Google's "unusual traffic" check, so a search can go on.
    if (path.startsWith('/sorry/')) return { kind: 'load' };
    const target = depth === 0 ? googleTarget(u) : null;
    if (target !== null) {
      const next = pageStep(target, depth + 1);
      return next.kind === 'load' ? { kind: 'loadInstead', url: target } : next;
    }
  }
  return { kind: 'outside', url };
}

/**
 * The import browser's rule for every page it is asked to open ([topFrame] false for a frame inside a page, which
 * follows only navigationFor). A whole page loads here only on a listed recipe site or as a SafeSearch Google search;
 * anything else on the web opens in the phone's browser, so Coquina's browser never shows it.
 */
export function browserStep(url: string, topFrame: boolean): BrowserStep {
  if (!topFrame) {
    // A frame's tel: or mailto: is not the person's tap: ignored, as before.
    return navigationFor(url) === 'allow' ? { kind: 'load' } : { kind: 'block' };
  }
  return pageStep(url, 0);
}

/** The address bar: what typing [input] and pressing Go does (null for an empty bar). */
export function browserOpen(input: string): { step: BrowserStep; url: string } | null {
  const url = addressToUrl(input);
  if (url === null) return null;
  return { step: browserStep(url, true), url };
}

/**
 * The one script the browser runs: it only reads the page, and hands it back as a message (react-native-webview has
 * no "run and return"; Flutter read document.documentElement.outerHTML the same way).
 */
export const READ_PAGE_SCRIPT = 'window.ReactNativeWebView.postMessage(document.documentElement.outerHTML); true;';

export const BrowserText = {
  title: 'Browse',
  addressHint: 'Search or type a site',
  start: 'Search for a recipe, or type a site.',
  add: 'Add to recipe box',
  reading: 'Reading the page…',
  noRecipe: 'No recipe found on this page.',
  writeIt: 'Write it in instead',
  snapIt: 'Snap a screenshot',
  saved: 'Saved.',
  savedText: "It's in your recipe box.",
  openRecipe: 'Open recipe',
  keepBrowsing: 'Keep browsing',
  /** The line under the address bar (Todd 2026-12-03). */
  sitesNote: "Coquina's browser opens recipe sites. A recipe on another site can still be imported.",
  /** A link to a site the browser doesn't show (Todd, feedback 2026-12-05: "It opens a new browser when it should stay
   * in Coquina. I can't import"): the page is imported from its link, or opened in the phone's browser if asked. */
  outside: "Coquina's browser doesn't open this site, but it can import the recipe from it.",
  importIt: 'Import the recipe',
  openOutside: 'Open in my browser',
} as const;
