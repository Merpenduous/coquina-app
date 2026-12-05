// Twin of coquina_flutter test/features/add/browser_logic_test.dart (Todd's change 1.0.17). decodePageHtml has no
// twin: react-native-webview hands the page back as a message, already a plain string.
import { expect, test } from 'vitest';
import { addressToUrl, BROWSER_SEARCH_URL, browserOpen, browserStep, isRecipeSiteUrl, navigationFor, searchOrLink, searchUrl, webHost } from '../../src/add/browserLogic';
import { hostIsUnder, isRecipeHost, RECIPE_SITES } from '../../src/importer/recipeSites';
import { stepShopStep } from '../../src/grocery/stepShop';

test('addressToUrl: addresses load, other text searches', () => {
  expect(addressToUrl('https://www.allrecipes.com/recipe/1')).toBe('https://www.allrecipes.com/recipe/1');
  expect(addressToUrl('  allrecipes.com/recipe/1 ')).toBe('https://allrecipes.com/recipe/1');
  expect(addressToUrl('localhost:8080')).toBe('https://localhost:8080');
  // Searches are Google with SafeSearch on, and " recipe" added unless the words already say it.
  expect(addressToUrl('onion soup')).toBe('https://www.google.com/search?safe=active&q=onion+soup+recipe');
  expect(addressToUrl('soup')).toBe('https://www.google.com/search?safe=active&q=soup+recipe');
  expect(addressToUrl('best Recipes for soup')).toBe('https://www.google.com/search?safe=active&q=best+Recipes+for+soup');
  expect(addressToUrl('mailto:me@example.test')!.startsWith(BROWSER_SEARCH_URL)).toBe(true);
  expect(addressToUrl('   ')).toBeNull();
});

test('searchOrLink: Search for recipes searches words and imports links', () => {
  expect(searchOrLink('waffles')).toEqual({ kind: 'search', url: 'https://www.google.com/search?safe=active&q=waffles+recipes' });
  expect(searchOrLink('  chicken pot pie ')).toEqual({ kind: 'search', url: 'https://www.google.com/search?safe=active&q=chicken+pot+pie+recipes' });
  expect(searchOrLink('best recipe for soup')!.url).toBe('https://www.google.com/search?safe=active&q=best+recipe+for+soup');
  expect(searchOrLink('https://www.allrecipes.com/recipe/1')).toEqual({ kind: 'link', url: 'https://www.allrecipes.com/recipe/1' });
  expect(searchOrLink('allrecipes.com/recipe/1')).toEqual({ kind: 'link', url: 'https://allrecipes.com/recipe/1' });
  expect(searchOrLink('Try this! https://example.com/pie. via Chrome')).toEqual({ kind: 'link', url: 'https://example.com/pie' });
  expect(searchOrLink('   ')).toBeNull();
});

test('navigationFor: web pages load, tel/mailto go outside, the rest is blocked', () => {
  expect(navigationFor('https://example.test/a')).toBe('allow');
  expect(navigationFor('http://example.test/a')).toBe('allow');
  expect(navigationFor('about:blank')).toBe('allow');
  expect(navigationFor('tel:+15555550100')).toBe('openOutside');
  expect(navigationFor('mailto:me@example.test')).toBe('openOutside');
  expect(navigationFor('intent://scan/#Intent;scheme=zxing;end')).toBe('block');
  expect(navigationFor('javascript:alert(1)')).toBe('block');
  expect(navigationFor('file:///etc/hosts')).toBe('block');
  expect(navigationFor('market://details?id=x')).toBe('block');
});

test('RECIPE_SITES: plain host names, each once, about 100-150', () => {
  expect(RECIPE_SITES.length).toBeGreaterThanOrEqual(100);
  expect(RECIPE_SITES.length).toBeLessThanOrEqual(160);
  expect(new Set(RECIPE_SITES).size).toBe(RECIPE_SITES.length);
  for (const d of RECIPE_SITES) {
    expect(d).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    expect(d.startsWith('www.')).toBe(false);
  }
  for (const d of ['allrecipes.com', 'seriouseats.com', 'cooking.nytimes.com', 'bonappetit.com', 'budgetbytes.com', 'kingarthurbaking.com', 'tasty.co', 'damndelicious.net', 'halfbakedharvest.com']) {
    expect(RECIPE_SITES).toContain(d);
  }
});

test('the domain matcher: listed sites and their subdomains only, never lookalikes', () => {
  expect(hostIsUnder('allrecipes.com', 'allrecipes.com')).toBe(true);
  expect(hostIsUnder('www.allrecipes.com', 'allrecipes.com')).toBe(true);
  expect(hostIsUnder('notallrecipes.com', 'allrecipes.com')).toBe(false);
  expect(hostIsUnder('allrecipes.com.evil.test', 'allrecipes.com')).toBe(false);

  expect(isRecipeHost('www.allrecipes.com')).toBe(true);
  expect(isRecipeHost('m.allrecipes.com')).toBe(true);
  expect(isRecipeHost('cooking.nytimes.com')).toBe(true);
  expect(isRecipeHost('www.cooking.nytimes.com')).toBe(true);
  // Only the cooking part of a bigger site.
  expect(isRecipeHost('nytimes.com')).toBe(false);
  expect(isRecipeHost('www.nytimes.com')).toBe(false);
  expect(isRecipeHost('com')).toBe(false);

  const yes = ['https://www.allrecipes.com/recipe/21014/good-old-fashioned-pancakes/', 'http://allrecipes.com/recipe/1', 'HTTPS://WWW.SeriousEats.com/x', 'https://allrecipes.com./x', 'https://allrecipes.com:443/x', 'http://allrecipes.com:80/x'];
  for (const u of yes) expect(isRecipeSiteUrl(u)).toBe(true);
  const no = [
    'https://allrecipes.com.evil.test/recipe/1', // the listed name as a subdomain of another site
    'https://evilallrecipes.com/',
    'https://allrecipes.co/',
    'https://allrecipes.com@evil.test/', // user-name trick: the host is evil.test
    'https://evil.test\\@allrecipes.com/',
    'https://evil.test/?u=https://www.allrecipes.com/',
    'https://evil.test/www.allrecipes.com',
    'https://allrecipes.com%2eevil.test/',
    'https://allrecipes.com:8443/x', // a port other than the default
    'http://allrecipes.com:8080/x',
    'https://127.0.0.1/', // IP addresses
    'http://93.184.216.34/recipe',
    'https://[::1]/',
    'https://0x7f.1/',
    'javascript:location="https://www.allrecipes.com"',
    'data:text/html,<a href="https://www.allrecipes.com">x</a>',
    'file:///www.allrecipes.com',
    'ftp://allrecipes.com/',
    '',
  ];
  for (const u of no) expect(isRecipeSiteUrl(u), u).toBe(false);
  expect(webHost('https://Www.AllRecipes.com./a')).toBe('www.allrecipes.com');
});

test('browserStep: recipe sites load here, other sites open in the phone browser, other schemes are ignored', () => {
  const load = { kind: 'load' };
  expect(browserStep('https://www.allrecipes.com/recipe/1', true)).toEqual(load);
  expect(browserStep('http://smittenkitchen.com/2020/01/x/', true)).toEqual(load);
  expect(browserStep('https://cooking.nytimes.com/recipes/1', true)).toEqual(load);
  expect(browserStep('about:blank', true)).toEqual(load);
  for (const u of ['https://www.nytimes.com/section/politics', 'https://www.youtube.com/watch?v=1', 'https://allrecipes.com.evil.test/', 'https://allrecipes.com:8443/', 'http://192.168.1.1/', 'https://allrecipes.com@evil.test/']) {
    expect(browserStep(u, true), u).toEqual({ kind: 'outside', url: u });
  }
  expect(browserStep('tel:+15555550100', true)).toEqual({ kind: 'outside', url: 'tel:+15555550100' });
  expect(browserStep('mailto:me@example.test', true)).toEqual({ kind: 'outside', url: 'mailto:me@example.test' });
  for (const u of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/hosts', 'intent://scan/#Intent;scheme=zxing;end', 'market://details?id=x', 'blob:https://www.allrecipes.com/1']) {
    expect(browserStep(u, true), u).toEqual({ kind: 'block' });
  }
});

test('browserStep: frames inside a page are not navigation (ads, videos, images load; odd schemes are ignored)', () => {
  expect(browserStep('https://ads.example.test/frame', false)).toEqual({ kind: 'load' });
  expect(browserStep('https://www.youtube.com/embed/1', false)).toEqual({ kind: 'load' });
  expect(browserStep('about:srcdoc', false)).toEqual({ kind: 'load' });
  expect(browserStep('tel:+15555550100', false)).toEqual({ kind: 'block' });
  expect(browserStep('javascript:alert(1)', false)).toEqual({ kind: 'block' });
  expect(browserStep('data:text/html,hi', false)).toEqual({ kind: 'block' });
});

test('browserStep: Google only as a SafeSearch search; its result links go to the page they point at', () => {
  const load = { kind: 'load' };
  expect(browserStep('https://www.google.com/search?safe=active&q=soup+recipe', true)).toEqual(load);
  expect(browserStep('https://www.google.com/search?q=soup&safe=active&start=10', true)).toEqual(load);
  // A search without SafeSearch, or with it turned off, is opened again with it on.
  expect(browserStep('https://www.google.com/search?q=soup&sca_esv=1', true)).toEqual({ kind: 'loadInstead', url: 'https://www.google.com/search?safe=active&q=soup&sca_esv=1' });
  expect(browserStep('https://www.google.com/search?q=soup&safe=off', true)).toEqual({ kind: 'loadInstead', url: 'https://www.google.com/search?safe=active&q=soup' });
  expect(browserStep('https://google.com/search?safe=active&safe=off&q=soup', true)).toEqual({ kind: 'loadInstead', url: 'https://www.google.com/search?safe=active&q=soup' });
  expect(browserStep('https://www.google.com/search?safe=images&q=soup', true)).toEqual({ kind: 'loadInstead', url: 'https://www.google.com/search?safe=active&q=soup' });
  // The "unusual traffic" check page, so a search can go on.
  expect(browserStep('https://www.google.com/sorry/index?continue=x', true)).toEqual(load);
  // Result links: a recipe site loads here, anything else goes outside.
  expect(browserStep('https://www.google.com/url?q=https://www.budgetbytes.com/x/&sa=U', true)).toEqual({ kind: 'loadInstead', url: 'https://www.budgetbytes.com/x/' });
  expect(browserStep('https://www.google.com/url?sa=t&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D1', true)).toEqual({ kind: 'outside', url: 'https://www.youtube.com/watch?v=1' });
  expect(browserStep('https://www.google.com/amp/s/www.allrecipes.com/recipe/1/amp', true)).toEqual({ kind: 'loadInstead', url: 'https://www.allrecipes.com/recipe/1/amp' });
  expect(browserStep('https://www.google.com/url?q=javascript:alert(1)', true)).toEqual({ kind: 'outside', url: 'https://www.google.com/url?q=javascript:alert(1)' });
  // A wrapper inside a wrapper is not followed.
  expect(browserStep('https://www.google.com/url?q=https://www.google.com/url?q=https://www.allrecipes.com/', true).kind).toBe('outside');
  // Every other Google page (Images host, Maps, Sites, settings, the home page) opens in the phone's browser.
  for (const u of ['https://www.google.com/', 'https://www.google.com/maps/place/x', 'https://sites.google.com/view/x', 'https://www.google.com/preferences', 'https://images.google.com/', 'https://www.google.co.uk/search?q=soup', 'https://translate.google.com/?u=x']) {
    expect(browserStep(u, true), u).toEqual({ kind: 'outside', url: u });
  }
});

test('browserOpen: the address bar opens a recipe site here, a search here, anything else outside', () => {
  expect(browserOpen('allrecipes.com/recipe/1')).toEqual({ url: 'https://allrecipes.com/recipe/1', step: { kind: 'load' } });
  expect(browserOpen('pancakes')).toEqual({ url: 'https://www.google.com/search?safe=active&q=pancakes+recipe', step: { kind: 'load' } });
  expect(browserOpen('example.test/a')).toEqual({ url: 'https://example.test/a', step: { kind: 'outside', url: 'https://example.test/a' } });
  expect(browserOpen('localhost:8080')!.step.kind).toBe('outside');
  expect(browserOpen('  ')).toBeNull();
  expect(searchUrl('pie')).toBe(`${BROWSER_SEARCH_URL}pie+recipe`);
});

test('stepShopStep: the shopping panel stays on the store\'s own site', () => {
  const load = { kind: 'load' };
  expect(stepShopStep('https://www.walmart.com/search?q=eggs', 'walmart', true, null)).toEqual(load);
  expect(stepShopStep('https://identity.walmart.com/account/login', 'walmart', true, null)).toEqual(load);
  expect(stepShopStep('https://www.meijer.com/shopping/search.html?text=eggs', 'meijer', true, null)).toEqual(load);
  expect(stepShopStep('https://www.azurestandard.com/sign-in', 'azure', true, null)).toEqual(load);
  // Another store's site, or a footer link, opens in the phone's browser.
  expect(stepShopStep('https://www.walmart.com/', 'meijer', true, null)).toEqual({ kind: 'outside', url: 'https://www.walmart.com/' });
  expect(stepShopStep('https://www.facebook.com/walmart', 'walmart', true, null)).toEqual({ kind: 'outside', url: 'https://www.facebook.com/walmart' });
  expect(stepShopStep('https://walmart.com.evil.test/', 'walmart', true, null).kind).toBe('outside');
  // The link the panel was opened on loads even when it starts somewhere else (a partner link's redirect).
  expect(stepShopStep('https://partner.example.test/go?to=walmart', 'walmart', true, 'https://partner.example.test/go?to=walmart')).toEqual(load);
  expect(stepShopStep('tel:+15555550100', 'walmart', true, null)).toEqual({ kind: 'outside', url: 'tel:+15555550100' });
  expect(stepShopStep('javascript:alert(1)', 'walmart', true, null)).toEqual({ kind: 'block' });
  expect(stepShopStep('https://ads.example.test/frame', 'walmart', false, null)).toEqual(load);
});
