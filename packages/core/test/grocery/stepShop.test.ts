import { describe, expect, test } from 'vitest';
import { AzureGate, AzureSearch, AzureSignIn, StepShop, StepShopRefused, WalmartSearch, isStepShopChain, stepShopQuery, stepShopStops, type AzureGatePhase } from '../../src/grocery/stepShop';
import { STORE_CHAIN_LABELS, SUGGESTED_STORES, storeChainOf } from '../../src/grocery/storeBook';
import { groceryItem } from '../../src/model/models';

const item = (id: string, name: string) => groceryItem(id, name.toLowerCase(), name);
const ON = { enabled: true } as const;

describe('WalmartSearch', () => {
  test('a plain public search link, %20 for spaces', () => {
    expect(WalmartSearch.url('roma tomatoes')).toBe('https://www.walmart.com/search?q=roma%20tomatoes');
    expect(WalmartSearch.url('half & half jalapeño')).toBe('https://www.walmart.com/search?q=half%20%26%20half%20jalape%C3%B1o');
    expect(WalmartSearch.urlForItem(item('1', '2 lb ripe Roma tomatoes, diced'))).toBe('https://www.walmart.com/search?q=roma%20tomatoes');
  });
});

describe('AzureSearch', () => {
  test('the query is a percent-encoded path segment', () => {
    expect(AzureSearch.url('black beans')).toBe('https://www.azurestandard.com/shop/search/black%20beans');
    expect(AzureSearch.url('half & half')).toBe('https://www.azurestandard.com/shop/search/half%20%26%20half');
    expect(AzureSearch.url('and/or salt')).toBe('https://www.azurestandard.com/shop/search/and%2For%20salt');
    expect(AzureSearch.url('jalapeño')).toBe('https://www.azurestandard.com/shop/search/jalape%C3%B1o');
    expect(AzureSearch.urlForItem(item('1', '2 lb ripe Roma tomatoes, diced'))).toBe('https://www.azurestandard.com/shop/search/roma%20tomatoes');
    expect(stepShopStops('azure', [item('1', 'black beans')], ON)[0]!.url).toBe('https://www.azurestandard.com/shop/search/black%20beans');
  });
});

describe('AzureSearch: search results, never a category page (Todd 2026-12-02)', () => {
  const almonds = groceryItem('s', 'slivered almonds', 'Slivered almonds');

  test("the address Azure's own search box goes to: /shop/search/<words>, %20 for spaces", () => {
    expect(AzureSearch.urlForItem(almonds)).toBe('https://www.azurestandard.com/shop/search/slivered%20almonds');
    expect(AzureSearch.url('  slivered almonds  ')).toBe('https://www.azurestandard.com/shop/search/slivered%20almonds');
    expect(AzureSearch.url("lawry's seasoned salt")).toBe('https://www.azurestandard.com/shop/search/lawry%27s%20seasoned%20salt');
    expect(AzureSearch.url('50% cacao? #1')).toBe('https://www.azurestandard.com/shop/search/50%25%20cacao%3F%20%231');
    // Every query stays one path segment: nothing that could end it or start a query string is left bare.
    for (const q of ['a/b', 'a?b', 'a#b', 'a%b', 'a&b', 'a+b', "a'b", 'a b']) {
      const seg = AzureSearch.url(q).slice(AzureSearch.SEARCH_URL.length);
      expect(seg).not.toMatch(/[/?#+ ]/);
      expect(decodeURIComponent(seg)).toBe(q);
    }
    // Never the bare /shop/search/ (a 404 on Azure): the item key stands in for a name with no product words.
    expect(AzureSearch.urlForItem(groceryItem('x', 'mystery', '!!!'))).toBe('https://www.azurestandard.com/shop/search/mystery');
  });

  test("the brand only when it is Azure's own: its search finds nothing for other brands' words", () => {
    expect(AzureSearch.query({ ...almonds, brand: 'Blue Diamond' })).toBe('slivered almonds');
    expect(AzureSearch.urlForItem({ ...almonds, brand: 'Kirkland' })).toBe('https://www.azurestandard.com/shop/search/slivered%20almonds');
    expect(AzureSearch.query({ ...almonds, brand: 'Azure Market' })).toBe('azure market slivered almonds');
    expect(AzureSearch.query({ ...almonds, brand: ' Azure Market Organics ' })).toBe('azure market organics slivered almonds');
    expect(AzureSearch.query({ ...almonds, brand: 'Azurest' })).toBe('slivered almonds');
    // Meijer and Walmart keep the brand in front; the stop's query is the one its search got.
    expect(stepShopQuery('walmart', { ...almonds, brand: 'Blue Diamond' })).toBe('blue diamond slivered almonds');
    expect(stepShopStops('azure', [{ ...almonds, brand: 'Blue Diamond' }], ON)[0]).toMatchObject({
      query: 'slivered almonds',
      url: 'https://www.azurestandard.com/shop/search/slivered%20almonds',
    });
  });
});

describe('AzureSignIn: which Azure page the panel is on', () => {
  test('pages are told apart by address alone, on azurestandard.com only', () => {
    expect(AzureSignIn.path('https://www.azurestandard.com/sign-in?next=%2Fmy-account')).toBe('/sign-in');
    expect(AzureSignIn.path('https://azurestandard.com/My-Account/')).toBe('/my-account');
    expect(AzureSignIn.path('https://www.azurestandard.com')).toBe('/');
    expect(AzureSignIn.path('https://www.azurestandard.com.evil.example/sign-in')).toBeNull();
    expect(AzureSignIn.path('https://example.com/?u=https://www.azurestandard.com/sign-in')).toBeNull();
    expect(AzureSignIn.isSignInPage('https://www.azurestandard.com/sign-in?next=%2Fmy-account')).toBe(true);
    expect(AzureSignIn.isSignInPage('https://www.azurestandard.com/sign-up')).toBe(true);
    expect(AzureSignIn.isSignInPage('https://www.azurestandard.com/sign-instructions')).toBe(false);
    expect(AzureSignIn.isSignInPage('https://www.azurestandard.com/my-account')).toBe(false);
    expect(AzureSignIn.isAccountPage('https://www.azurestandard.com/my-account')).toBe(true);
    expect(AzureSignIn.isAccountPage('https://www.azurestandard.com/my-account/orders')).toBe(true);
    expect(AzureSignIn.isSearchPage('https://www.azurestandard.com/shop/search/slivered%20almonds')).toBe(true);
    expect(AzureSignIn.isSearchPage('https://www.azurestandard.com/shop/category')).toBe(false);
  });

  test("the sign-in page goes on to item 1's search (next is a path, encoded as Azure does)", () => {
    expect(AzureSignIn.signInUrl('https://www.azurestandard.com/shop/search/slivered%20almonds')).toBe(
      'https://www.azurestandard.com/sign-in?next=%2Fshop%2Fsearch%2Fslivered%2520almonds',
    );
    expect(AzureSignIn.signInUrl()).toBe('https://www.azurestandard.com/sign-in');
    // Never a next off Azure.
    expect(AzureSignIn.signInUrl('https://example.com/x')).toBe('https://www.azurestandard.com/sign-in');
  });
});

describe('AzureGate: signed in before the first item', () => {
  const item1 = 'https://www.azurestandard.com/shop/search/slivered%20almonds';
  const account = 'https://www.azurestandard.com/my-account';
  const signInRedirect = 'https://www.azurestandard.com/sign-in?next=%2Fmy-account';

  test('only Azure trips check; Meijer and Walmart start on item 1 as before', () => {
    expect(AzureGate.start('azure')).toBe('checking');
    expect(AzureGate.start('meijer')).toBe('shopping');
    expect(AzureGate.start('walmart')).toBe('shopping');
    expect(AzureGate.pageUrl('checking', item1)).toBe(account);
    expect(AzureGate.pageUrl('signIn', item1)).toBe(AzureSignIn.signInUrl(item1));
    expect(AzureGate.pageUrl('shopping', item1)).toBeNull();
  });

  test('signed out: the account page moves to sign-in, the sign-in step shows; signing in there goes to item 1', () => {
    let g: AzureGatePhase = AzureGate.start('azure');
    g = AzureGate.onPage(g, account);
    expect(g).toBe('checking');
    g = AzureGate.onPage(g, signInRedirect);
    expect(g).toBe('signIn');
    // A late settle never undoes it.
    expect(AzureGate.settled(g, account)).toBe('signIn');
    // Typing on the sign-in page, a trip to sign-up: still the sign-in step.
    g = AzureGate.onPage(g, AzureSignIn.signInUrl(item1));
    g = AzureGate.onPage(g, 'https://www.azurestandard.com/sign-up');
    expect(g).toBe('signIn');
    // Azure follows next to item 1's results once signed in.
    expect(AzureGate.onPage(g, item1)).toBe('shopping');
    // Or the person says so.
    expect(AzureGate.confirm()).toBe('shopping');
  });

  test('signed in: the account page stays put, so straight to item 1', () => {
    let g: AzureGatePhase = AzureGate.onPage(AzureGate.start('azure'), account);
    g = AzureGate.settled(g, account);
    expect(g).toBe('shopping');
    expect(AzureGate.settled(AzureGate.start('azure'), 'https://www.azurestandard.com/my-account/orders')).toBe('shopping');
  });

  test("can't tell: the sign-in step, never stuck", () => {
    expect(AzureGate.settled('checking', 'https://www.azurestandard.com/')).toBe('signIn');
    expect(AzureGate.settled('checking', 'about:blank')).toBe('signIn');
    expect(AzureGate.timedOut('checking')).toBe('signIn');
    expect(AzureGate.timedOut('shopping')).toBe('shopping');
    expect(AzureGate.confirm()).toBe('shopping');
    // Once shopping, nothing in the panel sends the trip back to the sign-in step.
    expect(AzureGate.onPage('shopping', signInRedirect)).toBe('shopping');
    expect(AzureGate.settled('shopping', signInRedirect)).toBe('shopping');
  });

  test("signing in partway through comes back to the item's search, not Azure's Shop All Products page", () => {
    const signIn = 'https://www.azurestandard.com/sign-in';
    expect(AzureGate.backToSearch(signIn, 'https://www.azurestandard.com/shop/category')).toBe(true);
    expect(AzureGate.backToSearch(signIn, 'https://www.azurestandard.com/')).toBe(true);
    // Azure followed next back to a search, or the person is still signing in: leave it.
    expect(AzureGate.backToSearch(`${signIn}?next=%2Fshop%2Fsearch%2Fmilk`, item1)).toBe(false);
    expect(AzureGate.backToSearch(signIn, 'https://www.azurestandard.com/sign-up')).toBe(false);
    // Browsing on their own, or off Azure: leave it.
    expect(AzureGate.backToSearch(item1, 'https://www.azurestandard.com/shop/category')).toBe(false);
    expect(AzureGate.backToSearch(null, 'https://www.azurestandard.com/shop/category')).toBe(false);
    expect(AzureGate.backToSearch(signIn, 'https://accounts.google.com/x')).toBe(false);
  });

  test('the words', () => {
    expect(AzureSignIn.text.signIn).toBe('Sign in to Azure Standard first, so items go into your cart');
    expect(AzureSignIn.text.start).toBe("I'm signed in, start shopping");
  });
});

describe('Azure Standard as a store', () => {
  test('read from the name, steps through, and is offered by default', () => {
    expect(storeChainOf('Azure Standard')).toBe('azure');
    expect(storeChainOf('azurestandard drop')).toBe('azure');
    expect(isStepShopChain('azure')).toBe(true);
    expect(STORE_CHAIN_LABELS.azure).toBe('Azure Standard');
    expect(SUGGESTED_STORES).toEqual(['Kroger', 'Meijer', 'Walmart', 'Azure Standard']);
  });
});

describe('chains', () => {
  test('Walmart is read from the name; only Meijer and Walmart step through', () => {
    expect(storeChainOf('Walmart Supercenter')).toBe('walmart');
    expect(isStepShopChain('walmart')).toBe(true);
    expect(isStepShopChain('meijer')).toBe(true);
    expect(isStepShopChain('kroger')).toBe(false);
    expect(isStepShopChain('other')).toBe(false);
  });
});

describe('StepShop', () => {
  const stops = stepShopStops('meijer', [item('a', 'Roma tomatoes'), item('b', 'Milk'), item('c', 'Eggs')], ON);

  test('stops are the items in order, each with its own Meijer search', () => {
    expect(stops.map((s) => s.url)).toEqual([
      'https://www.meijer.com/shopping/search.html?text=roma%20tomatoes',
      'https://www.meijer.com/shopping/search.html?text=milk',
      'https://www.meijer.com/shopping/search.html?text=eggs',
    ]);
  });

  test('added and skip move through the list and end on the done screen', () => {
    let t = StepShop.start();
    t = StepShop.added(t, stops);
    expect(t.index).toBe(1);
    t = StepShop.skip(t, stops);
    t = StepShop.added(t, stops);
    expect(t.done).toBe(true);
    expect(t.index).toBe(2);
    expect(StepShop.addedItems(t, stops).map((i) => i.id)).toEqual(['a', 'c']);
    // Nothing moves once done, except Back.
    expect(StepShop.added(t, stops)).toBe(t);
    t = StepShop.back(t);
    expect(t.done).toBe(false);
    expect(t.index).toBe(2);
  });

  test('going back and skipping un-counts an item; back stops at the first', () => {
    let t = StepShop.added(StepShop.start(), stops);
    t = StepShop.back(t);
    expect(t.index).toBe(0);
    t = StepShop.skip(t, stops);
    expect(StepShop.addedItems(t, stops)).toEqual([]);
    expect(StepShop.back(StepShop.back(t)).index).toBe(0);
  });

  test('an empty list is done at once and never throws', () => {
    const t = StepShop.added(StepShop.start(), []);
    expect(t.index).toBe(0);
    expect(StepShop.next(StepShop.start(), []).done).toBe(true);
  });
});

describe("StepShopRefused: the store's site refuses the page", () => {
  test('403 and 429 are refusals; an ordinary page, a missing page or a store outage is not', () => {
    expect(StepShopRefused.isRefusal(403)).toBe(true);
    expect(StepShopRefused.isRefusal(429)).toBe(true);
    for (const code of [200, 301, 404, 500, 503]) expect(StepShopRefused.isRefusal(code)).toBe(false);
  });
  test("the note names the store's site", () => {
    expect(StepShopRefused.text.note('meijer.com')).toBe("meijer.com wouldn't open this page here. It should open in your phone's browser.");
  });
});
