// Port of coquina_flutter lib/services/kroger/kroger_api.dart and the logic of lib/features/grocery/kroger_cart_screen.dart
// (app 1.0.46; Todd's feedback 1.0.9: "send the whole list to Kroger cart with best guess, let you remove what you
// don't want and the search individually").
//
// Who sees Kroger is the SERVER's call (firebase/functions/lib/kroger.js KROGER: Todd only until he says "turn it on
// for everyone"), read through KrogerApi.state, so widening it needs no app release.
//  * Product search and locations use a client-credentials token the krogerToken function fetches; the client secret
//    never ships in the app.
//  * The cart needs the customer's permission: OAuth 2 authorization code with scope cart.basic:write. The app opens
//    KrogerAuth.authorizeUrl in the browser; Kroger sends the person to KrogerAuth.redirectUri
//    (coquina.cooking/kroger/callback; coquina.classical.coffee before 2026-12-03), which hands the code back as coquina://kroger/callback; the app's
//    link intake gives it to KrogerCallbacks.offer and the function swaps the code for tokens. The refresh token stays
//    on the server; the app holds short-lived access tokens, in memory.
//  * Kroger's cart API can only ADD (PUT /v1/cart/add). "Remove what you don't want" happens in the app first.
import { MutableStateFlow, type StateFlow } from '../kotlin/stateFlow';
import type { GroceryItem } from '../model/models';
import { KrogerMatch, KrogerProducts, type KrogerProduct } from './krogerMatch';
import { brandedQuery } from './brandQuery';
import { LEGACY_SITE_ORIGINS } from '../misc/siteHosts';

/** Kroger can't be reached or says no; needsSignIn = the customer must connect Kroger (again). */
export class KrogerProblem extends Error {
  constructor(
    message: string,
    readonly needsSignIn = false,
  ) {
    super(message);
    this.name = 'KrogerProblem';
  }
}

export interface KrogerLocation {
  readonly locationId: string;
  readonly name: string;
  readonly address: string;
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const KrogerLocations = {
  fromMap(m: unknown): KrogerLocation | null {
    if (!isMap(m) || typeof m['locationId'] !== 'string') return null;
    return { locationId: m['locationId'], name: typeof m['name'] === 'string' ? m['name'] : 'Kroger', address: typeof m['address'] === 'string' ? m['address'] : '' };
  },
  /** "Kroger Main · 1 Main St" */
  line: (l: KrogerLocation): string => [l.name, ...(l.address !== '' ? [l.address] : [])].join(' · '),
};

/** What the server says about Kroger for the signed-in person. */
export interface KrogerStatus {
  /** Kroger is switched on for this account (the remote flag). */
  readonly enabled: boolean;
  /** The account has connected its Kroger login (the server holds a refresh token). */
  readonly connected: boolean;
  /** The public client id (never the secret). */
  readonly clientId: string | null;
  readonly store: KrogerLocation | null;
}

export const KROGER_OFF: KrogerStatus = { enabled: false, connected: false, clientId: null, store: null };

export const KrogerStatuses = {
  fromMap: (m: Readonly<Record<string, unknown>>): KrogerStatus => ({
    enabled: m['enabled'] === true,
    connected: m['connected'] === true,
    clientId: typeof m['clientId'] === 'string' ? m['clientId'] : null,
    store: KrogerLocations.fromMap(m['store']),
  }),
};

export interface KrogerApi {
  /** The latest status (starts off); screens follow it. */
  readonly state: StateFlow<KrogerStatus>;
  /** Asks the server again. Never throws: failures leave it as it was. */
  refresh(): Promise<KrogerStatus>;
  /** Opens Kroger's sign-in in the browser and waits for the person to come back. Throws KrogerProblem. */
  connect(): Promise<void>;
  /** Remembers store for this account (on every device). */
  chooseStore(store: KrogerLocation): Promise<void>;
  /** Products for term, at locationId (default: the chosen store) so prices and aisles show. */
  search(term: string, locationId?: string | null, limit?: number): Promise<KrogerProduct[]>;
  locationsNear(zip: string): Promise<KrogerLocation[]>;
  /** Adds [upc, quantity] pairs to the customer's Kroger cart. Throws KrogerProblem. */
  addToCart(items: readonly (readonly [string, number])[]): Promise<void>;
}

export const KrogerAuth = {
  base: 'https://api.kroger.com/v1',
  /** Registered on developer.kroger.com, character for character (the page bounces into appCallback). The site moved
   * to coquina.cooking (2026-12-03); the old address stays registered and served for builds that still send it. */
  redirectUri: 'https://coquina.cooking/kroger/callback',
  /** What the callback page opens: the app's own link. */
  appCallback: 'coquina://kroger/callback',
  cartScope: 'cart.basic:write product.compact profile.compact',

  authorizeUrl(clientId: string, state: string): string {
    const q = new URLSearchParams({ scope: KrogerAuth.cartScope, response_type: 'code', client_id: clientId, redirect_uri: KrogerAuth.redirectUri, state });
    return `${KrogerAuth.base}/connect/oauth2/authorize?${q.toString()}`;
  },

  /** The return page on the website's earlier addresses (still registered and served): read as ours too. */
  legacyRedirectUris: LEGACY_SITE_ORIGINS.map((o) => `${o}/kroger/callback`) as readonly string[],

  isCallback: (u: string): boolean =>
    u.startsWith(KrogerAuth.appCallback) || u.startsWith(KrogerAuth.redirectUri) || KrogerAuth.legacyRedirectUris.some((r) => u.startsWith(r)),

  /** The query of a link, parsed by hand (coquina:// links are not something every URL parser takes). */
  query(u: string): URLSearchParams {
    const i = u.indexOf('?');
    if (i < 0) return new URLSearchParams();
    const h = u.indexOf('#', i);
    return new URLSearchParams(u.substring(i + 1, h < 0 ? undefined : h));
  },

  /** The code from a callback link, or null when it isn't ours or state doesn't match. */
  codeFrom(callback: string, state: string): string | null {
    if (!KrogerAuth.isCallback(callback)) return null;
    const q = KrogerAuth.query(callback);
    if (q.get('state') !== state) return null;
    const code = q.get('code');
    return code === null || code === '' ? null : code;
  },

  /** A fresh unguessable state (32 letters and digits). */
  newState(random: (n: number) => number = secureInt): string {
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let out = '';
    for (let i = 0; i < 32; i++) out += abc[random(abc.length)];
    return out;
  },
};

function secureInt(n: number): number {
  const b = new Uint32Array(1);
  // Rejection sampling, so every letter is equally likely.
  const limit = Math.floor(0x100000000 / n) * n;
  for (;;) {
    globalThis.crypto.getRandomValues(b);
    if (b[0]! < limit) return b[0]! % n;
  }
}

/** Kroger's answers arriving as links (coquina://kroger/callback?...). The app's link intake calls offer first. */
export class KrogerCallbackHub {
  private readonly listeners = new Set<(link: string) => void>();

  /** True when link was a Kroger callback (and so is taken here, not by groups or families). */
  offer(link: string | null | undefined): boolean {
    if (link == null || !KrogerAuth.isCallback(link)) return false;
    for (const l of [...this.listeners]) l(link);
    return true;
  }

  listen(onLink: (link: string) => void): () => void {
    this.listeners.add(onLink);
    return () => void this.listeners.delete(onLink);
  }
}

export const KrogerCallbacks = new KrogerCallbackHub();

/** The krogerToken callable (firebase/functions/lib/kroger.js). */
export interface KrogerServer {
  call(action: string, data?: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, unknown>>>;
}

type Fetch = (url: string, init: { method?: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; text(): Promise<string> }>;

interface Token {
  readonly token: string;
  readonly expiresAt: number;
}

/** The real thing: tokens from the server, products and cart straight from Kroger. */
export class HttpKrogerApi implements KrogerApi {
  private readonly _state = new MutableStateFlow<KrogerStatus>(KROGER_OFF);
  readonly state: StateFlow<KrogerStatus> = this._state;
  private app: Token | null = null;
  private customer: Token | null = null;
  /** The same search twice in one session costs one call: Kroger limits a day's product lookups for the whole app. */
  private readonly searchCache = new Map<string, KrogerProduct[]>();

  constructor(
    private readonly server: KrogerServer,
    private readonly openLink: (url: string) => Promise<boolean>,
    private readonly o: { callbacks?: KrogerCallbackHub; fetch?: Fetch; signInWaitMs?: number; now?: () => number } = {},
  ) {}

  private get now(): number {
    return (this.o.now ?? Date.now)();
  }

  private get http(): Fetch {
    return this.o.fetch ?? ((u, i) => fetch(u, i));
  }

  get connected(): boolean {
    return this._state.value.connected;
  }

  get store(): KrogerLocation | null {
    return this._state.value.store;
  }

  /** Forget everything held for the last account (sign-out or a different sign-in). */
  reset(): void {
    this.app = null;
    this.customer = null;
    this.searchCache.clear();
    this._state.value = KROGER_OFF;
  }

  async refresh(): Promise<KrogerStatus> {
    try {
      this._state.value = KrogerStatuses.fromMap(await this.server.call('status'));
    } catch {
      // left as it was
    }
    return this._state.value;
  }

  private fresh(t: Token | null): t is Token {
    return t !== null && t.expiresAt - this.now > 60000;
  }

  private async token(action: 'app' | 'customer'): Promise<string> {
    const r = await this.server.call(action);
    const t = r['accessToken'];
    if (r['ok'] !== true || typeof t !== 'string') {
      const again = r['needsSignIn'] === true;
      if (again && action === 'customer') this._state.value = { ...this._state.value, connected: false };
      throw new KrogerProblem(typeof r['message'] === 'string' ? r['message'] : "Couldn't reach Kroger. Try again in a minute.", again);
    }
    const tok: Token = { token: t, expiresAt: typeof r['expiresAt'] === 'number' ? Math.trunc(r['expiresAt']) : this.now + 1500000 };
    if (action === 'app') this.app = tok;
    else this.customer = tok;
    return t;
  }

  private async appToken(): Promise<string> {
    return this.fresh(this.app) ? this.app.token : this.token('app');
  }

  async connect(): Promise<void> {
    const s = await this.refresh();
    const clientId = s.clientId;
    if (!s.enabled || clientId === null) throw new KrogerProblem("Kroger isn't available yet.");
    const st = KrogerAuth.newState();
    const hub = this.o.callbacks ?? KrogerCallbacks;
    // Listen before opening the browser, so a fast answer is not missed.
    let stop = (): void => {};
    let timer: ReturnType<typeof setTimeout> | null = null;
    const answer = new Promise<string | null>((resolve) => {
      stop = hub.listen((link) => {
        if (KrogerAuth.query(link).get('state') === st) resolve(link);
      });
      timer = setTimeout(() => resolve(null), this.o.signInWaitMs ?? 10 * 60 * 1000);
    });
    let back: string | null;
    try {
      if (!(await this.openLink(KrogerAuth.authorizeUrl(clientId, st)))) throw new KrogerProblem('No browser on this phone could open Kroger.');
      back = await answer;
    } finally {
      stop();
      if (timer !== null) clearTimeout(timer);
    }
    if (back === null) throw new KrogerProblem("Kroger didn't answer. Tap Connect Kroger to try again.", true);
    const code = KrogerAuth.codeFrom(back, st);
    if (code === null) throw new KrogerProblem("Kroger didn't connect. Tap Connect Kroger to try again.", true);
    const r = await this.server.call('exchange', { code, redirectUri: KrogerAuth.redirectUri });
    const t = r['accessToken'];
    if (r['ok'] !== true || typeof t !== 'string') {
      throw new KrogerProblem(typeof r['message'] === 'string' ? r['message'] : "Kroger didn't connect. Try again.", true);
    }
    this.customer = { token: t, expiresAt: typeof r['expiresAt'] === 'number' ? Math.trunc(r['expiresAt']) : this.now + 1500000 };
    this._state.value = { ...this._state.value, connected: true };
  }

  async chooseStore(store: KrogerLocation): Promise<void> {
    const r = await this.server.call('setStore', { locationId: store.locationId, name: store.name, address: store.address });
    if (r['ok'] !== true) throw new KrogerProblem("Couldn't save the store. Try again.");
    this.searchCache.clear();
    this._state.value = { ...this._state.value, store };
  }

  private async get(path: string, query: Readonly<Record<string, string>>): Promise<Record<string, unknown>> {
    const url = `${KrogerAuth.base}${path}?${new URLSearchParams(query).toString()}`;
    const go = (token: string) => this.http(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    let r = await go(await this.appToken());
    if (r.status === 401) {
      this.app = null;
      r = await go(await this.appToken());
    }
    if (r.status !== 200) throw new KrogerProblem(`Kroger didn't answer (${r.status}).`);
    const j: unknown = JSON.parse(await r.text());
    return isMap(j) ? j : {};
  }

  async search(term: string, locationId: string | null = null, limit = 10): Promise<KrogerProduct[]> {
    const t = term.trim();
    if (t === '') return [];
    const at = locationId ?? this.store?.locationId ?? null;
    const key = `${t.toLowerCase()}|${at}|${limit}`;
    const hit = this.searchCache.get(key);
    if (hit !== undefined) return hit;
    const q: Record<string, string> = { 'filter.term': t, 'filter.limit': `${limit}` };
    if (at !== null) q['filter.locationId'] = at;
    const data = (await this.get('/products', q))['data'];
    const out: KrogerProduct[] = [];
    if (Array.isArray(data)) for (const d of data) if (isMap(d)) {
      const p = KrogerProducts.fromJson(d);
      if (p !== null) out.push(p);
    }
    this.searchCache.set(key, out);
    return out;
  }

  async locationsNear(zip: string): Promise<KrogerLocation[]> {
    const data = (await this.get('/locations', { 'filter.zipCode.near': zip.trim(), 'filter.limit': '10', 'filter.chain': 'KROGER' }))['data'];
    const out: KrogerLocation[] = [];
    if (Array.isArray(data)) for (const d of data) {
      if (!isMap(d) || typeof d['locationId'] !== 'string') continue;
      const a = d['address'];
      out.push({
        locationId: d['locationId'],
        name: typeof d['name'] === 'string' ? d['name'] : 'Kroger',
        address: isMap(a)
          ? [a['addressLine1'], a['city']].filter((s): s is string => typeof s === 'string' && s.trim() !== '').join(', ')
          : '',
      });
    }
    return out;
  }

  async addToCart(items: readonly (readonly [string, number])[]): Promise<void> {
    if (items.length === 0) return;
    if (!this.connected && !this.fresh(this.customer)) throw new KrogerProblem('Connect your Kroger account first.', true);
    const body = JSON.stringify({ items: items.map(([upc, quantity]) => ({ upc, quantity, modality: 'PICKUP' })) });
    const go = (token: string) => this.http(`${KrogerAuth.base}/cart/add`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body });
    let r = await go(this.fresh(this.customer) ? this.customer.token : await this.token('customer'));
    if (r.status === 401) {
      this.customer = null;
      r = await go(await this.token('customer'));
    }
    if (r.status === 401) {
      this._state.value = { ...this._state.value, connected: false };
      throw new KrogerProblem('Kroger asked you to sign in again.', true);
    }
    if (r.status !== 204 && r.status !== 200) throw new KrogerProblem(`Kroger didn't take the cart (${r.status}).`);
  }
}

/** Tests (and a demo): answers from a fixed catalog; remembers what was sent. */
export class FakeKrogerApi implements KrogerApi {
  private readonly _state: MutableStateFlow<KrogerStatus>;
  readonly state: StateFlow<KrogerStatus>;
  readonly cart: [string, number][] = [];
  readonly searched: string[] = [];
  connects = 0;
  approves = true;

  constructor(
    private readonly catalog: ReadonlyMap<string, readonly KrogerProduct[]>,
    f: { connected?: boolean; enabled?: boolean; store?: KrogerLocation | null } = {},
  ) {
    this._state = new MutableStateFlow<KrogerStatus>({ enabled: f.enabled ?? true, connected: f.connected ?? true, clientId: 'demo', store: f.store ?? null });
    this.state = this._state;
  }

  get connected(): boolean {
    return this._state.value.connected;
  }

  async refresh(): Promise<KrogerStatus> {
    return this._state.value;
  }

  async connect(): Promise<void> {
    this.connects += 1;
    if (!this.approves) throw new KrogerProblem("Kroger didn't connect. Tap Connect Kroger to try again.", true);
    this._state.value = { ...this._state.value, connected: true };
  }

  async chooseStore(store: KrogerLocation): Promise<void> {
    this._state.value = { ...this._state.value, store };
  }

  async search(term: string, _locationId: string | null = null, limit = 10): Promise<KrogerProduct[]> {
    this.searched.push(term);
    const t = term.toLowerCase();
    const out: KrogerProduct[] = [];
    for (const [k, v] of this.catalog) if (t.includes(k) || k.includes(t)) out.push(...v);
    return out.slice(0, limit);
  }

  async locationsNear(_zip: string): Promise<KrogerLocation[]> {
    return [{ locationId: '014', name: 'Kroger Test', address: '1 Main St' }];
  }

  async addToCart(items: readonly (readonly [string, number])[]): Promise<void> {
    if (!this.connected) throw new KrogerProblem('Connect your Kroger account first.', true);
    for (const [u, q] of items) this.cart.push([u, q]);
  }
}

// ------------------------------------------------------------------------------------------------ the cart screen

/** One grocery item and the product it will be sent as (null = no good match yet). */
export interface KrogerLine {
  readonly item: GroceryItem;
  readonly product: KrogerProduct | null;
  readonly searching: boolean;
  readonly removed: boolean;
}

export interface KrogerCartState {
  readonly lines: readonly KrogerLine[];
  readonly sending: boolean;
  readonly connecting: boolean;
  readonly problem: string | null;
  readonly needsSignIn: boolean;
}

export const KrogerCartWords = {
  intro: "Best guesses for your list. Take out what you don't want, or tap one to pick something else. Nothing is sent until you tap Send.",
  pickStore: 'Pick your Kroger for prices and aisles',
  offline: "Couldn't reach Kroger. Try again in a minute.",
  connected: 'Kroger connected',
  send: (n: number): string => `Send ${n} to Kroger cart`,
  sent: (n: number): string => `Sent ${n} item${n === 1 ? '' : 's'} to your Kroger cart`,
  /** The line under an item: what it will be sent as. */
  sub(l: KrogerLine): string {
    if (l.searching) return 'Looking at Kroger…';
    const p = l.product;
    if (p === null) return 'No good match. Tap to search.';
    return [p.description, ...(p.size !== null ? [p.size] : []), ...(p.price !== null ? [`$${p.price.toFixed(2)}`] : []), ...(p.aisle !== null ? [p.aisle] : []), ...(!p.inStock ? ['out of stock'] : [])].join(' · ');
  },
  /** The line under a search result. */
  result: (p: KrogerProduct): string =>
    [...(p.brand !== null ? [p.brand] : []), ...(p.size !== null ? [p.size] : []), ...(p.price !== null ? [`$${p.price.toFixed(2)}`] : []), ...(!p.inStock ? ['out of stock'] : [])].join(' · '),
  zipHint: 'Type a ZIP code to find Kroger stores near it.',
  noStores: 'No Kroger stores found for that ZIP code.',
};

export class KrogerCartController {
  private readonly _state: MutableStateFlow<KrogerCartState>;
  readonly state: StateFlow<KrogerCartState>;
  private disposed = false;

  constructor(
    readonly api: KrogerApi,
    items: readonly GroceryItem[],
  ) {
    this._state = new MutableStateFlow<KrogerCartState>({
      lines: items.map((item) => ({ item, product: null, searching: true, removed: false })),
      sending: false,
      connecting: false,
      problem: null,
      needsSignIn: false,
    });
    this.state = this._state;
  }

  /** Guess every line (the screen calls this once it shows). */
  start(): Promise<void> {
    return Promise.all(this._state.value.lines.map((l) => this.guess(l.item.id))).then(() => {});
  }

  get ready(): number {
    return this._state.value.lines.filter((l) => !l.removed && l.product !== null).length;
  }

  private set(change: Partial<KrogerCartState>): void {
    if (!this.disposed) this._state.value = { ...this._state.value, ...change };
  }

  private line(id: string, change: Partial<KrogerLine>): void {
    this.set({ lines: this._state.value.lines.map((l) => (l.item.id === id ? { ...l, ...change } : l)) });
  }

  private async guess(id: string): Promise<void> {
    const l = this._state.value.lines.find((x) => x.item.id === id);
    if (l === undefined) return;
    const term = this.searchTermOf(l.item);
    let found: KrogerProduct[];
    try {
      found = await this.api.search(term);
    } catch {
      found = [];
    }
    this.line(id, { product: KrogerMatch.best(term, found), searching: false });
  }

  toggle(id: string): void {
    const l = this._state.value.lines.find((x) => x.item.id === id);
    if (l !== undefined) this.line(id, { removed: !l.removed });
  }

  /** A product picked from the search sheet. */
  pick(id: string, product: KrogerProduct): void {
    this.line(id, { product, removed: false });
  }

  /** The search words; with the item's brand in front when it has one (Todd 2026-12-01, the brand field). */
  searchTermOf(item: GroceryItem): string {
    return brandedQuery(item.brand ?? null, KrogerMatch.searchTerm(item.name));
  }

  async connect(): Promise<boolean> {
    this.set({ connecting: true, problem: null, needsSignIn: false });
    try {
      await this.api.connect();
      return true;
    } catch (e) {
      if (e instanceof KrogerProblem) this.set({ problem: e.message, needsSignIn: e.needsSignIn });
      else this.set({ problem: KrogerCartWords.offline });
      return false;
    } finally {
      this.set({ connecting: false });
    }
  }

  /** New store: saved on the server, then every line guessed again for its prices, aisles and stock. */
  async chooseStore(store: KrogerLocation): Promise<void> {
    try {
      await this.api.chooseStore(store);
    } catch {
      this.set({ problem: "Couldn't save the store. Try again." });
      return;
    }
    const again = this._state.value.lines.filter((l) => !l.removed);
    for (const l of again) this.line(l.item.id, { searching: true });
    await Promise.all(again.map((l) => this.guess(l.item.id)));
  }

  /** Sends what is ready. Returns the grocery items now in the Kroger cart (null = nothing went). */
  async send(): Promise<GroceryItem[] | null> {
    const go = this._state.value.lines.filter((l) => !l.removed && l.product !== null);
    if (go.length === 0) return null;
    this.set({ sending: true, problem: null, needsSignIn: false });
    try {
      await this.api.addToCart(go.map((l) => [l.product!.upc, 1] as const));
      return go.map((l) => l.item);
    } catch (e) {
      if (e instanceof KrogerProblem) this.set({ problem: e.message, needsSignIn: e.needsSignIn });
      else this.set({ problem: KrogerCartWords.offline });
      return null;
    } finally {
      this.set({ sending: false });
    }
  }

  dispose(): void {
    this.disposed = true;
  }
}
