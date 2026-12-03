// Twin of coquina_flutter test/features/grocery/kroger_cart_test.dart (app 1.0.46). The screen tests drive
// KrogerCartController here; the HttpKrogerApi tests are the Dart ones with the same fake server and HTTP.
import { describe, expect, test } from 'vitest';
import {
  FakeKrogerApi,
  HttpKrogerApi,
  KrogerAuth,
  KrogerCallbackHub,
  KrogerCallbacks,
  KrogerCartController,
  KrogerCartWords,
  KrogerProblem,
  type KrogerServer,
} from '../../src/grocery/krogerApi';
import { krogerProduct, type KrogerProduct } from '../../src/grocery/krogerMatch';
import { groceryItem, type GroceryItem } from '../../src/model/models';

const ITEMS: GroceryItem[] = [
  groceryItem('a', 'hass avocado', '2 ripe Hass avocados', { manual: true, store: 'Kroger' }),
  groceryItem('b', 'milk', 'Whole milk', { manual: true, store: 'Kroger' }),
  groceryItem('c', 'saffron', 'Saffron', { manual: true, store: 'Kroger' }),
];

const api = (connected = true): FakeKrogerApi =>
  new FakeKrogerApi(
    new Map<string, KrogerProduct[]>([
      ['avocado', [krogerProduct('1', 'u-oil', 'Avocado Oil'), krogerProduct('2', 'u-hass', 'Hass Avocados', { price: 1.25 })]],
      ['milk', [krogerProduct('3', 'u-milk', 'Whole Milk', { size: '1 gal' }), krogerProduct('4', 'u-2pct', '2% Reduced Fat Milk', { size: '1 gal' })]],
    ]),
    { connected },
  );

const line = (c: KrogerCartController, id: string) => c.state.value.lines.find((l) => l.item.id === id)!;

describe('the cart screen', () => {
  test('the authorize URL and the callback check', () => {
    const u = new URL(KrogerAuth.authorizeUrl('abc', 's1'));
    expect(u.host).toBe('api.kroger.com');
    expect(u.searchParams.get('scope')).toContain('cart.basic:write');
    expect(u.searchParams.get('redirect_uri')).toBe('https://coquina.cooking/kroger/callback');
    // The return page on the earlier addresses is still read as a callback (still registered at Kroger and served).
    expect(KrogerAuth.codeFrom('https://coquina.classical.coffee/kroger/callback?code=old&state=s1', 's1')).toBe('old');
    expect(KrogerAuth.codeFrom('https://recipe-14bb2.web.app/kroger/callback?code=old&state=s1', 's1')).toBe('old');
    expect(KrogerAuth.codeFrom('https://example.com/kroger/callback?code=old&state=s1', 's1')).toBeNull();
    expect(KrogerAuth.codeFrom('coquina://kroger/callback?code=xyz&state=s1', 's1')).toBe('xyz');
    expect(KrogerCallbacks.offer('coquina://kroger/callback?code=xyz&state=s1')).toBe(true);
    expect(KrogerCallbacks.offer('coquina://join/ABCDEFGH')).toBe(false);
    expect(KrogerAuth.newState().length).toBe(32);
    expect(KrogerAuth.codeFrom(`${KrogerAuth.redirectUri}?code=xyz&state=s1`, 's1')).toBe('xyz');
    expect(KrogerAuth.codeFrom(`${KrogerAuth.redirectUri}?code=xyz&state=evil`, 's1')).toBeNull();
    expect(KrogerAuth.codeFrom('https://elsewhere.example/?code=xyz&state=s1', 's1')).toBeNull();
  });

  test('best guesses for each item; no match says so', async () => {
    const c = new KrogerCartController(api(), ITEMS);
    expect(KrogerCartWords.sub(line(c, 'a'))).toBe('Looking at Kroger…');
    await c.start();
    expect(KrogerCartWords.sub(line(c, 'a'))).toBe('Hass Avocados · $1.25');
    expect(KrogerCartWords.sub(line(c, 'b'))).toBe('Whole Milk · 1 gal');
    expect(KrogerCartWords.sub(line(c, 'c'))).toBe('No good match. Tap to search.');
    expect(KrogerCartWords.send(c.ready)).toBe('Send 2 to Kroger cart');
  });

  test('take one out, pick another by searching, then send only those', async () => {
    const a = api();
    const c = new KrogerCartController(a, ITEMS);
    await c.start();
    c.toggle('a');
    expect(c.ready).toBe(1);
    const found = await a.search(c.searchTermOf(ITEMS[1]!));
    c.pick('b', found.find((p) => p.description === '2% Reduced Fat Milk')!);
    const sent = await c.send();
    expect(a.cart).toEqual([['u-2pct', 1]]);
    expect(sent!.map((g) => g.name)).toEqual(['Whole milk']);
    expect(KrogerCartWords.sent(1)).toBe('Sent 1 item to your Kroger cart');
  });

  test('not connected: says so and sends nothing', async () => {
    const a = api(false);
    const c = new KrogerCartController(a, ITEMS);
    await c.start();
    expect(await c.send()).toBeNull();
    expect(c.state.value.problem).toBe('Connect your Kroger account first.');
    expect(c.state.value.needsSignIn).toBe(true);
    expect(a.cart).toEqual([]);
  });

  test('not connected: Connect Kroger connects', async () => {
    const a = api(false);
    const c = new KrogerCartController(a, ITEMS);
    expect(await c.connect()).toBe(true);
    expect(a.connects).toBe(1);
    expect(a.state.value.connected).toBe(true);
    a.approves = false;
    expect(await c.connect()).toBe(false);
    expect(c.state.value.needsSignIn).toBe(true);
  });

  test('pick a store by ZIP: saved, and the guesses run again for it', async () => {
    const a = api();
    const c = new KrogerCartController(a, ITEMS);
    await c.start();
    const before = a.searched.length;
    const stores = await a.locationsNear('40502');
    await c.chooseStore(stores[0]!);
    expect(a.state.value.store?.locationId).toBe('014');
    expect(a.searched.length).toBeGreaterThan(before);
  });
});

class FakeServer implements KrogerServer {
  readonly calls: [string, Readonly<Record<string, unknown>>][] = [];
  async call(action: string, data: Readonly<Record<string, unknown>> = {}) {
    this.calls.push([action, data]);
    switch (action) {
      case 'status':
        return { ok: true, enabled: true, clientId: 'cid', connected: false };
      case 'app':
        return { ok: true, accessToken: 'APP', expiresAt: Date.now() + 1800000 };
      case 'exchange':
      case 'customer':
        return { ok: true, accessToken: 'CUST', expiresAt: Date.now() + 1800000 };
      case 'setStore':
        return { ok: true };
      default:
        return { ok: false };
    }
  }
}

describe('HttpKrogerApi', () => {
  test('connect through the callback link, search at the store, add to cart', async () => {
    const server = new FakeServer();
    const links = new KrogerCallbackHub();
    const sent: { url: string; method: string; headers: Record<string, string> }[] = [];
    let opened: string | null = null;
    const k = new HttpKrogerApi(
      server,
      async (url) => {
        opened = url;
        const state = new URL(url).searchParams.get('state')!;
        queueMicrotask(() => links.offer(`coquina://kroger/callback?code=C1&state=${state}`));
        return true;
      },
      {
        callbacks: links,
        fetch: async (url, init) => {
          sent.push({ url, method: init.method ?? 'GET', headers: init.headers });
          const body = (status: number, s: string) => ({ status, text: async () => s });
          if (new URL(url).pathname.endsWith('/products')) {
            return body(200, JSON.stringify({ data: [{ productId: '1', upc: 'u1', description: 'Whole Milk', aisleLocations: [{ description: 'Aisle 12', number: '12' }] }] }));
          }
          if (new URL(url).pathname.endsWith('/cart/add')) return body(204, '');
          return body(404, '{}');
        },
      },
    );
    await k.refresh();
    expect(k.state.value.enabled).toBe(true);
    expect(k.connected).toBe(false);
    await k.connect();
    expect(new URL(opened!).searchParams.get('client_id')).toBe('cid');
    expect(server.calls.at(-1)).toEqual(['exchange', { code: 'C1', redirectUri: KrogerAuth.redirectUri }]);
    expect(k.connected).toBe(true);

    await k.chooseStore({ locationId: '01400943', name: 'Kroger Main', address: '1 Main St' });
    const found = await k.search('milk');
    expect(found[0]!.aisle).toBe('Aisle 12');
    expect(new URL(sent.at(-1)!.url).searchParams.get('filter.locationId')).toBe('01400943');
    expect(sent.at(-1)!.headers['Authorization']).toBe('Bearer APP');
    await k.search('milk');
    expect(sent.filter((r) => new URL(r.url).pathname.endsWith('/products')).length).toBe(1);

    await k.addToCart([['u1', 1]]);
    expect(new URL(sent.at(-1)!.url).pathname).toBe('/v1/cart/add');
    expect(sent.at(-1)!.method).toBe('PUT');
    expect(sent.at(-1)!.headers['Authorization']).toBe('Bearer CUST');
    expect(server.calls.filter((c) => c[0] === 'customer')).toEqual([]);
  });

  test('a callback with the wrong state is ignored; a refusal asks to connect again', async () => {
    const server = new FakeServer();
    const links = new KrogerCallbackHub();
    const k = new HttpKrogerApi(
      server,
      async () => {
        queueMicrotask(() => links.offer('coquina://kroger/callback?code=EVIL&state=forged'));
        return true;
      },
      { callbacks: links, signInWaitMs: 200 },
    );
    const err = await k.connect().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KrogerProblem);
    expect((err as KrogerProblem).needsSignIn).toBe(true);
    expect(server.calls.map((c) => c[0])).not.toContain('exchange');
  });
});
