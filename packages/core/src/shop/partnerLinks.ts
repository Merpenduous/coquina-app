// Shopping partner links (Todd 2026-12-03: "build another 'Advanced Features' option that turns all the affiliate stuff
// off. For people that want their privacy, they can turn it off"). Every store, product or shopping address the app and
// the website build goes through partnerLink() here, so the switch is honored in one place and a future partner tag is
// added in one place.
//
// Today no link carries a partner tag: PARTNER_PROGRAMS below has no ids. So with the switch on, links go out exactly
// as built. With it off, a link is made plain:
//  - known affiliate and tracking parameters are taken off (utm_*, irclickid, clickid, aff*, partnerid, subid, Walmart's
//    wmlspartner / veh / sourceid / affiliates_ad_id, Amazon's tag, and the like);
//  - a partner redirect (goto.walmart.com, Impact's *.sjv.io, Rakuten's click.linksynergy.com, CJ, ShareASale, Awin,
//    FlexOffers, ...) is never used: the plain destination is taken out of it when it is in the address, otherwise the
//    caller's fallback (the plain store search) or the store's home page is used;
//  - an Instacart address built by Instacart's developer platform (which adds partner tracking itself) is replaced by a
//    plain instacart.com address.
//
// Walmart's affiliate terms (scratchpad affiliates/terms-review.md, read Dec 2026) list "the use of alcohol" as
// objectionable content a Qualifying Link may not sit next to. So with the switch on, a Walmart link for an item from a
// recipe that mentions alcohol is plain too (the caller passes `alcohol: true`; recipeMentionsAlcohol below decides).
//
// Pure functions, no URL class (React Native's is incomplete): the address is split by hand.

/** The stores Coquina builds links for. 'other' = anything else (no home page to fall back to). */
export type PartnerStore = 'walmart' | 'kroger' | 'meijer' | 'azure' | 'instacart' | 'amazon' | 'other';

export interface PartnerLinkOptions {
  readonly store: PartnerStore;
  /** The person's "Shopping partner links" switch (settings.partnerLinksOn; the website's account doc). */
  readonly enabled: boolean;
  /** The item comes from a recipe that mentions alcohol (recipeMentionsAlcohol): no Walmart partner tag. */
  readonly alcohol?: boolean;
  /** Where to go when a partner redirect hides its destination (usually the plain store search for the item). */
  readonly fallback?: string;
  /** The partner programs (tests only; the app and the website use PARTNER_PROGRAMS). */
  readonly programs?: Readonly<Partial<Record<PartnerStore, PartnerProgram | null>>>;
}

/** One store's partner tag, added as a query parameter (`?<param>=<id>`), once Todd is approved and sets an id. */
export interface PartnerProgram {
  readonly param: string;
  readonly id: string;
}

/**
 * The partner programs Coquina tags links for. EMPTY TODAY: no store is tagged. A future change sets an id here (and
 * nowhere else); every link already goes through partnerLink, so the switch, the Walmart alcohol rule and the
 * "Partner link" note follow without other changes.
 */
export const PARTNER_PROGRAMS: Readonly<Partial<Record<PartnerStore, PartnerProgram | null>>> = Object.freeze({
  walmart: null,
  kroger: null,
  meijer: null,
  azure: null,
  instacart: null,
  amazon: null,
});

/** Plain home pages, the last resort when a partner redirect hides where it goes. */
export const STORE_HOME: Readonly<Record<PartnerStore, string | null>> = Object.freeze({
  walmart: 'https://www.walmart.com/',
  kroger: 'https://www.kroger.com/',
  meijer: 'https://www.meijer.com/',
  azure: 'https://www.azurestandard.com/',
  instacart: 'https://www.instacart.com/',
  amazon: 'https://www.amazon.com/',
  other: null,
});

/** The words for the switch and the note (the app's Settings > Experience and the website's Account page). */
export const PartnerLinkWords = {
  label: 'Shopping partner links',
  note: "When on, some store links may include a Coquina partner tag. It doesn't change your price. Turn off for plain links with no partner tags or partner cookies.",
  /** Shown near shop buttons, only while the switch is on and a link there really carries a partner tag. */
  disclosure: 'Partner link',
} as const;

// ---------------------------------------------------------------- the address, split by hand

interface Parts {
  readonly scheme: string;
  readonly host: string; // lowercased, no port
  readonly port: string; // ':8080' or ''
  readonly path: string;
  readonly params: readonly string[]; // raw 'k=v' pieces, in order
  readonly hash: string; // '#...' or ''
}

const URL_RX = /^(https?):\/\/(?:[^@/?#]*@)?([^/?#:]+)(:\d+)?([^?#]*)(?:\?([^#]*))?(#.*)?$/i;

function split(url: string): Parts | null {
  const m = URL_RX.exec(url.trim());
  if (m === null) return null;
  return {
    scheme: m[1]!.toLowerCase(),
    host: m[2]!.toLowerCase(),
    port: m[3] ?? '',
    path: m[4] ?? '',
    params: (m[5] ?? '').split('&').filter((p) => p !== ''),
    hash: m[6] ?? '',
  };
}

const join = (p: Parts): string => `${p.scheme}://${p.host}${p.port}${p.path}${p.params.length > 0 ? `?${p.params.join('&')}` : ''}${p.hash}`;

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
};

const nameOf = (param: string): string => decode(param.split('=')[0] ?? '').trim().toLowerCase();
const valueOf = (param: string): string => {
  const i = param.indexOf('=');
  return i < 0 ? '' : decode(param.slice(i + 1));
};

const hostIs = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);
const isAmazon = (host: string): boolean => /(^|\.)amazon\.[a-z.]+$/.test(host) || hostIs(host, 'amzn.com');
const isInstacart = (host: string): boolean => hostIs(host, 'instacart.com') || hostIs(host, 'instacart.ca') || hostIs(host, 'instacart.tools');

// ---------------------------------------------------------------- what counts as a partner tag or tracking

/** Affiliate network redirect hosts (a click there records the partner, often with a cookie, then forwards). */
export const PARTNER_REDIRECT_HOSTS: readonly string[] = [
  'goto.walmart.com', 'linksynergy.walmart.com', 'affil.walmart.com',
  // Impact (its own and its vanity click domains)
  'sjv.io', 'pxf.io', '7eer.net', 'ojrq.net', 'evyy.net', 'impactradius-go.com',
  // Rakuten / LinkShare
  'linksynergy.com',
  // CJ (Commission Junction)
  'anrdoezrs.net', 'jdoqocy.com', 'tkqlhce.com', 'dpbolvw.net', 'kqzyfj.com', 'emjcd.com', 'qksrv.net', 'awltovhc.com',
  'lduhtrp.net', 'ftjcfx.com', 'tqlkg.com', 'apmebf.com', 'afcyhf.com', 'cj.dotomi.com',
  // ShareASale, Awin
  'shareasale.com', 'shareasale-analytics.com', 'awin1.com', 'zenaps.com',
  // FlexOffers
  'flexlinks.com', 'flexlinkspro.com',
  // Others that only redirect: Skimlinks, Sovrn (VigLink), Partnerize, Pepperjam, AvantLink, Amazon's short links
  'go.skimresources.com', 'redirect.viglink.com', 'prf.hn', 'pntra.com', 'pntrs.com', 'pntrac.com', 'gopjn.com',
  'pjtra.com', 'pjatr.com', 'avantlink.com', 'amzn.to',
];

export const isPartnerRedirectHost = (host: string): boolean => PARTNER_REDIRECT_HOSTS.some((d) => hostIs(host.toLowerCase(), d));

/** Parameters that only attribute a click to a partner (or an ad), on any store's address. */
const AFFILIATE_EXACT = new Set([
  'irclickid', 'irgwc', 'irpid', 'iradid', 'clickid', 'click_id', 'cjevent', 'cjdata', 'awc', 'sscid', 'sharedid',
  'partnerid', 'partner_id', 'partner', 'subid', 'sub_id', 'wmlspartner', 'veh', 'sourceid', 'campaign_id', 'adid',
  'ranmid', 'raneaid', 'ransiteid', 'ransubid', 'siteid', 'clickref', 'pubref', 'afsrc', 'u1',
]);
/** Ad and campaign tracking that is not a partner tag (still taken off when the switch is off). */
const TRACKING_EXACT = new Set(['gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'dclid', 'mc_cid', 'mc_eid', 'twclid', 'ttclid', 'yclid', 'igshid']);
/** Amazon's Associates parameters ("tag" is only a partner tag on Amazon). */
const AMAZON_EXACT = new Set(['tag', 'ascsubtag', 'linkcode', 'linkid', 'creative', 'creativeasin', 'camp', 'ref', 'ref_']);

function isAffiliateParam(name: string, host: string): boolean {
  if (AFFILIATE_EXACT.has(name)) return true;
  if (name.startsWith('aff') || name.startsWith('subid') || name.startsWith('sub_id')) return true;
  return isAmazon(host) && (AMAZON_EXACT.has(name) || name.startsWith('pd_rd_') || name.startsWith('pf_rd_'));
}

const isTrackingParam = (name: string, host: string): boolean =>
  name.startsWith('utm_') || TRACKING_EXACT.has(name) || isAffiliateParam(name, host);

/** Does this address carry a partner tag: an affiliate parameter, or a partner redirect? (Not ad tracking alone.) */
export function carriesPartnerTag(url: string): boolean {
  const p = split(url);
  if (p === null) return false;
  if (isPartnerRedirectHost(p.host)) return true;
  return p.params.some((x) => isAffiliateParam(nameOf(x), p.host));
}

// ---------------------------------------------------------------- plain links

/** Where a partner redirect goes, when it says: its destination parameter, or an address inside its path. */
function destinationOf(p: Parts): string | null {
  const DEST = ['u', 'url', 'murl', 'ued', 'dest', 'destination', 'destinationurl', 'deeplink', 'urllink', 'r', 'redirect', 'redirect_url', 'goto', 'target', 'link'];
  for (const name of DEST) {
    const hit = p.params.find((x) => nameOf(x) === name);
    if (hit === undefined) continue;
    const v = valueOf(hit).trim();
    if (/^https?:\/\//i.test(v)) return v;
    // ShareASale's urllink is often "www.example.com/..." with no scheme.
    if (/^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/?#]|$)/i.test(v)) return `https://${v}`;
  }
  // CJ's deep links: .../links/<id>/type/dlg/https://www.example.com/...
  const inPath = /\/(https?(?::|%3a)(?:\/|%2f){2}.*)$/i.exec(p.path);
  if (inPath !== null) return decode(inPath[1]!);
  return null;
}

/** Instacart's developer platform builds its shopping list and recipe pages with partner tracking in them. */
function isInstacartPlatformLink(p: Parts): boolean {
  if (!isInstacart(p.host)) return false;
  if (hostIs(p.host, 'instacart.tools') || p.host.startsWith('connect.')) return true;
  return /^\/store\/(?:shopping_lists|recipes|partner_recipe|partner)\b/i.test(p.path);
}

const fallbackFor = (opts: Pick<PartnerLinkOptions, 'store' | 'fallback'>): string => {
  if (opts.fallback !== undefined && opts.fallback !== '') {
    const f = split(opts.fallback);
    // The fallback itself must be plain (one level: never a redirect).
    if (f !== null && !isPartnerRedirectHost(f.host)) return stripParams(f);
  }
  return STORE_HOME[opts.store] ?? '';
};

function stripParams(p: Parts): string {
  const params = p.params.filter((x) => !isTrackingParam(nameOf(x), p.host));
  // Amazon also puts tracking in the path (/dp/B000/ref=as_li_ss_tl).
  const path = isAmazon(p.host) ? p.path.replace(/\/ref=[^/]*/g, '') : p.path;
  return join({ ...p, path, params });
}

/**
 * A plain version of [url] for [store]: no partner or tracking parameters, never a partner redirect (its destination,
 * else the fallback or the store's home), never an Instacart developer-platform page. Not an http(s) address: the
 * fallback or the store's home ('' for 'other').
 */
export function plainLink(url: string, opts: Pick<PartnerLinkOptions, 'store' | 'fallback'>): string {
  let p = split(url);
  for (let hop = 0; p !== null && isPartnerRedirectHost(p.host); hop++) {
    const dest = hop < 4 ? destinationOf(p) : null;
    if (dest === null) return fallbackFor(opts);
    p = split(dest);
  }
  if (p === null) return fallbackFor(opts);
  if (isInstacartPlatformLink(p)) return fallbackFor({ store: 'instacart', fallback: opts.fallback });
  return stripParams(p);
}

/** [url] with the store's partner tag added (no tag when the store has no program, as for every store today). */
function tagged(url: string, program: PartnerProgram | null | undefined): string {
  if (program === null || program === undefined || program.id === '') return url;
  const p = split(url);
  if (p === null || isPartnerRedirectHost(p.host)) return url;
  const name = program.param.toLowerCase();
  const params = p.params.filter((x) => nameOf(x) !== name);
  return join({ ...p, params: [...params, `${encodeURIComponent(program.param)}=${encodeURIComponent(program.id)}`] });
}

export interface PartnerLinkResult {
  readonly url: string;
  /** The address carries a partner tag (only ever with the switch on): show PartnerLinkWords.disclosure near it. */
  readonly tagged: boolean;
}

/** The link to open, and whether it carries a partner tag. See the top of this file. */
export function partnerLinkInfo(url: string, opts: PartnerLinkOptions): PartnerLinkResult {
  if (!opts.enabled) return { url: plainLink(url, opts), tagged: false };
  // Walmart: no Qualifying Link next to alcohol (its affiliate terms): a plain Walmart link instead.
  if (opts.store === 'walmart' && opts.alcohol === true) return { url: plainLink(url, opts), tagged: false };
  const out = tagged(url, (opts.programs ?? PARTNER_PROGRAMS)[opts.store]);
  return { url: out, tagged: carriesPartnerTag(out) };
}

/** Every outbound store, product or shopping address goes through this. Switch off: plain. On: as built (plus the
 * store's partner tag once PARTNER_PROGRAMS has one). */
export const partnerLink = (url: string, opts: PartnerLinkOptions): string => partnerLinkInfo(url, opts).url;

/** The "Partner link" note for the links shown together (null: no note). Only a link that really carries a partner
 * tag shows it, so with the switch off, or with untagged links (all of them today), nothing shows. */
export const partnerNote = (links: readonly { readonly tagged?: boolean }[]): string | null =>
  links.some((l) => l.tagged === true) ? PartnerLinkWords.disclosure : null;

/** A plain Instacart search (instacart.com's own search page), for when an Instacart link is wanted with the switch off
 * instead of one built through Instacart's developer platform. */
export const InstacartPlain = {
  SEARCH_URL: 'https://www.instacart.com/store/s?k=',
  search: (query: string): string => InstacartPlain.SEARCH_URL + encodeURIComponent(query.trim()),
};

// ---------------------------------------------------------------- the Walmart alcohol rule

const norm = (s: string): string =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[‐-―]/g, '-').replace(/[‘’]/g, "'");

/** Phrases that look like alcohol but aren't (taken out before looking). */
const NOT_ALCOHOL: readonly RegExp[] = [
  // "non-alcoholic beer", "alcohol-free wine", "dealcoholized red wine", "zero-proof gin"
  /\b(?:non-?\s?alcoholic|alcohol-?\s?free|de-?alcoholi[sz]ed|zero-?\s?proof|0\.0%?)(?:\s+[a-z'-]+){0,2}/g,
  // vinegars: red wine vinegar, rice wine vinegar, sherry vinegar, champagne vinegar, malt and beer vinegar
  /\b(?:wine|sherry|champagne|prosecco|beer|malt|cider)\s+vinegar\b/g,
  // soft drinks
  /\b(?:root|ginger|birch)\s+beers?\b/g, /\bginger\s+ales?\b/g,
  // extracts and flavorings (vanilla extract does not count; neither does rum or brandy extract)
  /\b[a-z'-]+\s+(?:extract|flavou?ring|essence)s?\b/g,
  // Bourbon vanilla is a kind of vanilla bean
  /\bbourbon\s+vanilla\b/g, /\bvanilla\s+bourbon\b/g,
  // cooking liquids called "liquor": pot liquor, clam or oyster liquor
  /\b(?:pot|clam|clams|oyster|oysters)\s+(?:liquor|likker)\b/g,
  // "for goodness sake", "for the sake of"
  /\bfor\s+(?:goodness|heaven'?s?|pete'?s|the)\s+sake\b/g,
];

/** Alcohol words found anywhere: the title, ingredient lines and the steps. */
const ALCOHOL_ANYWHERE = new RegExp(
  '\\b(?:' + [
    'wines?', 'cooking wine', 'rice wine', 'beers?', 'vodka', 'rum', 'dark rum', 'bourbon', 'whiske?y', 'whiskies', 'brandy', 'cognac',
    'armagnac', 'calvados', 'grappa', 'sherry', 'liqueurs?', 'liquor', 'sake', 'mirin', 'aji-mirin', 'shaoxing', 'marsala', 'madeira',
    'vermouth', 'champagne', 'prosecco', 'tequila', 'mezcal', 'schnapps', 'kirsch', 'amaretto', 'kahlua', 'frangelico',
    'cointreau', 'triple sec', 'grand marnier', 'limoncello', 'chambord', 'drambuie', 'baileys', 'absinthe', 'ouzo',
    'sambuca', 'pastis', 'pernod', 'aquavit', 'akvavit', 'soju', 'shochu', 'makgeolli', 'hard cider', 'sangria',
    'chardonnay', 'riesling', 'merlot', 'cabernet', 'pinot noir', 'pinot grigio', 'pinot gris', 'sauvignon blanc',
    'zinfandel', 'malbec', 'chianti', 'tawny port', 'ruby port', 'port wine', 'alcohol', 'alcoholic', 'booze', 'boozy',
    'beer-battered', 'beer-braised', 'bitters',
  ].map((w) => w.replace(/ /g, '\\s+')).join('|') + ')\\b',
);
/** Words that mean alcohol in an ingredient line or a title, but too often mean something else in a sentence. */
const ALCOHOL_IN_LINES = /\b(?:gin|ale|ales|lager|stout|porter|pilsner|ipa|mead|spirits?|cava)\b/;

/** Does this text (a title, an ingredient line, or a step when [sentence]) mention alcohol? */
export function textMentionsAlcohol(text: string, sentence = false): boolean {
  let s = norm(text);
  for (const rx of NOT_ALCOHOL) s = s.replace(rx, ' ');
  if (ALCOHOL_ANYWHERE.test(s)) return true;
  // "cider" alone is apple juice in American recipes and "port" alone may not be wine: only "hard cider", "port wine",
  // "tawny port" and "ruby port" (above) count.
  return !sentence && ALCOHOL_IN_LINES.test(s);
}

/** The recipe shape the rule reads (the app's Recipe, or a website recipe document). */
export interface AlcoholRecipe {
  readonly title?: string | null;
  readonly ingredients?: readonly (string | { readonly raw?: string | null; readonly name?: string | null })[] | null;
  readonly steps?: readonly (string | { readonly text?: string | null })[] | null;
  readonly simplifiedSteps?: readonly (string | { readonly text?: string | null })[] | null;
}

/**
 * Does the recipe mention alcohol (Walmart's terms: no Qualifying Link near "the use of alcohol")? Its title, any
 * ingredient (wine, beer, spirits, liqueurs, sake, mirin, cooking wine, sherry, ...), or a step ("deglaze with
 * bourbon"). Not alcohol: vanilla and other extracts, wine and sherry vinegars, root beer and ginger ale, bourbon
 * vanilla, non-alcoholic drinks, pot liquor.
 */
export function recipeMentionsAlcohol(recipe: AlcoholRecipe | null | undefined): boolean {
  if (recipe === null || recipe === undefined) return false;
  if (textMentionsAlcohol(recipe.title ?? '')) return true;
  for (const i of recipe.ingredients ?? []) {
    const line = typeof i === 'string' ? i : `${i.raw ?? ''} ${i.name ?? ''}`;
    if (textMentionsAlcohol(line)) return true;
  }
  for (const list of [recipe.steps, recipe.simplifiedSteps]) {
    for (const st of list ?? []) if (textMentionsAlcohol(typeof st === 'string' ? st : st.text ?? '', true)) return true;
  }
  return false;
}

/**
 * For a grocery item: is it alcohol itself, or from a recipe that mentions alcohol? [recipes] are the recipes the
 * person has (matched to the item's fromRecipes by title, ignoring case); a title that isn't found still counts when
 * the title itself says so ("Beer-braised brats").
 */
export function itemFromAlcoholRecipe(
  item: { readonly name: string; readonly fromRecipes?: readonly string[] | null },
  recipes: Iterable<AlcoholRecipe & { readonly title?: string | null }> = [],
): boolean {
  if (textMentionsAlcohol(item.name)) return true;
  const titles = (item.fromRecipes ?? []).map((t) => t.trim().toLowerCase()).filter((t) => t !== '');
  if (titles.length === 0) return false;
  const want = new Set(titles);
  for (const r of recipes) if (want.has((r.title ?? '').trim().toLowerCase()) && recipeMentionsAlcohol(r)) return true;
  return titles.some((t) => textMentionsAlcohol(t));
}
