// Port of coquina_flutter lib/features/add/browser/browser_logic.dart (Todd's change 1.0.17: "Add a browser where
// there's an overlay button that says add to recipe box"). The pure rules behind the in-app browser: what the address
// bar loads, which links it follows, and how the page's HTML comes back.

/** The default search engine: anything typed that is not a web address is searched here. */
export const BROWSER_SEARCH_URL = 'https://www.google.com/search?q=';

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
  return `${BROWSER_SEARCH_URL}${encodeQueryComponent(text)}`;
}

/** allow: load it here; openOutside: hand it to the phone (tel:, mailto:); block: ignore it. */
export type BrowserNavigation = 'allow' | 'openOutside' | 'block';

/** Only web pages load in the browser; phone numbers and email addresses go to the phone's own apps. */
export function navigationFor(url: string): BrowserNavigation {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url.trim());
  const scheme = (m?.[1] ?? '').toLowerCase();
  if (scheme === 'http' || scheme === 'https' || scheme === 'about') return 'allow';
  if (scheme === 'tel' || scheme === 'mailto') return 'openOutside';
  return 'block';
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
} as const;
