// Shopping partner links (Todd 2026-12-03): the one wrapper every store link goes through, the Walmart alcohol rule,
// the "Partner link" note, the switch's default and its account sync.
import { describe, expect, test } from 'vitest';
import {
  carriesPartnerTag,
  InstacartPlain,
  isPartnerRedirectHost,
  itemFromAlcoholRecipe,
  PARTNER_PROGRAMS,
  partnerLink,
  partnerLinkInfo,
  PartnerLinkWords,
  partnerNote,
  plainLink,
  recipeMentionsAlcohol,
  textMentionsAlcohol,
} from '../../src/shop/partnerLinks';
import { PartnerLinkAccount, PartnerLinkSync } from '../../src/shop/partnerLinkSync';
import { SettingsStore, PreferencesFile, SettingsKeys } from '../../src/settings/settingsStore';
import { storeSearchLink, stepShopStops } from '../../src/grocery/stepShop';
import { groceryItem, recipe } from '../../src/model/models';
import { ingredient, step } from '../../src/model/units';
import { memoryFiles } from '../../src/data/filePort';

const OFF = { enabled: false } as const;

describe('partnerLink with the switch off: plain links', () => {
  test('takes off affiliate and tracking parameters, keeps the search', () => {
    expect(partnerLink('https://www.walmart.com/search?q=roma%20tomatoes&wmlspartner=abc&veh=aff&sourceid=imp_123&affiliates_ad_id=565706&campaign_id=9383&clickid=XYZ&sharedid=co&irgwc=1&u1=sub',
      { store: 'walmart', ...OFF })).toBe('https://www.walmart.com/search?q=roma%20tomatoes');
    expect(partnerLink('https://www.kroger.com/search?query=milk&utm_source=x&utm_medium=aff&irclickid=1&subid=2&subId1=3&aff_id=4&affiliate=5&partnerid=6&gclid=7&fbclid=8',
      { store: 'kroger', ...OFF })).toBe('https://www.kroger.com/search?query=milk');
    expect(partnerLink('https://www.meijer.com/shopping/search.html?text=eggs#top', { store: 'meijer', ...OFF })).toBe('https://www.meijer.com/shopping/search.html?text=eggs#top');
    expect(partnerLink('https://www.azurestandard.com/shop/search/slivered%20almonds?utm_campaign=x', { store: 'azure', ...OFF }))
      .toBe('https://www.azurestandard.com/shop/search/slivered%20almonds');
  });

  test("Amazon's tag is a partner tag only on Amazon; its /ref= path goes too", () => {
    expect(partnerLink('https://www.amazon.com/dp/B000123/ref=as_li_ss_tl?tag=coquina-20&linkCode=ll1&linkId=abc&language=en_US&th=1',
      { store: 'amazon', ...OFF })).toBe('https://www.amazon.com/dp/B000123?language=en_US&th=1');
    expect(partnerLink('https://www.kroger.com/search?query=tag%20sale&tag=red', { store: 'kroger', ...OFF })).toBe('https://www.kroger.com/search?query=tag%20sale&tag=red');
  });

  test('a "half & half" search keeps its encoded ampersand', () => {
    expect(partnerLink('https://www.walmart.com/search?q=half%20%26%20half&utm_source=x', { store: 'walmart', ...OFF })).toBe('https://www.walmart.com/search?q=half%20%26%20half');
  });

  test('partner redirects are unwrapped to the plain destination', () => {
    const dest = 'https://www.walmart.com/ip/12345?utm_source=impact';
    expect(partnerLink(`https://goto.walmart.com/c/111/565706/9383?u=${encodeURIComponent(dest)}&subId1=x`, { store: 'walmart', ...OFF })).toBe('https://www.walmart.com/ip/12345');
    expect(partnerLink(`https://thermoworks.sjv.io/c/1/2/3?u=${encodeURIComponent('https://www.thermoworks.com/thermapen-one/')}`, { store: 'other', ...OFF })).toBe('https://www.thermoworks.com/thermapen-one/');
    expect(partnerLink(`https://click.linksynergy.com/deeplink?id=abc&mid=1&murl=${encodeURIComponent('https://www.example.com/p?a=1&ranMID=2')}`, { store: 'other', ...OFF })).toBe('https://www.example.com/p?a=1');
    expect(partnerLink(`https://www.anrdoezrs.net/click-123-456?url=${encodeURIComponent('https://thrivemarket.com/p/x?cjevent=abc')}`, { store: 'other', ...OFF })).toBe('https://thrivemarket.com/p/x');
    expect(partnerLink('https://www.jdoqocy.com/links/123/type/dlg/https://www.kroger.com/p/milk/0001?cjdata=z', { store: 'kroger', ...OFF })).toBe('https://www.kroger.com/p/milk/0001');
    expect(partnerLink(`https://www.awin1.com/cread.php?awinmid=1&awinaffid=2&ued=${encodeURIComponent('https://shop.kingarthurbaking.com/items/flour')}`, { store: 'other', ...OFF })).toBe('https://shop.kingarthurbaking.com/items/flour');
    expect(partnerLink('https://shareasale.com/r.cfm?b=1&u=2&m=3&urllink=www.example.com%2Fknife&afftrack=', { store: 'other', ...OFF })).toBe('https://www.example.com/knife');
    expect(partnerLink(`https://track.flexlinkspro.com/g.ashx?foid=1&url=${encodeURIComponent('https://www.kroger.com/search?query=eggs')}`, { store: 'kroger', ...OFF })).toBe('https://www.kroger.com/search?query=eggs');
    // A redirect inside a redirect.
    const inner = `https://goto.walmart.com/c/1/2/3?u=${encodeURIComponent('https://www.walmart.com/search?q=flour')}`;
    expect(partnerLink(`https://go.skimresources.com/?id=1&url=${encodeURIComponent(inner)}`, { store: 'walmart', ...OFF })).toBe('https://www.walmart.com/search?q=flour');
  });

  test('a redirect that hides where it goes: the plain fallback, else the store home', () => {
    expect(partnerLink('https://goto.walmart.com/c/111/565706/9383', { store: 'walmart', ...OFF, fallback: 'https://www.walmart.com/search?q=rice&veh=aff' }))
      .toBe('https://www.walmart.com/search?q=rice');
    expect(partnerLink('https://goto.walmart.com/c/111/565706/9383', { store: 'walmart', ...OFF })).toBe('https://www.walmart.com/');
    expect(partnerLink('https://amzn.to/3xYz', { store: 'amazon', ...OFF })).toBe('https://www.amazon.com/');
    expect(partnerLink('https://amzn.to/3xYz', { store: 'other', ...OFF })).toBe('');
    // A fallback that is itself a redirect is never used.
    expect(partnerLink('https://goto.walmart.com/c/1', { store: 'walmart', ...OFF, fallback: 'https://goto.walmart.com/c/2?u=x' })).toBe('https://www.walmart.com/');
  });

  test('Instacart: a developer-platform page becomes a plain instacart.com search, never the platform link', () => {
    const plain = InstacartPlain.search('roma tomatoes');
    expect(plain).toBe('https://www.instacart.com/store/s?k=roma%20tomatoes');
    expect(partnerLink('https://www.instacart.com/store/shopping_lists/123456?aff_id=1&offer_id=2', { store: 'instacart', ...OFF, fallback: plain })).toBe(plain);
    expect(partnerLink('https://customers.dev.instacart.tools/store/recipes/987', { store: 'instacart', ...OFF })).toBe('https://www.instacart.com/');
    expect(partnerLink('https://www.instacart.com/store/meijer/storefront?utm_source=instacart_growth&irclickid=x', { store: 'instacart', ...OFF }))
      .toBe('https://www.instacart.com/store/meijer/storefront');
  });

  test('not a web address: the plain fallback or the store home', () => {
    expect(plainLink('javascript:alert(1)', { store: 'kroger' })).toBe('https://www.kroger.com/');
    expect(plainLink('nonsense', { store: 'other', fallback: 'https://www.example.com/?utm_source=x' })).toBe('https://www.example.com/');
  });

  test('redirect hosts are recognised by domain, not by look-alikes', () => {
    expect(isPartnerRedirectHost('thermoworks.sjv.io')).toBe(true);
    expect(isPartnerRedirectHost('www.tkqlhce.com')).toBe(true);
    expect(isPartnerRedirectHost('notsjv.io')).toBe(false);
    expect(isPartnerRedirectHost('www.walmart.com')).toBe(false);
  });
});

describe('partnerLink with the switch on', () => {
  test('links go out exactly as built: no store has a partner id today', () => {
    for (const p of Object.values(PARTNER_PROGRAMS)) expect(p).toBeNull();
    const url = 'https://www.walmart.com/search?q=roma%20tomatoes';
    expect(partnerLinkInfo(url, { store: 'walmart', enabled: true })).toEqual({ url, tagged: false });
    expect(partnerLink('https://www.kroger.com/search?query=milk', { store: 'kroger', enabled: true })).toBe('https://www.kroger.com/search?query=milk');
  });

  test('once a program has an id, the tag is added in this one place, and the note shows', () => {
    const programs = { walmart: { param: 'wmlspartner', id: 'TEST' } };
    const r = partnerLinkInfo('https://www.walmart.com/search?q=rice', { store: 'walmart', enabled: true, programs });
    expect(r).toEqual({ url: 'https://www.walmart.com/search?q=rice&wmlspartner=TEST', tagged: true });
    expect(partnerNote([r])).toBe(PartnerLinkWords.disclosure);
    // Off: the same link is plain, and no note.
    const off = partnerLinkInfo('https://www.walmart.com/search?q=rice', { store: 'walmart', enabled: false, programs });
    expect(off).toEqual({ url: 'https://www.walmart.com/search?q=rice', tagged: false });
    expect(partnerNote([off])).toBeNull();
  });

  test('Walmart: an item from a recipe that mentions alcohol gets a plain Walmart link, never the partner tag', () => {
    const programs = { walmart: { param: 'wmlspartner', id: 'TEST' }, kroger: { param: 'aff', id: 'K' } };
    const r = partnerLinkInfo('https://www.walmart.com/search?q=shallots', { store: 'walmart', enabled: true, alcohol: true, programs });
    expect(r).toEqual({ url: 'https://www.walmart.com/search?q=shallots', tagged: false });
    // A tagged Walmart address passed in is made plain too.
    expect(partnerLink('https://goto.walmart.com/c/1/2/3?u=https%3A%2F%2Fwww.walmart.com%2Fip%2F9', { store: 'walmart', enabled: true, alcohol: true }))
      .toBe('https://www.walmart.com/ip/9');
    // The rule is Walmart's: other stores keep theirs.
    expect(partnerLinkInfo('https://www.kroger.com/search?query=shallots', { store: 'kroger', enabled: true, alcohol: true, programs }).tagged).toBe(true);
  });

  test('the note follows what the link really carries', () => {
    expect(carriesPartnerTag('https://www.walmart.com/search?q=x')).toBe(false);
    expect(carriesPartnerTag('https://www.walmart.com/search?q=x&utm_source=newsletter')).toBe(false); // tracking, not a partner tag
    expect(carriesPartnerTag('https://www.walmart.com/ip/1?wmlspartner=abc')).toBe(true);
    expect(carriesPartnerTag('https://www.amazon.com/dp/B0?tag=coquina-20')).toBe(true);
    expect(carriesPartnerTag('https://goto.walmart.com/c/1')).toBe(true);
    expect(partnerNote([])).toBeNull();
    expect(partnerNote([{ tagged: false }, {}])).toBeNull();
    expect(partnerLinkInfo('https://www.amazon.com/dp/B0?tag=x-20', { store: 'amazon', enabled: true }).tagged).toBe(true);
  });
});

describe('store links go through the wrapper', () => {
  const tomatoes = groceryItem('1', 'roma tomatoes', '2 lb Roma tomatoes');
  test('every chain, both ways (plain search pages today)', () => {
    for (const enabled of [true, false]) {
      expect(storeSearchLink('walmart', tomatoes, { enabled }).url).toBe('https://www.walmart.com/search?q=roma%20tomatoes');
      expect(storeSearchLink('kroger', tomatoes, { enabled }).url).toBe('https://www.kroger.com/search?query=roma%20tomatoes');
      expect(storeSearchLink('meijer', tomatoes, { enabled }).url).toBe('https://www.meijer.com/shopping/search.html?text=roma%20tomatoes');
      expect(storeSearchLink('azure', tomatoes, { enabled }).url).toBe('https://www.azurestandard.com/shop/search/roma%20tomatoes');
      expect(storeSearchLink('walmart', tomatoes, { enabled }).tagged).toBe(false);
    }
  });
  test('the step-through stops ask the alcohol rule only for Walmart', () => {
    const asked: string[] = [];
    const ctx = { enabled: true, alcohol: (i: { id: string }) => (asked.push(i.id), true) };
    expect(stepShopStops('walmart', [tomatoes], ctx)[0]).toMatchObject({ url: 'https://www.walmart.com/search?q=roma%20tomatoes', tagged: false });
    expect(asked).toEqual(['1']);
    stepShopStops('meijer', [tomatoes], ctx);
    expect(asked).toEqual(['1']);
  });
});

describe('recipeMentionsAlcohol', () => {
  const r = (title: string, ingredients: string[], steps: string[] = []) =>
    recipe('r', title, { ingredients: ingredients.map((x) => ingredient(x)), steps: steps.map((x) => step(x)) });

  test('wine, beer, spirits, liqueurs, sake, mirin and cooking wine count', () => {
    for (const line of [
      '1 cup dry white wine', '1/2 cup red wine', '12 oz beer', '2 tbsp vodka', '1/4 cup dark rum', '3 tbsp bourbon',
      '2 tbsp whiskey', '1 tbsp whisky', '1/4 cup brandy', '2 tbsp dry sherry', '1 tbsp orange liqueur', '2 tbsp sake',
      '1 tbsp mirin', '2 tbsp Shaoxing wine', '3 tbsp cooking wine', '1/2 cup Marsala', '2 tbsp Kahlúa', '1 oz gin',
      '1 bottle stout', '1 cup hard cider', '1/4 cup tequila', '2 tbsp Grand Marnier', '1/4 cup vermouth', '1 cup champagne',
      '1/2 cup port wine', '2 tbsp tawny port', '1 tbsp cognac', 'dash of Angostura bitters', '1 cup lager', '1/2 cup rice wine',
    ]) expect({ line, alcohol: recipeMentionsAlcohol(r('Dinner', [line])) }).toEqual({ line, alcohol: true });
  });

  test('extracts, vinegars, soft drinks and look-alikes do not', () => {
    for (const line of [
      '1 tsp vanilla extract', '1 tsp pure vanilla extract', '1/2 tsp rum extract', '1 tsp brandy flavoring', '2 tbsp red wine vinegar',
      '1 tbsp rice wine vinegar', '1 tbsp sherry vinegar', '1 tbsp champagne vinegar', '1 tbsp malt vinegar', '1 can root beer',
      '1 cup ginger ale', '1 cup ginger beer', '1 Madagascar bourbon vanilla bean', '1 cup apple cider', '2 cups kale',
      '1 cup pale yellow cornmeal', '1 tbsp ginger', '1 cup non-alcoholic beer', '1 bottle alcohol-free white wine',
      'pot liquor from the greens', '1 cup clam liquor', 'rump roast', '1 tsp rumford baking powder', '1 port-a-bella mushroom',
    ]) expect({ line, alcohol: recipeMentionsAlcohol(r('Dinner', [line])) }).toEqual({ line, alcohol: false });
  });

  test('the title and the steps count too; ambiguous words only in titles and ingredient lines', () => {
    expect(recipeMentionsAlcohol(r('Beer-braised brats', ['4 brats']))).toBe(true);
    expect(recipeMentionsAlcohol(r('Gin and tonic sorbet', ['sugar']))).toBe(true);
    expect(recipeMentionsAlcohol(r('Pan sauce', ['shallot'], ['Deglaze the pan with a splash of bourbon.']))).toBe(true);
    expect(recipeMentionsAlcohol(r('Steak', ['steak'], ['Serve with a glass of red wine.']))).toBe(true);
    expect(recipeMentionsAlcohol(r('Soup', ['broth'], ['Stir in the spirit of the season, then simmer.', 'For goodness sake, taste it.', 'Add the ginger ale.']))).toBe(false);
    expect(recipeMentionsAlcohol(r('Margherita pizza', ['mozzarella']))).toBe(false);
    expect(recipeMentionsAlcohol(null)).toBe(false);
  });

  test('works on website recipe documents (plain strings) and simplified steps', () => {
    expect(recipeMentionsAlcohol({ title: 'Risotto', ingredients: ['1 cup arborio rice', '1/2 cup dry white wine'] })).toBe(true);
    expect(recipeMentionsAlcohol({ title: 'Risotto', ingredients: [{ raw: '1 cup rice', name: 'rice' }], simplifiedSteps: [{ text: 'Add the wine.' }] })).toBe(true);
    expect(textMentionsAlcohol('This punch is non-alcoholic.', true)).toBe(false);
  });

  test('a grocery item: itself, or from a recipe that mentions alcohol (matched by title), or a title that says so', () => {
    const risotto = r('Mushroom risotto', ['1 cup arborio rice', '1/2 cup white wine']);
    const salad = r('Green salad', ['lettuce']);
    const shallots = groceryItem('1', 'shallot', '2 shallots', { fromRecipes: ['Mushroom Risotto'] });
    expect(itemFromAlcoholRecipe(shallots, [salad, risotto])).toBe(true);
    expect(itemFromAlcoholRecipe(groceryItem('2', 'lettuce', 'lettuce', { fromRecipes: ['Green salad'] }), [salad, risotto])).toBe(false);
    expect(itemFromAlcoholRecipe(groceryItem('3', 'wine', 'dry white wine'), [])).toBe(true);
    expect(itemFromAlcoholRecipe(groceryItem('4', 'brat', 'brats', { fromRecipes: ['Beer-braised brats'] }), [])).toBe(true);
    expect(itemFromAlcoholRecipe(groceryItem('5', 'milk', 'milk'), [risotto])).toBe(false);
  });
});

describe('the switch: default on, kept on the phone, synced with the account', () => {
  test('default on; a choice is kept in the settings file', () => {
    const files = memoryFiles();
    const s = new SettingsStore(new PreferencesFile(files, '/settings.pb'));
    expect(s.partnerLinksOn.value).toBe(true);
    s.setPartnerLinksOn(false);
    expect(new SettingsStore(new PreferencesFile(files, '/settings.pb')).partnerLinksOn.value).toBe(false);
    expect(SettingsKeys.partnerLinks).toBe('partner_links');
    s.clearAll();
    expect(s.partnerLinksOn.value).toBe(true);
  });

  test('the account field: missing = no choice', () => {
    expect(PartnerLinkAccount.fromDoc(null)).toBeNull();
    expect(PartnerLinkAccount.fromDoc({ enabled: true, off: '' })).toBeNull();
    expect(PartnerLinkAccount.fromDoc({ partnerLinks: false })).toBe(false);
    expect(PartnerLinkAccount.fromDoc({ partnerLinks: 'no' })).toBeNull();
    expect(PartnerLinkAccount.fields(true)).toEqual({ partnerLinks: true });
  });

  /** A shared users/{uid}/settings/advanced doc, as Firestore would show it to every listener (merge writes). */
  class FakeDoc {
    data: Record<string, unknown> | null = null;
    writes: Record<string, unknown>[] = [];
    refuse = false;
    private readonly listeners: ((d: Record<string, unknown> | null) => void)[] = [];
    listen(fn: (d: Record<string, unknown> | null) => void): void {
      this.listeners.push(fn);
      fn(this.data);
    }
    write = async (fields: Record<string, unknown>): Promise<void> => {
      if (this.refuse) throw new Error('permission-denied');
      this.writes.push(fields);
      this.data = { ...(this.data ?? {}), ...fields };
      for (const l of this.listeners) l(this.data);
    };
  }
  const settings = () => new SettingsStore(new PreferencesFile(null, null));
  const flush = () => new Promise((r) => setTimeout(r, 0));

  test('round trip: off on the phone shows on the website (the doc) and on a second phone, and back on', async () => {
    const doc = new FakeDoc();
    const phone = settings();
    const sync = new PartnerLinkSync(phone, doc.write);
    doc.listen((d) => sync.onDoc(d));
    expect(doc.writes).toEqual([]); // default on: nothing to write
    phone.setPartnerLinksOn(false);
    await flush();
    expect(doc.data).toEqual({ partnerLinks: false });

    const other = settings();
    const sync2 = new PartnerLinkSync(other, doc.write);
    doc.listen((d) => sync2.onDoc(d));
    expect(other.partnerLinksOn.value).toBe(false);

    // The website writes the same field: both phones follow, and neither writes it back.
    const before = doc.writes.length;
    doc.data = { ...doc.data, partnerLinks: true };
    sync.onDoc(doc.data);
    sync2.onDoc(doc.data);
    await flush();
    expect(phone.partnerLinksOn.value).toBe(true);
    expect(other.partnerLinksOn.value).toBe(true);
    expect(doc.writes.length).toBe(before);
    sync.close();
    sync2.close();
    phone.setPartnerLinksOn(false);
    await flush();
    expect(doc.writes.length).toBe(before); // closed (signed out): stays on the phone
  });

  test('signing in: a phone that chose off fills an account without a choice; the account choice wins otherwise', async () => {
    const empty = new FakeDoc();
    const phone = settings();
    phone.setPartnerLinksOn(false);
    const sync = new PartnerLinkSync(phone, empty.write);
    empty.listen((d) => sync.onDoc(d));
    await flush();
    expect(empty.data).toEqual({ partnerLinks: false });

    const chosen = new FakeDoc();
    chosen.data = { enabled: true, partnerLinks: true };
    const phone2 = settings();
    phone2.setPartnerLinksOn(false);
    const sync2 = new PartnerLinkSync(phone2, chosen.write);
    chosen.listen((d) => sync2.onDoc(d));
    expect(phone2.partnerLinksOn.value).toBe(true);
    expect(chosen.writes).toEqual([]);
  });

  test('a server that refuses the field: the choice stays on the phone and nothing loops', async () => {
    const doc = new FakeDoc();
    doc.refuse = true;
    const phone = settings();
    const sync = new PartnerLinkSync(phone, doc.write);
    let attempts = 0;
    const counting = new PartnerLinkSync(settings(), async () => { attempts++; throw new Error('denied'); });
    counting.onDoc(null);
    doc.listen((d) => sync.onDoc(d));
    phone.setPartnerLinksOn(false);
    await flush();
    sync.onDoc({ enabled: true }); // Firestore's rollback snapshot
    sync.onDoc({ enabled: true });
    await flush();
    expect(phone.partnerLinksOn.value).toBe(false);
    expect(doc.writes).toEqual([]);
    expect(attempts).toBe(0); // default on: never written
  });
});
