// Step-through shopping (Todd 2026-11-30): on a Meijer, Walmart or Azure Standard store's list, the app opens the retailer's own public
// search page for one item at a time; the person adds it to their cart on the retailer's page themselves and taps Next.
//
// The line this must not cross: both retailers' terms ban bots, scraping and unofficial endpoints. So this only ever
// builds ordinary public search links, the same a person gets by typing in the site's search box. Nothing reads the
// page, nothing is injected, nothing is clicked for the person, and the retailer sign-in happens on the retailer's page.
// Coquina can't see prices or the cart here, so nothing below claims to know what was added. The one thing the app
// looks at is which address the page is on (the Azure Standard sign-in check below), never what is on it.
import { javaUrlEncode, kotlinTrim } from '../kotlin/strings';
import type { GroceryItem } from '../model/models';
import { brandedQuery } from './brandQuery';
import { MeijerSearch } from './meijerSearch';
import type { StoreChain } from './storeBook';
import { KrogerSearch } from './groceryList';
import { partnerLinkInfo, type PartnerLinkResult } from '../shop/partnerLinks';
import { navigationFor, webHost, type BrowserStep } from '../add/browserLogic';
import { hostIsUnder } from '../importer/recipeSites';

/** Walmart's public search page. `https://www.walmart.com/search?q=roma%20tomatoes` is the site's own results page. */
export const WalmartSearch = {
  SEARCH_URL: 'https://www.walmart.com/search?q=',
  url: (query: string): string => WalmartSearch.SEARCH_URL + javaUrlEncode(kotlinTrim(query)).replace(/\+/g, '%20'),
  /** The same plain product words Meijer and Kroger get ("2 lb ripe Roma tomatoes, diced" -> "roma tomatoes"). */
  urlForItem: (item: GroceryItem): string => WalmartSearch.url(MeijerSearch.query(item)),
};

/** Azure Standard has no public API, so (Todd 2026-12-01: "build step through shopping for them") it step-throughs like
 * Walmart: one public search page per item, the person taps Add to cart. The query is a path segment, not a `?q=`:
 * `https://www.azurestandard.com/shop/search/slivered%20almonds` is where Azure's own search box goes (checked again
 * 2026-12-02: typing "slivered almonds" there lands on that address, titled "Search results for: ..."; `/search?q=` and
 * `/shop/search?q=` are 404s). Slashes, ampersands and apostrophes are percent-encoded so they stay inside the segment.
 * No affiliate parameters. */
export const AzureSearch = {
  SEARCH_URL: 'https://www.azurestandard.com/shop/search/',
  url: (query: string): string => AzureSearch.SEARCH_URL + javaUrlEncode(kotlinTrim(query)).replace(/\+/g, '%20'),
  /** Azure's search needs every word to match, and it sells few of the brands on a pantry label: "kirkland slivered
   * almonds", "bob's red mill oats" and even "frontier cinnamon" find nothing there (2026-12-02), while "slivered
   * almonds", "rolled oats" and "cinnamon" do. So the brand goes in front only when it is Azure's own ("Azure Market",
   * "Azure Market Organics", which its search knows); otherwise the product words alone. */
  query(item: GroceryItem): string {
    const product = MeijerSearch.productQuery(item);
    const brand = (item.brand ?? '').trim();
    return /^azure\b/i.test(brand) ? brandedQuery(brand, product) : product;
  },
  urlForItem: (item: GroceryItem): string => AzureSearch.url(AzureSearch.query(item)),
};

/** The chains step-through shopping works with. */
export type StepShopChain = Extract<StoreChain, 'meijer' | 'walmart' | 'azure'>;

export const STEP_SHOP_SITES: Readonly<Record<StepShopChain, { readonly name: string; readonly site: string }>> = {
  meijer: { name: 'Meijer', site: 'meijer.com' },
  walmart: { name: 'Walmart', site: 'walmart.com' },
  azure: { name: 'Azure Standard', site: 'azurestandard.com' },
};

/**
 * The shopping panel's rule for every page it is asked to open (Todd 2026-12-03: Coquina's web views are not open
 * browsers, so the App Store's "Unrestricted web access" answer stays No). A whole page loads in the panel only on the
 * store's own site ("walmart.com" and its subdomains, so its sign-in page too), or when it is [opened], the link the
 * panel itself was given; any other site (a footer link to social media, another shop) opens in the phone's browser.
 * Frames inside a page follow only navigationFor. tel: and mailto: go to the phone's apps; other schemes are ignored.
 */
export function stepShopStep(url: string, chain: StepShopChain, topFrame: boolean, opened: string | null): BrowserStep {
  const n = navigationFor(url);
  if (!topFrame) return n === 'allow' ? { kind: 'load' } : { kind: 'block' };
  if (n === 'openOutside') return { kind: 'outside', url };
  if (n === 'block') return { kind: 'block' };
  if (/^about:/i.test(url.trim())) return { kind: 'load' };
  if (opened !== null && url === opened) return { kind: 'load' };
  const host = webHost(url);
  if (host !== null && hostIsUnder(host, STEP_SHOP_SITES[chain].site)) return { kind: 'load' };
  return { kind: 'outside', url };
}

/**
 * When the store's own site refuses the page (an "Access Denied" page from its bot protection, seen at Meijer on an
 * iPhone, 2026-12-18): the panel can't do anything about that, so it says so and offers the same link in the phone's
 * browser. Only the page's status number is looked at (403 refused, 429 too many requests): nothing on the page is read.
 */
export const StepShopRefused = {
  isRefusal: (statusCode: number): boolean => statusCode === 403 || statusCode === 429,
  text: {
    note: (site: string): string => `${site} wouldn't open this page here. It should open in your phone's browser.`,
    open: 'Open in browser',
  },
};

export const isStepShopChain = (c: StoreChain): c is StepShopChain => c === 'meijer' || c === 'walmart' || c === 'azure';

/** One item's stop: what to show, and the public search page to open. */
export interface StepShopStop {
  readonly item: GroceryItem;
  readonly query: string;
  readonly url: string;
  /** The link carries a partner tag (never today): the "Partner link" note shows (shop/partnerLinks.ts partnerNote). */
  readonly tagged?: boolean;
}

/**
 * What every store link needs to go through the partner-link wrapper (shop/partnerLinks.ts): the person's "Shopping
 * partner links" switch, and whether an item comes from a recipe that mentions alcohol (Walmart's rule; see
 * itemFromAlcoholRecipe). Todd 2026-12-03.
 */
export interface ShopLinkContext {
  readonly enabled: boolean;
  readonly alcohol?: (item: GroceryItem) => boolean;
}

/** A chain's plain public search page for an item: Kroger, Meijer, Walmart or Azure Standard. */
export function storeSearchUrl(chain: Exclude<StoreChain, 'other'>, item: GroceryItem): string {
  return chain === 'kroger' ? KrogerSearch.urlForItem(item) : stepShopUrl(chain, item);
}

/** The link to open for an item at a chain, through the partner-link wrapper (and whether it carries a tag). */
export function storeSearchLink(chain: Exclude<StoreChain, 'other'>, item: GroceryItem, ctx: ShopLinkContext): PartnerLinkResult {
  const plain = storeSearchUrl(chain, item);
  const alcohol = chain === 'walmart' && ctx.alcohol !== undefined && ctx.alcohol(item);
  return partnerLinkInfo(plain, { store: chain, enabled: ctx.enabled, alcohol, fallback: plain });
}

export function stepShopUrl(chain: StepShopChain, item: GroceryItem): string {
  if (chain === 'meijer') return MeijerSearch.urlForItem(item);
  return chain === 'azure' ? AzureSearch.urlForItem(item) : WalmartSearch.urlForItem(item);
}

/** The words a chain's search gets for an item: the brand in front (MeijerSearch.query), except at Azure Standard. */
export const stepShopQuery = (chain: StepShopChain, item: GroceryItem): string =>
  chain === 'azure' ? AzureSearch.query(item) : MeijerSearch.query(item);

/** The trip's stops; every link goes through the partner-link wrapper with [ctx]. */
export function stepShopStops(chain: StepShopChain, items: readonly GroceryItem[], ctx: ShopLinkContext): StepShopStop[] {
  return items.map((item) => {
    const link = storeSearchLink(chain, item, ctx);
    return { item, query: stepShopQuery(chain, item), url: link.url, tagged: link.tagged };
  });
}

/** Where a trip through the list stands. `added` is what the person said they added (Coquina can't check). */
export interface StepShopTrip {
  readonly index: number;
  readonly added: ReadonlySet<string>;
  readonly done: boolean;
}

export const StepShop = {
  start: (): StepShopTrip => ({ index: 0, added: new Set(), done: false }),

  /** "Added, next": remembers this item as added and moves on (to the end screen after the last). */
  added(trip: StepShopTrip, stops: readonly StepShopStop[]): StepShopTrip {
    const stop = stops[trip.index];
    if (trip.done || stop === undefined) return trip;
    const added = new Set(trip.added);
    added.add(stop.item.id);
    return StepShop.next({ ...trip, added }, stops);
  },

  /** "Skip": moves on without counting this item as added (and forgets it if it was counted before). */
  skip(trip: StepShopTrip, stops: readonly StepShopStop[]): StepShopTrip {
    const stop = stops[trip.index];
    if (trip.done || stop === undefined) return trip;
    const added = new Set(trip.added);
    added.delete(stop.item.id);
    return StepShop.next({ ...trip, added }, stops);
  },

  next(trip: StepShopTrip, stops: readonly StepShopStop[]): StepShopTrip {
    if (trip.index + 1 >= stops.length) return { ...trip, index: Math.max(stops.length - 1, 0), done: true };
    return { ...trip, index: trip.index + 1 };
  },

  /** Back one item, or from the end screen back to the last item. */
  back(trip: StepShopTrip): StepShopTrip {
    if (trip.done) return { ...trip, done: false };
    return { ...trip, index: Math.max(trip.index - 1, 0) };
  },

  /** The items the person said they added, in list order. */
  addedItems: (trip: StepShopTrip, stops: readonly StepShopStop[]): GroceryItem[] =>
    stops.filter((s) => trip.added.has(s.item.id)).map((s) => s.item),
};

// ---------- Azure Standard: signed in before the first item (Todd 2026-12-02: "make sure user is logged in") ----------
//
// Signing in partway through went wrong: a sign-in on Azure without a `next` ends on its Shop All Products page (the
// big "Food" tile, /shop/category), not back on the search, so the panel no longer showed the item. So an Azure trip
// now starts by checking, and a sign-in partway through comes back to the item's search.
//
// The check reads only the address the panel is on: no script is injected, no cookie is read, nothing on the page is
// read. The panel opens Azure's account page, /my-account. Signed out, Azure's own page moves straight to
// /sign-in?next=%2Fmy-account (seen 2026-12-02, within a second and before the page finishes loading); signed in, it
// stays on the account page. If the check can't tell (a slow network, some other page), the sign-in step shows anyway,
// and "I'm signed in, start shopping" always goes on. The sign-in step is Azure's own sign-in page with next = item 1's
// search, so signing in there lands on item 1's results (Azure's sign-in follows `next`). The person types their
// password into Azure's page; Coquina never reads, keeps or fills it.

/** Azure Standard's sign-in pages and the words for the sign-in step. */
export const AzureSignIn = {
  ACCOUNT_URL: 'https://www.azurestandard.com/my-account',
  SIGN_IN_URL: 'https://www.azurestandard.com/sign-in',
  /** After the account page finishes loading, how long it must stay there to count as signed in. */
  SETTLE_MS: 1500,
  /** How long the check may take before the sign-in step shows anyway. */
  CHECK_TIMEOUT_MS: 12000,
  text: {
    checking: 'Checking your Azure Standard sign-in…',
    signIn: 'Sign in to Azure Standard first, so items go into your cart',
    start: "I'm signed in, start shopping",
    /** The website's one line before the first item (it opens Azure in the person's own tab, so it can't check). */
    webReminder: 'Sign in to Azure Standard first, so items go into your cart.',
    webLink: 'Sign in to Azure Standard',
  },

  /** The path of an azurestandard.com address, lowercased, without a trailing slash ("/sign-in"); null for any other site. */
  path(url: string): string | null {
    const m = /^https?:\/\/(?:www\.)?azurestandard\.com(?::\d+)?(\/[^?#]*)?(?:[?#]|$)/i.exec(url.trim());
    if (m === null) return null;
    const p = (m[1] ?? '/').toLowerCase().replace(/\/+$/, '');
    return p === '' ? '/' : p;
  },

  /** Azure's sign-in or sign-up page. */
  isSignInPage(url: string): boolean {
    const p = AzureSignIn.path(url);
    return p !== null && (p === '/sign-in' || p.startsWith('/sign-in/') || p === '/sign-up' || p.startsWith('/sign-up/'));
  },

  /** A page of Azure search results. */
  isSearchPage: (url: string): boolean => AzureSignIn.path(url)?.startsWith('/shop/search/') === true,

  /** The account page (signed-in people stay on it, or a page under it). */
  isAccountPage(url: string): boolean {
    const p = AzureSignIn.path(url);
    return p !== null && (p === '/my-account' || p.startsWith('/my-account/'));
  },

  /** Azure's sign-in page, going on to `next` (an Azure address, usually item 1's search) once signed in. */
  signInUrl(next?: string): string {
    const m = next === undefined ? null : /^https?:\/\/(?:www\.)?azurestandard\.com(\/[^#]*)/i.exec(next.trim());
    return m === null ? AzureSignIn.SIGN_IN_URL : `${AzureSignIn.SIGN_IN_URL}?next=${encodeURIComponent(m[1]!)}`;
  },
};

/** Where an Azure trip's sign-in step stands: checking the account page, the sign-in step, or shopping the items. */
export type AzureGatePhase = 'checking' | 'signIn' | 'shopping';

export const AzureGate = {
  /** Azure trips start with the check; Meijer and Walmart go straight to the first item, as before. */
  start: (chain: StepShopChain): AzureGatePhase => (chain === 'azure' ? 'checking' : 'shopping'),

  /** What the panel shows before the items: the account page while checking, the sign-in page (going on to item 1's
   * search) for the sign-in step; null when shopping (each item's own search). */
  pageUrl(phase: AzureGatePhase, firstStopUrl: string): string | null {
    if (phase === 'checking') return AzureSignIn.ACCOUNT_URL;
    return phase === 'signIn' ? AzureSignIn.signInUrl(firstStopUrl) : null;
  },

  /** The panel reached `url` (every page change, Azure's in-page moves too). */
  onPage(phase: AzureGatePhase, url: string): AzureGatePhase {
    // Signed out: the account page moved to sign-in.
    if (phase === 'checking' && AzureSignIn.isSignInPage(url)) return 'signIn';
    // Signed in on the sign-in step: Azure went on to `next`, item 1's results.
    if (phase === 'signIn' && AzureSignIn.isSearchPage(url)) return 'shopping';
    return phase;
  },

  /** The check's page finished loading and stayed on `url` for SETTLE_MS: still on the account page means signed in;
   * anything else, the sign-in step. */
  settled(phase: AzureGatePhase, url: string): AzureGatePhase {
    if (phase !== 'checking') return phase;
    return AzureSignIn.isAccountPage(url) ? 'shopping' : 'signIn';
  },

  /** The check took longer than CHECK_TIMEOUT_MS: the sign-in step, where the person can go on. */
  timedOut: (phase: AzureGatePhase): AzureGatePhase => (phase === 'checking' ? 'signIn' : phase),

  /** "I'm signed in, start shopping". */
  confirm: (): AzureGatePhase => 'shopping',

  /** While shopping: the panel went from Azure's sign-in page to some Azure page other than a search (its Shop All
   * Products page, when the sign-in had no `next`). True means load the item's search again. */
  backToSearch(previousUrl: string | null, url: string): boolean {
    return previousUrl !== null && AzureSignIn.isSignInPage(previousUrl) && AzureSignIn.path(url) !== null
      && !AzureSignIn.isSignInPage(url) && !AzureSignIn.isSearchPage(url);
  },
};
