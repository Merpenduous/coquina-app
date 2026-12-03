// The recipe sites Coquina's in-app browser opens (Todd 2026-12-03: limit the import browser so the App Store does not
// rate Coquina 16+ for "Unrestricted web access"; Apple: "Users can navigate to any webpage within the app or freely
// browse the web"). Top-level pages on these sites (and their subdomains: www., m., cooking.) load in the browser; any
// other site opens in the phone's own browser instead (add/browserLogic.ts browserStep). Images, scripts and frames a
// recipe page loads from elsewhere are not navigation and are not limited.
//
// This list is only about BROWSING. Importing a link someone pastes or shares from another app reads that one page
// (importer/webImporter.ts) and works for any site, listed here or not.
//
// To add a site: its registrable domain (or a host for a part of a bigger site, like cooking.nytimes.com), lower case,
// no "www.", in the group it belongs to. The core test checks each entry is a plain host name and appears once.

/** Big recipe publishers, magazines, brands and test kitchens. */
const PUBLISHERS = [
  'allrecipes.com',
  'americastestkitchen.com',
  'bbcgoodfood.com',
  'bettycrocker.com',
  'bonappetit.com',
  'cooking.nytimes.com',
  'cookscountry.com',
  'cooksillustrated.com',
  'delish.com',
  'eatingwell.com',
  'epicurious.com',
  'food.com',
  'food52.com',
  'foodandwine.com',
  'foodnetwork.com',
  'kingarthurbaking.com',
  'marthastewart.com',
  'myrecipes.com',
  'pillsbury.com',
  'saveur.com',
  'seriouseats.com',
  'simplyrecipes.com',
  'southernliving.com',
  'tasteofhome.com',
  'tasty.co',
  'thekitchn.com',
  'thepioneerwoman.com',
  'thespruceeats.com',
  'yummly.com',
  'kitchenstories.com',
  'hellofresh.com',
  'blueapron.com',
  'myfoodandfamily.com',
  'mccormick.com',
  'landolakes.com',
  'bobsredmill.com',
  'hersheyland.com',
  'verybestbaking.com',
] as const;

/** Recipe sites from the UK, Canada, Australia and New Zealand, and well-known chefs. */
const INTERNATIONAL = [
  'bestrecipes.com.au',
  'delicious.com.au',
  'deliciousmagazine.co.uk',
  'foodnetwork.ca',
  'foodnetwork.co.uk',
  'jamieoliver.com',
  'nigella.com',
  'olivemagazine.com',
  'ricardocuisine.com',
  'taste.com.au',
  'chefkoch.de',
  'giallozafferano.it',
  'marmiton.org',
  'davidlebovitz.com',
  'patijinich.com',
  'rickbayless.com',
] as const;

/** Popular recipe blogs. */
const BLOGS = [
  '101cookbooks.com',
  'alexandracooks.com',
  'ambitiouskitchen.com',
  'averiecooks.com',
  'bakerbettie.com',
  'belleofthekitchen.com',
  'browneyedbaker.com',
  'budgetbytes.com',
  'cafedelites.com',
  'carlsbadcravings.com',
  'chelseasmessyapron.com',
  'closetcooking.com',
  'cookieandkate.com',
  'cookingclassy.com',
  'damndelicious.net',
  'dinneratthezoo.com',
  'dinnerthendessert.com',
  'downshiftology.com',
  'eatingonadime.com',
  'favfamilyrecipes.com',
  'feelgoodfoodie.net',
  'fifteenspatulas.com',
  'foodiecrush.com',
  'foodwishes.com',
  'gimmesomeoven.com',
  'glutenfreeonashoestring.com',
  'halfbakedharvest.com',
  'handletheheat.com',
  'howsweeteats.com',
  'inspiredtaste.net',
  'iowagirleats.com',
  'jocooks.com',
  'joyofbaking.com',
  'kalynskitchen.com',
  'kitchensanctuary.com',
  'laurenslatest.com',
  'lecremedelacrumb.com',
  'lilluna.com',
  'littlespicejar.com',
  'livewellbakeoften.com',
  'loveandlemons.com',
  'minimalistbaker.com',
  'momontimeout.com',
  'mybakingaddiction.com',
  'natashaskitchen.com',
  'noracooks.com',
  'ohsheglows.com',
  'ohsweetbasil.com',
  'onceuponachef.com',
  'pinchofyum.com',
  'platingsandpairings.com',
  'plainchicken.com',
  'preppykitchen.com',
  'rainbowplantlife.com',
  'recipegirl.com',
  'recipesfromapantry.com',
  'recipetineats.com',
  'sallysbakingaddiction.com',
  'saltandlavender.com',
  'skinnytaste.com',
  'smittenkitchen.com',
  'southernbite.com',
  'spendwithpennies.com',
  'sugarspunrun.com',
  'sweetpeasandsaffron.com',
  'tablefortwoblog.com',
  'tastesbetterfromscratch.com',
  'the-girl-who-ate-everything.com',
  'thecookierookie.com',
  'thecountrycook.net',
  'thecozycook.com',
  'thefirstyearblog.com',
  'thefoodcharlatan.com',
  'therecipecritic.com',
  'thestayathomechef.com',
  'thewholesomedish.com',
  'twopeasandtheirpod.com',
  'wellplated.com',
  'whatsgabycooking.com',
] as const;

/** Blogs for Asian, Indian, Latin American and other cooking. */
const WORLD_KITCHENS = [
  'archanaskitchen.com',
  'hebbarskitchen.com',
  'hot-thai-kitchen.com',
  'iamafoodblog.com',
  'indianhealthyrecipes.com',
  'isabeleats.com',
  'justonecookbook.com',
  'maangchi.com',
  'mexicoinmykitchen.com',
  'mykoreankitchen.com',
  'pickledplum.com',
  'rasamalaysia.com',
  'thewoksoflife.com',
  'vegrecipesofindia.com',
] as const;

/** Every site the in-app browser opens. */
export const RECIPE_SITES: readonly string[] = [...PUBLISHERS, ...INTERNATIONAL, ...BLOGS, ...WORLD_KITCHENS];

const SITE_SET: ReadonlySet<string> = new Set(RECIPE_SITES);

/**
 * True when [host] is [domain] or one of its subdomains ("www.allrecipes.com", "m.allrecipes.com"), never a lookalike
 * ("allrecipes.com.example.test", "notallrecipes.com"). [host] must already be a canonical lower-case host name.
 */
export function hostIsUnder(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** True when [host] (canonical, lower case) is a listed recipe site or one of its subdomains. */
export function isRecipeHost(host: string): boolean {
  // Walk up the labels: "www.cooking.nytimes.com" -> "cooking.nytimes.com" -> "nytimes.com" -> "com".
  let h = host;
  for (;;) {
    if (SITE_SET.has(h)) return true;
    const dot = h.indexOf('.');
    if (dot < 0) return false;
    h = h.slice(dot + 1);
  }
}
